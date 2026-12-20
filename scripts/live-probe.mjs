import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 真實端點唯讀探測：透過 MCP stdio 呼叫 19 個工具（下載寫入 <TRONCLASS_DOWNLOAD_DIR>/live-probe）。
 * 需要先 npm run build，並準備好 cookie.txt（或 TRONCLASS_SESSION_COOKIE）。
 * 輸出只含工具狀態、耗時與欄位結構（不輸出 cookie、不輸出個資值）。
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const entry = resolve(root, "dist/index.js");
if (!existsSync(entry)) {
  console.error("找不到 dist/index.js，請先執行 npm run build");
  process.exit(1);
}

const env = { ...process.env };
if (!env.TRONCLASS_COOKIE_FILE && !env.TRONCLASS_SESSION_COOKIE) {
  const defaultCookie = resolve(root, "cookie.txt");
  if (existsSync(defaultCookie)) env.TRONCLASS_COOKIE_FILE = defaultCookie;
}

const child = spawn(process.execPath, [entry], {
  cwd: root,
  env,
  stdio: ["pipe", "pipe", "pipe"],
});

let stderr = "";
let stdoutBuffer = "";
const pending = new Map();
const requestTimeoutMs = Number(env.TRONCLASS_PROBE_TIMEOUT_MS ?? "30000");

child.stderr.setEncoding("utf8");
child.stderr.on("data", (chunk) => {
  stderr += chunk;
});
child.stdout.setEncoding("utf8");
child.stdout.on("data", (chunk) => {
  stdoutBuffer += chunk;
  let idx;
  while ((idx = stdoutBuffer.indexOf("\n")) >= 0) {
    const line = stdoutBuffer.slice(0, idx).trim();
    stdoutBuffer = stdoutBuffer.slice(idx + 1);
    if (!line) continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      console.error("Unexpected non-JSON stdout:", line.slice(0, 200));
      continue;
    }
    if (message.id !== undefined && pending.has(message.id)) {
      const entryPending = pending.get(message.id);
      pending.delete(message.id);
      clearTimeout(entryPending.timer);
      entryPending.resolve(message);
    }
  }
});
child.on("exit", (code, signal) => {
  for (const [id, entryPending] of pending) {
    clearTimeout(entryPending.timer);
    entryPending.reject(new Error(`MCP server exited (code=${code}, signal=${signal}): ${stderr.slice(-600)}`));
    pending.delete(id);
  }
});

