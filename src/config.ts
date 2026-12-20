import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

export interface Config {
  baseUrl: string;
  cookieHeader: string;
  cookieFile?: string;
  downloadDir: string;
  rpm: number;
  timeoutMs: number;
  userAgent: string;
}

export const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

/** 容许从 DevTools 直接复制整行 "Cookie: ..." 或带 BOM/换行的档案。 */
export function normalizeCookieHeader(raw: string): string {
  let header = raw.replace(/^\uFEFF/, "").trim();
  header = header.replace(/^cookie:\s*/i, "").trim();
  header = header.replace(/[\r\n]+/g, " ").replace(/\s*;\s*/g, "; ").replace(/(?:;\s*)+$/, "");
  // 容许只贴 session cookie 的「值」（V2-...）；自动补回 session= 名称。
  if (!header.includes("=") && /^V2-[A-Za-z0-9._~+-]+$/.test(header)) {
    header = `session=${header}`;
  }
  return header;
}

export function loadConfig(): Config {
  const baseUrl = (process.env.TRONCLASS_BASE_URL ?? "https://eclass.yuntech.edu.tw").replace(/\/+$/, "");
  const cookieFileRaw = process.env.TRONCLASS_COOKIE_FILE?.trim();
  const cookieFile = cookieFileRaw ? resolve(cookieFileRaw) : undefined;
  let cookieHeader = normalizeCookieHeader(process.env.TRONCLASS_SESSION_COOKIE ?? "");

  if (cookieFile) {
    if (existsSync(cookieFile)) {
      const fromFile = normalizeCookieHeader(readFileSync(cookieFile, "utf8"));
      if (fromFile) cookieHeader = fromFile;
      else if (!cookieHeader) {
        throw new Error(`Cookie 档案是空的：${cookieFile}。请贴入从浏览器复制的完整 Cookie 表头。`);
      }
    } else if (!cookieHeader) {
      throw new Error(`TRONCLASS_COOKIE_FILE 不存在：${cookieFile}`);
    }
  }

  if (!cookieHeader) {
    throw new Error(
      "未提供 session cookie。请设定 TRONCLASS_COOKIE_FILE 指向浏览器复制的 Cookie 档案，" +
        "或设定 TRONCLASS_SESSION_COOKIE（详见 README）。",
    );
  }
  if (!/(^|;\s*)session=/i.test(cookieHeader)) {
    throw new Error(
      "Cookie 中找不到 session=...，请确认复制的是 eclass.yuntech.edu.tw 登入后的完整 Cookie 表头，" +
        "或 session cookie 的 V2-... 值。",
    );
  }

  const rpm = Number(process.env.TRONCLASS_RPM ?? "30");
  const timeoutMs = Number(process.env.TRONCLASS_TIMEOUT_MS ?? "30000");

  return {
    baseUrl,
    cookieHeader,
    cookieFile,
    downloadDir: resolve(process.env.TRONCLASS_DOWNLOAD_DIR ?? "./downloads"),
    rpm: Number.isFinite(rpm) && rpm > 0 ? rpm : 30,
    timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 30000,
    userAgent: process.env.TRONCLASS_USER_AGENT?.trim() || DEFAULT_UA,
  };
}

/** 把轮替后的 Cookie 写回档案，确保下次启动仍有效。 */
export function saveCookie(config: Config, cookieHeader: string): void {
  config.cookieHeader = cookieHeader;
  if (!config.cookieFile) return;
  mkdirSync(dirname(config.cookieFile), { recursive: true });
  writeFileSync(config.cookieFile, `${cookieHeader}\n`, { encoding: "utf8", mode: 0o600 });
  // writeFileSync 的 mode 只在新建文件时生效；POSIX 上对既有文件补一次 chmod。
  if (process.platform !== "win32") {
    try {
      chmodSync(config.cookieFile, 0o600);
    } catch {
      /* 权限收紧失败不阻断请求；用户可自行 chmod 600 */
    }
  }
}
