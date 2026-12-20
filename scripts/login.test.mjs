import { test } from "node:test";
import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { buildCookieHeader, buildOptions, findBrowser, parseArgs, sessionValue } from "./login.mjs";

test("buildCookieHeader keeps only base-host cookies, skips expired and puts session first", () => {
  const now = 1_000_000_000;
  const cookies = [
    { name: "SSO", value: "sso", domain: ".yuntech.edu.tw", path: "/", expires: -1 },
    { name: "IDENT", value: "id", domain: "identity.yuntech.edu.tw", path: "/", expires: -1 },
    { name: "session", value: "V2-abc", domain: "eclass.yuntech.edu.tw", path: "/", session: true },
    { name: "locale", value: "zh-TW", domain: ".eclass.yuntech.edu.tw", path: "/", expires: now / 1000 + 3600 },
    { name: "old", value: "x", domain: "eclass.yuntech.edu.tw", path: "/", expires: now / 1000 - 10 },
    { name: "secureOnly", value: "y", domain: "eclass.yuntech.edu.tw", path: "/", secure: true, session: true },
  ];
  assert.equal(buildCookieHeader(cookies, "http://eclass.yuntech.edu.tw", now), "session=V2-abc; locale=zh-TW");
  assert.equal(buildCookieHeader(cookies, "https://eclass.yuntech.edu.tw", now), "session=V2-abc; locale=zh-TW; secureOnly=y");
  assert.equal(sessionValue(cookies, "https://eclass.yuntech.edu.tw", now), "V2-abc");
  assert.equal(buildCookieHeader(cookies, "https://other.example", now), "");
  assert.equal(buildCookieHeader([], "https://eclass.yuntech.edu.tw", now), "");
  const local = [{ name: "session", value: "V2-http", domain: "127.0.0.1", path: "/", session: true }];
  assert.equal(buildCookieHeader(local, "http://127.0.0.1:8080"), "session=V2-http");
});

test("parseArgs handles options and rejects bad input", () => {
  assert.deepEqual(parseArgs(["--timeout", "45", "--profile", "C:\\profiles\\p", "--browser", "/b", "--headless"]), {
    help: false,
    timeoutMs: 45000,
    profileDir: "C:\\profiles\\p",
    browserPath: "/b",
    headless: true,
  });
  assert.equal(parseArgs(["--help"]).help, true);
  assert.throws(() => parseArgs(["--timeout", "abc"]), /正數/);
  assert.throws(() => parseArgs(["--bogus"]), /未知的參數/);
  assert.throws(() => parseArgs(["--timeout"]), /缺少參數值/);
});

test("findBrowser prefers env override and probes platform paths", () => {
  const winEnv = { ProgramFiles: "C:\\PF", LOCALAPPDATA: "C:\\L" };
  const seen = [];
  const exists = (p) => {
    seen.push(p);
    return p === "C:\\PF\\Microsoft\\Edge\\Application\\msedge.exe";
  };
  assert.equal(findBrowser(winEnv, "win32", exists), "C:\\PF\\Microsoft\\Edge\\Application\\msedge.exe");
  assert.ok(seen.some((p) => p.includes("Google\\Chrome\\Application\\chrome.exe")));
  assert.equal(
    findBrowser({ ...winEnv, YUNTECH_BROWSER_PATH: "/custom/chrome" }, "win32", (p) => p === "/custom/chrome"),
    "/custom/chrome",
  );
  assert.equal(findBrowser({ YUNTECH_BROWSER_PATH: "/missing" }, "win32", () => false), undefined);

  const linuxEnv = { PATH: ["/usr/bin", "/opt/bin"].join(":") };
  assert.equal(findBrowser(linuxEnv, "linux", (p) => p === "/opt/bin/chromium-browser"), "/opt/bin/chromium-browser");

  const macPath = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  assert.equal(findBrowser({}, "darwin", (p) => p === macPath), macPath);
});

test("buildOptions normalizes base URL, cookie path and timeouts", () => {
  const opts = buildOptions(parseArgs(["--timeout", "12"]), {
    TRONCLASS_BASE_URL: "https://eclass.yuntech.edu.tw/",
    TRONCLASS_COOKIE_FILE: "/tmp/cookie.txt",
    TRONCLASS_RPM: "60",
    YUNTECH_LOGIN_TIMEOUT_MS: "999999",
  });
  assert.equal(opts.baseUrl, "https://eclass.yuntech.edu.tw");
  assert.equal(opts.cookieFile, resolve("/tmp/cookie.txt"));
  assert.equal(opts.timeoutMs, 12000);
  assert.equal(opts.rpm, 60);
  assert.equal(opts.headless, false);
  assert.equal(opts.profileDir, join(homedir(), ".yuntech-tronclass-mcp", "browser-profile"));

  const fromEnv = buildOptions(parseArgs([]), { YUNTECH_LOGIN_TIMEOUT_MS: "42000" });
  assert.equal(fromEnv.timeoutMs, 42000);
  assert.throws(() => buildOptions(parseArgs([]), { TRONCLASS_BASE_URL: "file:///etc/passwd" }), /只接受 http/);
  assert.throws(() => buildOptions(parseArgs([]), { TRONCLASS_BASE_URL: "not a url" }), /不是有效 URL/);
});
