/**
 * 一鍵登入助手：開啟系統 Chrome/Edge → 使用者自行在瀏覽器完成 eclass 登入
 * （帳密／雲科 SSO／TronClass App 掃碼皆可）→ 透過 Chrome DevTools Protocol 讀取
 * eclass 的 session cookie → 驗證後寫入 cookie 檔（檔案權限 600，已 gitignore）。
 *
 * 不讀取、不儲存學校帳密；cookie 只留在本機。
 * 需求：Node.js 22+（內建 fetch 與 WebSocket）＋ 已安裝 Chrome 或 Edge。
 */
import dotenv from "dotenv";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, posix, resolve, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { ApiError, SessionExpiredError, TronClassClient } from "../dist/client.js";
import { DEFAULT_UA, saveCookie } from "../dist/config.js";

dotenv.config({ quiet: true });

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_BASE_URL = "https://eclass.yuntech.edu.tw";
const DEFAULT_TIMEOUT_MS = 300_000;
const DEFAULT_RPM = 30;
const DEFAULT_HTTP_TIMEOUT_MS = 30_000;
const LOGIN_PATH = "/login";

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export function parseArgs(argv) {
  const options = { help: false, timeoutMs: undefined, profileDir: undefined, browserPath: undefined, headless: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--headless") options.headless = true;
    else if (arg === "--timeout" || arg === "--profile" || arg === "--browser") {
      const value = argv[++i];
      if (value === undefined || value.startsWith("--")) throw new Error("缺少參數值：" + arg);
      if (arg === "--timeout") {
        const seconds = Number(value);
        if (!Number.isFinite(seconds) || seconds <= 0) throw new Error("--timeout 需為正數（秒）");
        options.timeoutMs = Math.round(seconds * 1000);
      } else if (arg === "--profile") options.profileDir = value;
      else options.browserPath = value;
    } else {
      throw new Error("未知的參數：" + arg + "（可用 --help 查看說明）");
    }
  }
  return options;
}

function positiveNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function buildOptions(args, env = process.env) {
  const baseUrl = (env.TRONCLASS_BASE_URL?.trim() || DEFAULT_BASE_URL).replace(/\/+$/, "");
  let parsedBase;
  try {
    parsedBase = new URL(baseUrl);
  } catch {
    throw new Error("TRONCLASS_BASE_URL 不是有效 URL：" + baseUrl);
  }
  if (parsedBase.protocol !== "http:" && parsedBase.protocol !== "https:") {
    throw new Error("TRONCLASS_BASE_URL 只接受 http(s)");
  }
  const cookieFileRaw = env.TRONCLASS_COOKIE_FILE?.trim();
  return {
    help: args.help,
    baseUrl,
    cookieFile: resolve(cookieFileRaw || join(ROOT, "cookie.txt")),
    timeoutMs: args.timeoutMs ?? positiveNumber(env.YUNTECH_LOGIN_TIMEOUT_MS, DEFAULT_TIMEOUT_MS),
    profileDir: resolve(
      args.profileDir || env.YUNTECH_BROWSER_PROFILE_DIR?.trim() || join(homedir(), ".yuntech-tronclass-mcp", "browser-profile"),
    ),
    browserPath: args.browserPath || env.YUNTECH_BROWSER_PATH?.trim() || undefined,
    headless: args.headless || env.YUNTECH_BROWSER_HEADLESS === "1",
    rpm: positiveNumber(env.TRONCLASS_RPM, DEFAULT_RPM),
    httpTimeoutMs: positiveNumber(env.TRONCLASS_TIMEOUT_MS, DEFAULT_HTTP_TIMEOUT_MS),
    userAgent: env.TRONCLASS_USER_AGENT?.trim() || DEFAULT_UA,
  };
}

