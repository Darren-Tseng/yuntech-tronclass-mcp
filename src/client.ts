import { existsSync, lstatSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import type { Config } from "./config.js";
import { buildDownloadHosts, isDownloadHostAllowed, saveCookie } from "./config.js";

export class SessionExpiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SessionExpiredError";
  }
}

export class ApiError extends Error {
  constructor(message: string, public readonly status: number, public readonly body: string) {
    super(message);
    this.name = "ApiError";
  }
}

export interface DownloadResult {
  path: string;
  filename: string;
  contentType: string;
  bytes: number;
}

const LOCATION_LOGIN_HINT = /YuntechSSO|kc-form-login|cas\/login|\/login(?:[/?#]|$)|animationsignin|SAMLRequest/i;
const BODY_LOGIN_HINT = /YuntechSSO|kc-form-login|cas\/login|animationsignin|請先登入/i;
const MAX_REDIRECTS = 6;

function isPathInside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
}

/**
 * Resolve symlinks/junctions for the existing prefix of a possibly-not-yet-created path.
 * Throws for dangling symlinks or unresolvable roots (fail closed) rather than trusting the lexical path.
 */
function realPathForDownload(path: string): string {
  let current = resolve(path);
  const missing: string[] = [];
  for (;;) {
    try {
      lstatSync(current);
      break;
    } catch {
      const parent = dirname(current);
      if (parent === current) break;
      missing.unshift(basename(current));
      current = parent;
    }
  }
  return resolve(realpathSync.native(current), ...missing);
}

function resolveDownloadDirectory(root: string, destDir?: string): string {
  const target = resolve(root, destDir ?? "");
  if (!isPathInside(root, target)) {
    throw new Error(
      `destDir 必须位于下载根目录（TRONCLASS_DOWNLOAD_DIR）之内：${destDir}；根目录：${root}`,
    );
  }
  let realRoot: string;
  try {
    realRoot = realPathForDownload(root);
  } catch {
    throw new Error(`下载根目录（TRONCLASS_DOWNLOAD_DIR）无法解析：${root}`);
  }
  let realTarget: string;
  try {
    realTarget = realPathForDownload(target);
  } catch {
    throw new Error(`destDir 无效或包含无法解析的符号链接（必须位于下载根目录内）：${destDir}`);
  }
  if (!isPathInside(realRoot, realTarget)) {
    throw new Error(
      `destDir 不可通过符号链接／目录联接指向下载根目录（TRONCLASS_DOWNLOAD_DIR）之外：${destDir}；根目录：${root}`,
    );
  }
  return target;
}

export class TronClassClient {
  private cookieHeader: string;
  private readonly downloadHosts: readonly string[];
  private queue: Promise<unknown> = Promise.resolve();
  private lastRequestAt = 0;

  constructor(private readonly config: Config) {
    this.cookieHeader = config.cookieHeader;
    this.downloadHosts = config.downloadHosts ?? buildDownloadHosts(config.baseUrl);
  }

  get baseUrl(): string {
    return this.config.baseUrl;
  }

  /** 序列化所有请求并维持最小间隔（60s / rpm），避免并行工具呼叫触发限流。 */
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      const minGapMs = 60_000 / this.config.rpm;
      const elapsed = Date.now() - this.lastRequestAt;
      if (this.lastRequestAt > 0 && elapsed < minGapMs) {
        await new Promise((done) => setTimeout(done, minGapMs - elapsed));
      }
      this.lastRequestAt = Date.now();
      return task();
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** TronClass rotates the session cookie on successful API calls; merge Set-Cookie back in. */
  private captureCookies(headers: Headers): void {
    const extended = headers as Headers & { getSetCookie?: () => string[] };
    let values = extended.getSetCookie?.() ?? [];
    if (values.length === 0) {
      const single = headers.get("set-cookie");
      if (single) values = [single];
    }
    // Some tenants echo the rotated session in X-SESSION-ID instead of Set-Cookie.
    const sessionId = headers.get("x-session-id")?.trim();
    const headerSession = !!sessionId && /^[A-Za-z0-9._~+/=-]{8,}$/.test(sessionId);
    if (values.length === 0 && !headerSession) return;

    const jar = new Map<string, string>();
    for (const pair of this.cookieHeader.split(";")) {
      const idx = pair.indexOf("=");
      if (idx > 0) jar.set(pair.slice(0, idx).trim(), pair.slice(idx + 1).trim());
    }
    if (headerSession) jar.set("session", sessionId!);
    for (const value of values) {
      const first = value.split(";")[0]?.trim() ?? "";
      const idx = first.indexOf("=");
      if (idx <= 0) continue;
      const name = first.slice(0, idx).trim();
      const val = first.slice(idx + 1).trim();
      const expired = /(^|;)\s*max-age\s*=\s*0/i.test(value) ||
        /(^|;)\s*expires\s*=\s*Thu,\s*01\s*Jan\s*1970/i.test(value);
      if (expired) jar.delete(name);
      else jar.set(name, val);
    }
    const merged = [...jar].map(([name, val]) => `${name}=${val}`).join("; ");
    if (merged && merged !== this.cookieHeader) {
      this.cookieHeader = merged;
      saveCookie(this.config, merged);
    }
  }

  private assertSession(res: Response, body: string, path: string): void {
    const location = res.headers.get("location") ?? "";
    const redirectedToLogin =
      res.status >= 300 && res.status < 400 && LOCATION_LOGIN_HINT.test(location);
    const contentType = res.headers.get("content-type") ?? "";
    const looksLikeHtml = /text\/html/i.test(contentType) || /^\s*</.test(body.slice(0, 20));
    const bodyLooksLikeLogin =
      res.status < 400 && looksLikeHtml && BODY_LOGIN_HINT.test(body.slice(0, 3000));
    // 雲科 eclass 未登入时 /api/* 统一回 403；开源 TronClass 多为 401 或 302 到 CAS/SSO。
    if (res.status === 401 || res.status === 403 || redirectedToLogin || bodyLooksLikeLogin) {
      const hint =
        res.status === 403
          ? "（平台对未登入请求通常回 403；也可能是此帐号无权存取该资源）"
          : "";
      throw new SessionExpiredError(
        `Session 已失效或被导向登入页${hint}。` +
          `请重新登入 ${this.config.baseUrl} 后执行 "npm run login" 自动更新 cookie 档（或手动更新 cookie 档）再重试。` +
          `（请求：${path}，状态 ${res.status}）`,
      );
    }
  }

  private async raw(path: string, init?: RequestInit): Promise<string> {
    return this.enqueue(async () => {
      const url = new URL(path, `${this.config.baseUrl}/`);
      const res = await fetch(url, {
        ...init,
        redirect: "manual",
        headers: {
          Accept: "application/json, text/plain, */*",
          Cookie: this.cookieHeader,
          "User-Agent": this.config.userAgent,
          ...init?.headers,
        },
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
      const body = await res.text();
      this.assertSession(res, body, path);
      // 认证通过（含 404/500 等非认证错误）才轮替 cookie：若平台在错误回应也换了 session，先写回再抛错；
      // 401/403/登入页的清除或匿名 Set-Cookie 绝不写回。
      this.captureCookies(res.headers);
      if (!res.ok) {
        throw new ApiError(`API ${res.status} ${path}: ${body.slice(0, 400)}`, res.status, body);
      }
      return body;
    });
  }

  async getJson<T = unknown>(path: string): Promise<T> {
    const body = await this.raw(path);
    try {
      return JSON.parse(body) as T;
    } catch {
      throw new ApiError(`API 回传非 JSON（${body.slice(0, 200)}）`, 200, body);
    }
  }

  private assertDownloadHost(target: URL): void {
    if (!isDownloadHostAllowed(target.hostname, this.downloadHosts)) {
      throw new Error(
        `下载主机不在允许清单内：${target.hostname}。请只下载 TronClass 教材；若平台改用其他媒体主机，请将其加入 TRONCLASS_DOWNLOAD_HOSTS。`,
      );
    }
  }

  /** 下载附件到本机；不改变平台上的任何资料。 */
  async download(fileUrl: string, destDir?: string): Promise<DownloadResult> {
    const base = new URL(this.config.baseUrl);
    let current: URL;
    try {
      current = new URL(fileUrl, `${this.config.baseUrl}/`);
    } catch {
      throw new Error(`无效的下载 URL：${fileUrl}`);
    }
    if (current.protocol !== "http:" && current.protocol !== "https:") {
      throw new Error(`只允许下载 http(s) URL，已拒绝：${current.protocol}`);
    }
    this.assertDownloadHost(current);
    const dir = resolveDownloadDirectory(this.config.downloadDir, destDir);
    let res!: Response;
    let responseUrl = current;
    for (let hop = 0; ; hop++) {
      const target = current;
      const sameOrigin = target.origin === base.origin;
      responseUrl = target;
      res = await this.enqueue(async () => {
        const headers: Record<string, string> = { "User-Agent": this.config.userAgent };
        // 签名 URL 自带 token；绝不把 session cookie 送到外部媒体主机，也不随 http 降级外泄。
        if (target.origin === base.origin) headers.Cookie = this.cookieHeader;
        return fetch(target, {
          redirect: "manual",
          headers,
          signal: AbortSignal.timeout(this.config.timeoutMs),
        });
      });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location") ?? "";
        await res.body?.cancel().catch(() => undefined);
        if (hop >= MAX_REDIRECTS) {
          throw new ApiError(`下载重导次数超过上限（${MAX_REDIRECTS}）`, 310, "");
        }
        if (!location) throw new ApiError(`下载重导缺少 Location：${res.status}`, res.status, "");
        let next: URL;
        try {
          next = new URL(location, target);
        } catch {
          throw new ApiError(`下载重导 Location 无效：${location}`, res.status, "");
        }
        if (next.protocol !== "http:" && next.protocol !== "https:") {
          throw new ApiError(`下载重导目标协定不允许：${next.protocol}`, res.status, "");
        }
        if (LOCATION_LOGIN_HINT.test(next.href)) {
          throw new SessionExpiredError("下载被导向登入页，请更新 cookie。");
        }
        this.assertDownloadHost(next);
        current = next;
        continue;
      }
      break;
    }
    const sameOriginResponse = responseUrl.origin === base.origin;
    if (sameOriginResponse && res.status !== 401 && res.status !== 403) this.captureCookies(res.headers);
    if (!res.ok) {
      if (sameOriginResponse && (res.status === 401 || res.status === 403)) {
        throw new SessionExpiredError(
          `下载失败（状态 ${res.status}）；session 可能已失效或无权下载，请重新登入后执行 "npm run login" 更新 cookie（或手动更新）再重试。`,
        );
      }
      throw new ApiError(`下载失败 ${res.status} ${responseUrl.href}`, res.status, "");
    }

    const disposition = res.headers.get("content-disposition") ?? "";
    const star = disposition.match(/filename\*\s*=\s*(?:UTF-8|utf-8)\'\'([^;]+)/i);
    const plain = disposition.match(/filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;]+)/i);
    let rawName = "";
    if (star) {
      try {
        rawName = decodeURIComponent(star[1].trim());
      } catch {
        rawName = star[1].trim();
      }
    } else if (plain) {
      rawName = (plain[1] ?? plain[2] ?? "").trim();
    }
    const pathBase = basename(responseUrl.pathname);
    let fallbackName = pathBase;
    try {
      fallbackName = decodeURIComponent(pathBase);
    } catch {
      /* keep encoded name */
    }
    let filename = rawName || fallbackName;
    filename = filename.replace(/[<>:"\\/|?*\x00-\x1f]/g, "_").trim().slice(0, 180);
    if (!filename || filename === "." || filename === "..") filename = "download";

    mkdirSync(dir, { recursive: true });
    let path = resolve(dir, filename);
    let n = 2;
    // Never overwrite an existing download.
    while (existsSync(path)) {
      const dot = filename.lastIndexOf(".");
      const stem = dot > 0 ? filename.slice(0, dot) : filename;
      const ext = dot > 0 ? filename.slice(dot) : "";
      path = resolve(dir, `${stem} (${n++})${ext}`);
    }
    const bytes = Buffer.from(await res.arrayBuffer());
    writeFileSync(path, bytes);
    return { path, filename, contentType: res.headers.get("content-type") ?? "application/octet-stream", bytes: bytes.length };
  }
}
