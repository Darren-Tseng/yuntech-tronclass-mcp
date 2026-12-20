import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

export interface Config {
  baseUrl: string;
  cookieHeader: string;
  cookieFile?: string;
  downloadDir: string;
  /** Hostname allowlist for downloads; entries are exact hosts or "*.domain". Derived from TRONCLASS_DOWNLOAD_HOSTS. */
  downloadHosts?: string[];
  rpm: number;
  timeoutMs: number;
  userAgent: string;
}

export const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

/** Media host observed in real get_upload_url responses; always allowed in addition to the base host. */
export const DEFAULT_DOWNLOAD_MEDIA_HOSTS = ["tcmedia.yuntech.edu.tw"] as const;

function stripTrailingDots(host: string): string {
  return host.replace(/\.+$/, "");
}

/** Normalize a runtime hostname (URL.hostname returns IPv6 in brackets). */
export function normalizeDownloadHost(hostname: string): string {
  return stripTrailingDots(hostname.trim().toLowerCase());
}

/**
 * Validate and normalize one allowlist entry: an exact hostname, IPv4/IPv6 literal, or "*.domain".
 * Rejects schemes, ports, paths, credentials and bare wildcards so a typo cannot silently allow all hosts.
 */
export function normalizeDownloadHostPattern(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) throw new Error("主机模式不可为空");
  const wildcard = trimmed.startsWith("*.");
  const body = stripTrailingDots(wildcard ? trimmed.slice(2) : trimmed);
  const invalid = "只接受 hostname 或 *.domain（不含 scheme、port、路径或认证信息）";
  if (!body || body === "*" || body.startsWith(".") || body.includes("..") || /[\/\\@?#\s]/.test(body)) {
    throw new Error(invalid);
  }
  let parsed: URL;
  try {
    parsed = new URL(`http://${body}`);
  } catch {
    throw new Error(invalid);
  }
  if (
    parsed.username ||
    parsed.password ||
    parsed.port ||
    parsed.pathname !== "/" ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error(invalid);
  }
  const hostname = normalizeDownloadHost(parsed.hostname);
  if (!hostname || hostname.includes("*") || hostname.startsWith(".") || hostname.includes("..")) {
    throw new Error(invalid);
  }
  if (wildcard && /^\[.*\]$/.test(hostname)) {
    throw new Error("通配符模式不适用于 IP 地址");
  }
  return wildcard ? `*.${hostname}` : hostname;
}

/**
 * Build the effective download allowlist: base URL host + known school media hosts
 * + optional comma/whitespace-separated TRONCLASS_DOWNLOAD_HOSTS entries (supports "*.domain").
 */
export function buildDownloadHosts(baseUrl: string, extraRaw?: string): string[] {
  const patterns: string[] = [];
  const add = (pattern: string): void => {
    if (!patterns.includes(pattern)) patterns.push(pattern);
  };
  let baseHost: string;
  try {
    baseHost = normalizeDownloadHost(new URL(baseUrl).hostname);
  } catch {
    throw new Error(`TRONCLASS_BASE_URL 无效，无法解析主机：${baseUrl}`);
  }
  if (!baseHost) throw new Error(`TRONCLASS_BASE_URL 无效，无法解析主机：${baseUrl}`);
  add(baseHost);
  for (const host of DEFAULT_DOWNLOAD_MEDIA_HOSTS) add(host);
  for (const piece of (extraRaw ?? "").split(/[\s,]+/)) {
    if (!piece) continue;
    try {
      add(normalizeDownloadHostPattern(piece));
    } catch (error) {
      throw new Error(
        `TRONCLASS_DOWNLOAD_HOSTS 含有无效项目「${piece}」：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return patterns;
}

/** True when hostname matches an allowlist pattern. "*.example.com" matches subdomains only, not the apex. */
export function isDownloadHostAllowed(hostname: string, patterns: readonly string[]): boolean {
  const host = normalizeDownloadHost(hostname);
  if (!host) return false;
  return patterns.some((raw) => {
    const pattern = normalizeDownloadHost(raw);
    if (pattern.startsWith("*.")) {
      const suffix = pattern.slice(1); // ".example.com"
      return host.endsWith(suffix) && host.length > suffix.length;
    }
    return host === pattern;
  });
}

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
  const downloadHosts = buildDownloadHosts(baseUrl, process.env.TRONCLASS_DOWNLOAD_HOSTS);

  return {
    baseUrl,
    cookieHeader,
    cookieFile,
    downloadDir: resolve(process.env.TRONCLASS_DOWNLOAD_DIR ?? "./downloads"),
    downloadHosts,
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