/** 找系統已安裝的 Chrome／Edge（可用 YUNTECH_BROWSER_PATH 覆寫）。 */
export function findBrowser(env = process.env, platform = process.platform, exists = existsSync) {
  const override = env.YUNTECH_BROWSER_PATH?.trim();
  if (override) return exists(override) ? override : undefined;
  const candidates = [];
  if (platform === "win32") {
    const bases = [env.ProgramFiles, env.PROGRAMFILES, env["ProgramFiles(x86)"], env["PROGRAMFILES(X86)"], env.LOCALAPPDATA].filter(Boolean);
    const relatives = [
      ["Google", "Chrome", "Application", "chrome.exe"],
      ["Microsoft", "Edge", "Application", "msedge.exe"],
      ["BraveSoftware", "Brave-Browser", "Application", "brave.exe"],
    ];
    for (const base of bases) {
      for (const rel of relatives) candidates.push(win32.join(base, ...rel));
    }
  } else if (platform === "darwin") {
    candidates.push(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
    );
  } else {
    const dirs = (env.PATH || "").split(platform === "win32" ? ";" : ":").filter(Boolean);
    const names = [
      "google-chrome",
      "google-chrome-stable",
      "chromium",
      "chromium-browser",
      "microsoft-edge",
      "microsoft-edge-stable",
      "brave-browser",
    ];
    for (const dir of dirs) {
      for (const name of names) candidates.push(posix.join(dir, name));
    }
  }
  return candidates.find((candidate) => exists(candidate));
}

/**
 * 只取與 baseUrl 同 host 的 cookie（避免把 identity.yuntech.edu.tw 的 SSO cookie
 * 或父網域 .yuntech.edu.tw 的 cookie 寫進 cookie 檔）；略過過期與非 https 的 secure cookie。
 */
function hostCookies(cookies, baseUrl, nowMs) {
  const base = new URL(baseUrl);
  const host = base.hostname.toLowerCase();
  const https = base.protocol === "https:";
  const nowSec = nowMs / 1000;
  const pairs = new Map();
  for (const cookie of Array.isArray(cookies) ? cookies : []) {
    if (!cookie || typeof cookie.name !== "string" || typeof cookie.value !== "string") continue;
    const domain = String(cookie.domain ?? "").replace(/^\./, "").toLowerCase();
    if (domain !== host) continue;
    if (cookie.session !== true && typeof cookie.expires === "number" && cookie.expires > 0 && cookie.expires < nowSec) continue;
    if (cookie.secure === true && !https) continue;
    pairs.set(cookie.name, cookie.value);
  }
  return pairs;
}

export function sessionValue(cookies, baseUrl, nowMs = Date.now()) {
  return hostCookies(cookies, baseUrl, nowMs).get("session") ?? "";
}

export function buildCookieHeader(cookies, baseUrl, nowMs = Date.now()) {
  const pairs = hostCookies(cookies, baseUrl, nowMs);
  if (pairs.size === 0) return "";
  const names = [...pairs.keys()].sort((a, b) => (a === "session" ? -1 : b === "session" ? 1 : a.localeCompare(b)));
  return names.map((name) => name + "=" + pairs.get(name)).join("; ");
}