let nextId = 1;
function request(method, params) {
  const id = nextId++;
  return new Promise((resolvePromise, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Timeout waiting for ${method}`));
    }, requestTimeoutMs);
    pending.set(id, {
      timer,
      resolve(message) {
        if (message.error) reject(new Error(`${method} failed: ${JSON.stringify(message.error)}`));
        else resolvePromise(message.result);
      },
    });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
}

function shape(value, depth = 0) {
  if (value === null) return "null";
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    return depth >= 3 ? `[${value.length}]` : `[${value.length}]<${shape(value[0], depth + 1)}>`;
  }
  if (typeof value === "object") {
    const keys = Object.keys(value);
    if (depth >= 3) return `{${keys.length} keys}`;
    const shown = keys.slice(0, 24).map((key) => `${key}:${shape(value[key], depth + 1)}`);
    if (keys.length > 24) shown.push("...");
    return `{${shown.join(", ")}}`;
  }
  return typeof value;
}

function firstId(items, keys) {
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    for (const key of keys) {
      const value = item[key];
      if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
      if (typeof value === "string" && /^\d+$/.test(value)) return Number(value);
    }
  }
  return undefined;
}

function findFirstUpload(activities) {
  const stack = Array.isArray(activities) ? [...activities] : [];
  while (stack.length > 0) {
    const node = stack.shift();
    if (!node || typeof node !== "object") continue;
    if (Array.isArray(node.uploads)) {
      const uploadId = firstId(node.uploads, ["id", "upload_id", "file_id", "attachment_id"]);
      if (uploadId !== undefined) return uploadId;
    }
    for (const value of Object.values(node)) {
      if (value && typeof value === "object") stack.push(value);
    }
  }
  return undefined;
}

const results = [];
let nextToolId = 1;
async function callTool(name, args = {}, { printShape = true } = {}) {
  const started = Date.now();
  const id = nextToolId++;
  let outcome;
  try {
    const response = await request("tools/call", { name, arguments: args });
    const text = (response.content ?? []).map((block) => block.text ?? "").join("\n");
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    outcome = { isError: !!response.isError, text, data };
  } catch (error) {
    outcome = { isError: true, text: error instanceof Error ? error.message : String(error), data: undefined };
  }
  const elapsed = Date.now() - started;
  let label = name;
  if (args && Object.keys(args).length > 0) {
    const safe = {};
    for (const [key, value] of Object.entries(args)) {
      if (typeof value === "string" && /^https?:\/\//i.test(value)) {
        try {
          const url = new URL(value);
          safe[key] = `${url.origin}${url.pathname}?<redacted>`;
        } catch {
          safe[key] = "<url>";
        }
      } else {
        safe[key] = value;
      }
    }
    label = `${name}(${JSON.stringify(safe)})`;
  }
  if (outcome.isError) {
    console.log(`[ERR] ${label} (${elapsed}ms): ${String(outcome.text).replace(/\s+/g, " ").slice(0, 400)}`);
    results.push({ name, ok: false });
  } else {
    const summary = printShape ? shape(outcome.data) : JSON.stringify(outcome.data);
    console.log(`[OK ] ${label} (${elapsed}ms): ${summary.slice(0, 1500)}`);
    if (
      outcome.data &&
      typeof outcome.data === "object" &&
      typeof outcome.data.bytes === "number" &&
      typeof outcome.data.path === "string"
    ) {
      const inside = basename(dirname(outcome.data.path)) === "live-probe";
      console.log(`  download: bytes=${outcome.data.bytes}, contentType=${outcome.data.contentType}, insideProbeDir=${inside}`);
    }
    results.push({ name, ok: true, data: outcome.data });
  }
  return outcome;
}

async function main() {
  await request("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "live-probe", version: "1.0.0" },
  });
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");

  const auth = await callTool("check_auth", {}, { printShape: false });
  if (auth.isError || !auth.data || auth.data.valid !== true) {
    console.error("Session 無效或 check_auth 失敗，中止真實端點探測；請更新 cookie.txt 後重試。");
    return 2;
  }

  await callTool("whoami");
  await callTool("list_semesters");
  await callTool("list_academic_years");
  const coursesOngoing = await callTool("list_courses", { status: "ongoing" });
  const coursesAll = await callTool("list_courses", { status: "all" });
  const recent = await callTool("list_recent_courses");
  const todos = await callTool("list_todos");

  const candidates = [];
  const addCandidates = (items, keys) => {
    for (const item of Array.isArray(items) ? items : []) {
      if (!item || typeof item !== "object") continue;
      for (const key of keys) {
        const value = item[key];
        const id =
          typeof value === "number" && Number.isInteger(value) && value > 0
            ? value
            : typeof value === "string" && /^\d+$/.test(value)
              ? Number(value)
              : undefined;
        if (id !== undefined && !candidates.includes(id)) {
          candidates.push(id);
          break;
        }
      }
    }
  };
  addCandidates(todos.data, ["course_id"]);
  addCandidates(recent.data, ["id", "course_id"]);
  addCandidates(coursesAll.data, ["id", "course_id"]);
  addCandidates(coursesOngoing.data, ["id", "course_id"]);

  let hwCourse;
  let uploadCourse;
  for (const courseId of candidates.slice(0, 8)) {
    if (hwCourse !== undefined && uploadCourse !== undefined) break;
    if (hwCourse === undefined) {
      console.log(`-- looking for homework: try courseId=${courseId}`);
      const homework = await callTool("list_homework", { courseId });
      const items = Array.isArray(homework.data) ? homework.data : [];
      if (items.length > 0) {
        hwCourse = { courseId, items };
        console.log(`-- chosen homework courseId=${courseId} (count=${items.length})`);
      }
    }
    if (uploadCourse === undefined) {
      console.log(`-- looking for uploads: try courseId=${courseId}`);
      const materials = await callTool("list_materials", { courseId });
      const foundUploadId = findFirstUpload(Array.isArray(materials.data) ? materials.data : []);
      if (foundUploadId !== undefined) {
        uploadCourse = { courseId, uploadId: foundUploadId };
        console.log(`-- chosen upload courseId=${courseId}, uploadId=${foundUploadId}`);
      }
    }
  }

  if (hwCourse === undefined && uploadCourse === undefined) {
    console.log("[SKIP] 前 8 門課找不到作業或上傳檔案，略過課程細節與下載工具");
  } else {
    const detailCourseId = (hwCourse ?? uploadCourse).courseId;
    console.log(`-- chosen detail courseId=${detailCourseId}`);
    await callTool("get_course", { courseId: detailCourseId });
    await callTool("list_course_modules", { courseId: detailCourseId });
    await callTool("list_course_bulletins", { courseId: detailCourseId });

    if (hwCourse !== undefined) {
      const paged = await callTool("list_homework", { courseId: hwCourse.courseId, pageSize: 3 });
      const pagedItems = Array.isArray(paged.data) ? paged.data : [];
      console.log(`  pagination check: pageSize=3 auto-fetch -> ${pagedItems.length} items (expected ${hwCourse.items.length})`);
    }

    const activityId = hwCourse ? firstId(hwCourse.items, ["id", "activity_id", "homework_activity_id"]) : undefined;
    if (activityId === undefined) {
      console.log("[SKIP] 找不到 homework activityId，略過 get_homework_detail");
    } else {
      console.log(`-- chosen homework activityId=${activityId} (courseId=${hwCourse.courseId})`);
      await callTool("get_homework_detail", { courseId: hwCourse.courseId, activityId });
    }

    if (!uploadCourse) {
      console.log("[SKIP] 找不到上傳檔案 uploadId，略過 get_upload_info / get_upload_url / 下載");
    } else {
      const { uploadId } = uploadCourse;
      console.log(`-- chosen uploadId=${uploadId} (courseId=${uploadCourse.courseId})`);
      await callTool("get_upload_info", { uploadId });
      const uploadUrl = await callTool("get_upload_url", { uploadId });
      // 相對下載根目錄（TRONCLASS_DOWNLOAD_DIR，預設 ./downloads）的子目錄，符合下載範圍限制。
      const destDir = "live-probe";
      await callTool("download_upload", { uploadId, destDir });
      const url = uploadUrl.data && typeof uploadUrl.data.url === "string" ? uploadUrl.data.url : undefined;
      if (url) {
        await callTool("download_material", { fileUrl: url, destDir });
      } else {
        console.log("[SKIP] get_upload_url 回應沒有 url 欄位，略過 download_material");
      }
    }
  }

  await callTool("list_school_bulletins", { page: 1, pageSize: 5 });
  await callTool("list_notifications");

  const ok = results.filter((result) => result.ok).length;
  const failed = results.filter((result) => !result.ok).length;
  console.log(`SUMMARY: ok=${ok}, err=${failed}, total=${results.length}`);
  return failed > 0 ? 1 : 0;
}

let exitCode = 1;
try {
  exitCode = await main();
} catch (error) {
  console.error("Probe failed:", error instanceof Error ? error.message : String(error));
  exitCode = 2;
} finally {
  try {
    child.stdin.end();
  } catch {}
  child.kill();
}
process.exit(exitCode);
