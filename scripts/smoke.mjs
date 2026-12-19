import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const entry = resolve(root, "dist/index.js");

const EXPECTED_TOOLS = [
  "check_auth",
  "whoami",
  "list_semesters",
  "list_academic_years",
  "list_courses",
  "list_recent_courses",
  "get_course",
  "list_course_modules",
  "list_todos",
  "list_homework",
  "get_homework_detail",
  "list_materials",
  "get_upload_info",
  "get_upload_url",
  "download_upload",
  "download_material",
  "list_course_bulletins",
  "list_school_bulletins",
  "list_notifications",
];

const child = spawn(process.execPath, [entry], {
  cwd: root,
  env: {
    ...process.env,
    TRONCLASS_SESSION_COOKIE: "session=V2-offline-smoke",
    TRONCLASS_COOKIE_FILE: "",
    TRONCLASS_RPM: "600",
  },
  stdio: ["pipe", "pipe", "pipe"],
});

let stderr = "";
let stdoutBuffer = "";
const pending = new Map();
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
      console.error("Unexpected non-JSON stdout line:", line.slice(0, 200));
      process.exitCode = 1;
      continue;
    }
    if (message.id !== undefined && pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
    }
  }
});

function request(id, method, params) {
  return new Promise((resolvePromise, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout waiting for ${method}`)), 10_000);
    pending.set(id, (message) => {
      clearTimeout(timer);
      if (message.error) reject(new Error(`${method} failed: ${JSON.stringify(message.error)}`));
      else resolvePromise(message.result);
    });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
}

function fail(message) {
  console.error(`SMOKE FAIL: ${message}`);
  child.kill();
  process.exit(1);
}

try {
  const init = await request(1, "initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "offline-smoke", version: "1.0.0" },
  });
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  const { tools } = await request(2, "tools/list", {});
  if (!Array.isArray(tools)) fail("tools/list did not return an array");
  if (tools.length !== EXPECTED_TOOLS.length) {
    fail(`expected ${EXPECTED_TOOLS.length} tools, got ${tools.length}`);
  }
  const names = tools.map((tool) => tool.name).sort();
  const expected = [...EXPECTED_TOOLS].sort();
  if (JSON.stringify(names) !== JSON.stringify(expected)) {
    fail(`tool names mismatch: ${JSON.stringify(names)}`);
  }
  for (const tool of tools) {
    if (tool.annotations?.readOnlyHint !== true) fail(`${tool.name} is not readOnlyHint=true`);
    if (tool.annotations?.destructiveHint !== false) fail(`${tool.name} is not destructiveHint=false`);
    if (!tool.inputSchema || tool.inputSchema.type !== "object") fail(`${tool.name} missing object inputSchema`);
  }
  if (!/ready/.test(stderr)) fail(`server did not log ready on stderr: ${stderr.slice(0, 300)}`);

  console.log(`SMOKE OK: server=${init.serverInfo?.name}@${init.serverInfo?.version}, tools=${tools.length}, all read-only`);
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
} finally {
  child.stdin.end();
  child.kill();
}