class CdpSession {
  constructor(ws) {
    this.ws = ws;
    this.closed = false;
    this.nextId = 0;
    this.pending = new Map();
    ws.addEventListener("message", (event) => {
      let message;
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (message.id === undefined) return;
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) pending.reject(new Error("CDP " + (message.error.message || "error")));
      else pending.resolve(message.result ?? {});
    });
    ws.addEventListener("close", () => {
      this.closed = true;
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error("瀏覽器已關閉"));
      }
      this.pending.clear();
    });
  }

  static async connect(wsUrl) {
    const ws = new WebSocket(wsUrl);
    await new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => reject(new Error("連線瀏覽器除錯埠逾時")), 10_000);
      ws.addEventListener(
        "open",
        () => {
          clearTimeout(timer);
          resolvePromise();
        },
        { once: true },
      );
      ws.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          reject(new Error("無法連線瀏覽器除錯埠"));
        },
        { once: true },
      );
    });
    return new CdpSession(ws);
  }

  send(method, params = {}) {
    const id = ++this.nextId;
    return new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("CDP 逾時：" + method));
      }, 10_000);
      this.pending.set(id, { resolve: resolvePromise, reject, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

function browserAlive(child) {
  return child.exitCode === null && child.signalCode === null;
}

// Windows 上 Chrome/Edge 可能由启动器进程 fork 出实际浏览器后以 exit 0 结束；
// 只有非零退出或信号才视为启动失败，实际浏览器是否存活以 CDP 连线为准。
function launcherFailed(child) {
  return child.signalCode !== null || (child.exitCode !== null && child.exitCode !== 0);
}

function launchBrowser(browserPath, profileDir, loginUrl, headless) {
  const args = [
    "--remote-debugging-port=0",
    "--user-data-dir=" + profileDir,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-sync",
    "--window-size=1100,850",
  ];
  if (headless) args.push("--headless=new", "--disable-gpu");
  args.push(loginUrl);
  return spawn(browserPath, args, { stdio: "ignore" });
}

async function waitForDevToolsPort(profileDir, child, timeoutMs = 20_000) {
  const portFile = join(profileDir, "DevToolsActivePort");
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (launcherFailed(child)) {
      throw new Error("瀏覽器提早結束（exit " + child.exitCode + "），請確認 --browser 與 --profile 可用");
    }
    try {
      const port = Number(readFileSync(portFile, "utf8").trim().split(/\r?\n/)[0]);
      if (Number.isInteger(port) && port > 0) return port;
    } catch {
      /* 還沒寫入，繼續等 */
    }
    await sleep(150);
  }
  throw new Error("等不到瀏覽器除錯埠（DevToolsActivePort 未出現）");
}

async function waitForPageTarget(port, baseUrl, child, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (launcherFailed(child)) {
      throw new Error("瀏覽器提早結束（exit " + child.exitCode + "）");
    }
    try {
      const res = await fetch("http://127.0.0.1:" + port + "/json/list");
      if (res.ok) {
        const targets = await res.json();
        const pages = targets.filter(
          (target) => target.type === "page" && typeof target.webSocketDebuggerUrl === "string",
        );
        const usable = pages.filter((target) => !/^(chrome|edge|brave|about):/i.test(String(target.url || "")));
        const preferred =
          usable.find((target) => String(target.url || "").startsWith(baseUrl)) || usable[0] || pages[0];
        if (preferred) return preferred;
      }
    } catch {
      /* 繼續等 */
    }
    await sleep(200);
  }
  throw new Error("等不到瀏覽器分頁");
}

async function validateSession(opts, header) {
  const config = {
    baseUrl: opts.baseUrl,
    cookieHeader: header,
    cookieFile: undefined,
    downloadDir: resolve(ROOT, "downloads"),
    rpm: opts.rpm,
    timeoutMs: opts.httpTimeoutMs,
    userAgent: opts.userAgent,
  };
  const client = new TronClassClient(config);
  const semesters = await client.getJson("/api/my-semesters");
  if (!semesters || !Array.isArray(semesters.semesters)) {
    throw new Error("登入驗證回應格式不符（缺少 semesters 陣列）");
  }
  let profile;
  try {
    profile = await client.getJson("/api/profile");
  } catch {
    profile = undefined;
  }
  return { config, semesterCount: semesters.semesters.length, profile };
}

async function waitForValidSession(cdp, opts, child) {
  const deadline = Date.now() + opts.timeoutMs;
  let lastCandidate = "";
  let waitingAnnounced = false;
  let lastError = "";
  let networkErrors = 0;
  let settled = null;

  while (Date.now() < deadline) {
    if (cdp.closed) throw new Error("瀏覽器視窗已關閉，放棄登入。");
    if (launcherFailed(child)) throw new Error("瀏覽器提早結束（exit " + child.exitCode + "），放棄登入。");
    let cookies = [];
    try {
      const result = await cdp.send("Network.getAllCookies");
      cookies = result.cookies ?? [];
    } catch {
      await sleep(500);
      continue;
    }
    const header = buildCookieHeader(cookies, opts.baseUrl);
    const session = sessionValue(cookies, opts.baseUrl);

    // 驗證成功後多等一輪，確認瀏覽器分頁沒有再呼叫 API 把 session 輪替掉。
    if (settled) {
      if (!session || session === settled.browserSession) return settled;
      settled = null;
      lastCandidate = "";
    }

    if (header && /(^|;\s*)session=/i.test(header) && header !== lastCandidate) {
      lastCandidate = header;
      try {
        const validated = await validateSession(opts, header);
        networkErrors = 0;
        settled = {
          browserSession: session,
          config: validated.config,
          semesterCount: validated.semesterCount,
          profile: validated.profile,
        };
        await sleep(800);
        continue;
      } catch (error) {
        if (error instanceof SessionExpiredError) {
          networkErrors = 0;
          if (!waitingAnnounced) {
            console.log("[login] 等待瀏覽器完成登入（帳密／雲科 SSO／TronClass App 掃碼皆可）…");
            waitingAnnounced = true;
          }
        } else if (error instanceof ApiError) {
          networkErrors = 0;
          lastError = error.message;
        } else if (error instanceof TypeError) {
          lastCandidate = "";
          networkErrors += 1;
          lastError = error instanceof Error ? error.message : String(error);
          if (networkErrors >= 5) throw new Error("無法連線 " + opts.baseUrl + " 驗證登入：" + lastError);
        } else {
          throw error;
        }
        await sleep(400);
        continue;
      }
    }
    await sleep(settled ? 800 : 400);
  }
  throw new Error(
    "等待登入逾時（" + Math.round(opts.timeoutMs / 1000) + " 秒）。" + (lastError ? "最後錯誤：" + lastError : ""),
  );
}

function waitForExit(child, timeoutMs) {
  if (!browserAlive(child)) return Promise.resolve(true);
  return new Promise((resolvePromise) => {
    const timer = setTimeout(() => {
      child.off("exit", onExit);
      resolvePromise(!browserAlive(child));
    }, timeoutMs);
    const onExit = () => {
      clearTimeout(timer);
      resolvePromise(true);
    };
    child.once("exit", onExit);
  });
}

function killBrowserByProfile(profileDir) {
  if (process.platform !== "win32") return;
  const needle = profileDir.replace(/'/g, "''");
  const script =
    "Get-CimInstance Win32_Process -Filter \"Name='chrome.exe' OR Name='msedge.exe' OR Name='brave.exe'\" " +
    "| Where-Object { $_.CommandLine -and $_.CommandLine.Contains('" + needle + "') } " +
    "| ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }";
  try {
    spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], { stdio: "ignore", timeout: 8000 });
  } catch {
    /* ignore */
  }
}

async function closeBrowser(cdp, child, profileDir) {
  let closed = false;
  if (cdp) {
    try {
      await Promise.race([cdp.send("Browser.close"), sleep(2000)]);
    } catch {
      /* ignore */
    }
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && !cdp.closed) await sleep(100);
    closed = cdp.closed;
    cdp.close();
  }
  if (!closed && child) {
    if (browserAlive(child)) {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      if (await waitForExit(child, 3000)) closed = true;
    } else if (process.platform === "win32" && child.exitCode === 0) {
      // 启动器已结束但浏览器可能仍存活（Browser.close 失败时）
      killBrowserByProfile(profileDir);
      closed = true;
    }
  }
  if (!closed && profileDir) killBrowserByProfile(profileDir);
}

function printHelp() {
  console.log(
    [
      "用法：npm run login -- [選項]",
      "",
      "開啟系統 Chrome/Edge 到 eclass 登入頁；登入完成後自動把 session cookie 寫入 cookie 檔並驗證。",
      "",
      "選項：",
      "  --timeout <秒>     等待登入逾時，預設 300 秒（環境變數 YUNTECH_LOGIN_TIMEOUT_MS）",
      "  --profile <目錄>   瀏覽器設定檔目錄，預設 ~/.yuntech-tronclass-mcp/browser-profile",
      "  --browser <路徑>   指定 Chrome/Edge 執行檔（環境變數 YUNTECH_BROWSER_PATH）",
      "  --headless         無視窗模式（僅測試用；需要手動輸入或掃碼時請勿使用）",
      "  --help             顯示本說明",
      "",
      "cookie 檔位置：環境變數 TRONCLASS_COOKIE_FILE，未設定時為專案根目錄的 cookie.txt。",
    ].join("\n"),
  );
}

async function main(argv = process.argv.slice(2)) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    console.error("[login] " + (error instanceof Error ? error.message : String(error)));
    return 1;
  }
  if (args.help) {
    printHelp();
    return 0;
  }
  let opts;
  try {
    opts = buildOptions(args);
  } catch (error) {
    console.error("[login] " + (error instanceof Error ? error.message : String(error)));
    return 1;
  }
  if (typeof WebSocket === "undefined") {
    console.error("[login] 需要 Node.js 22 或更新版本（內建 WebSocket）。");
    return 1;
  }
  if (opts.browserPath && !existsSync(opts.browserPath)) {
    console.error("[login] 找不到指定的瀏覽器：" + opts.browserPath);
    return 1;
  }
  const browserPath = opts.browserPath || findBrowser(process.env);
  if (!browserPath) {
    console.error(
      "[login] 找不到 Google Chrome 或 Microsoft Edge。請安裝其一、設定 YUNTECH_BROWSER_PATH，或改用手動方式（見 README 的「手動取得 cookie」）。",
    );
    return 1;
  }

  mkdirSync(opts.profileDir, { recursive: true, mode: 0o700 });
  rmSync(join(opts.profileDir, "DevToolsActivePort"), { force: true });
  console.log("[login] 瀏覽器：" + browserPath);
  console.log("[login] 登入頁：" + opts.baseUrl + LOGIN_PATH);
  console.log("[login] 瀏覽器設定檔：" + opts.profileDir + "（可刪除該目錄以清除瀏覽器登入狀態）");

  let child;
  let cdp;
  let interrupted = false;
  const onSignal = () => {
    interrupted = true;
    try {
      child?.kill();
    } catch {
      /* ignore */
    }
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  try {
    child = launchBrowser(browserPath, opts.profileDir, opts.baseUrl + LOGIN_PATH, opts.headless);
    const port = await waitForDevToolsPort(opts.profileDir, child);
    const target = await waitForPageTarget(port, opts.baseUrl, child);
    cdp = await CdpSession.connect(target.webSocketDebuggerUrl);
    await cdp.send("Network.enable");
    const result = await waitForValidSession(cdp, opts, child);
    result.config.cookieFile = opts.cookieFile;
    saveCookie(result.config, result.config.cookieHeader);
    const name = result.profile && typeof result.profile.name === "string" ? result.profile.name : "(未知)";
    const userNo =
      result.profile && typeof result.profile.user_no === "string" && result.profile.user_no
        ? "／" + result.profile.user_no
        : "";
    console.log("[login] 登入成功：" + name + userNo + "（學期數 " + result.semesterCount + "）");
    console.log("[login] 已寫入 cookie 檔：" + opts.cookieFile + "（已 gitignore，請勿分享或提交）");
    console.log("[login] 下一步：啟動 MCP server，或以 npm run probe 驗證真實端點。");
    return 0;
  } catch (error) {
    console.error("[login] " + (error instanceof Error ? error.message : String(error)));
    if (interrupted) return 130;
    return 1;
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    await closeBrowser(cdp, child, opts.profileDir);
  }
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : "";
const modulePath = fileURLToPath(import.meta.url);
const isDirectRun =
  process.platform === "win32" ? invokedPath.toLowerCase() === modulePath.toLowerCase() : invokedPath === modulePath;
if (isDirectRun) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error("[login] " + (error instanceof Error ? error.stack || error.message : String(error)));
      process.exitCode = 1;
    },
  );
}
