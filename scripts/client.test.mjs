import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ApiError, SessionExpiredError, TronClassClient } from "../dist/client.js";
import { buildDownloadHosts, isDownloadHostAllowed, loadConfig, normalizeCookieHeader } from "../dist/config.js";

function startServer(handler) {
  return new Promise((resolvePromise) => {
    const server = createServer(handler);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const url = `http://127.0.0.1:${address.port}`;
      resolvePromise({
        url,
        server,
        async stop() {
          server.closeAllConnections?.();
          await new Promise((done) => server.close(done));
        },
      });
    });
  });
}

function makeConfig(baseUrl, overrides = {}) {
  return {
    baseUrl,
    cookieHeader: "session=V2-test-initial; other=keep",
    downloadDir: overrides.downloadDir ?? join(tmpdir(), "yuntech-unused"),
    rpm: 60000,
    timeoutMs: 5000,
    userAgent: "offline-test",
    ...overrides,
  };
}

function tmpDir() {
  return mkdtempSync(join(tmpdir(), "yuntech-test-"));
}

test("normalizeCookieHeader strips Cookie prefix, BOM, newlines and trailing semicolons", () => {
  assert.equal(
    normalizeCookieHeader("\uFEFFCookie:  session=V2-abc ;  foo=bar ;; \n"),
    "session=V2-abc; foo=bar",
  );
  assert.equal(normalizeCookieHeader("session=V2-xyz"), "session=V2-xyz");
  assert.equal(normalizeCookieHeader("V2-abc.def_123"), "session=V2-abc.def_123");
  assert.equal(normalizeCookieHeader("Cookie: V2-abc.def_123"), "session=V2-abc.def_123");
  assert.equal(normalizeCookieHeader("foo=bar"), "foo=bar");
});

test("loadConfig reads, normalizes and validates the cookie file", () => {
  const dir = tmpDir();
  const file = join(dir, "cookie.txt");
  writeFileSync(file, "\uFEFFCookie: session=V2-from-file; foo=bar;\n");
  const keys = ["TRONCLASS_COOKIE_FILE", "TRONCLASS_SESSION_COOKIE", "TRONCLASS_BASE_URL"];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  try {
    process.env.TRONCLASS_COOKIE_FILE = file;
    delete process.env.TRONCLASS_SESSION_COOKIE;
    process.env.TRONCLASS_BASE_URL = "https://eclass.yuntech.edu.tw/";
    const config = loadConfig();
    assert.equal(config.baseUrl, "https://eclass.yuntech.edu.tw");
    assert.equal(config.cookieHeader, "session=V2-from-file; foo=bar");

    process.env.TRONCLASS_SESSION_COOKIE = "foo=bar";
    delete process.env.TRONCLASS_COOKIE_FILE;
    assert.throws(() => loadConfig(), /找不到 session=/);
  } finally {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadConfig builds the download allowlist from base host, default media host and TRONCLASS_DOWNLOAD_HOSTS", () => {
  const keys = [
    "TRONCLASS_BASE_URL",
    "TRONCLASS_COOKIE_FILE",
    "TRONCLASS_SESSION_COOKIE",
    "TRONCLASS_DOWNLOAD_DIR",
    "TRONCLASS_DOWNLOAD_HOSTS",
  ];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  try {
    delete process.env.TRONCLASS_COOKIE_FILE;
    delete process.env.TRONCLASS_DOWNLOAD_DIR;
    delete process.env.TRONCLASS_DOWNLOAD_HOSTS;
    process.env.TRONCLASS_SESSION_COOKIE = "session=V2-test-initial";
    process.env.TRONCLASS_BASE_URL = "https://eclass.yuntech.edu.tw/";
    const defaults = loadConfig();
    assert.equal(defaults.downloadDir, resolve("downloads"));
    assert.deepEqual(defaults.downloadHosts, ["eclass.yuntech.edu.tw", "tcmedia.yuntech.edu.tw"]);

    process.env.TRONCLASS_BASE_URL = "https://custom.example/";
    assert.deepEqual(loadConfig().downloadHosts, ["custom.example", "tcmedia.yuntech.edu.tw"]);

    process.env.TRONCLASS_BASE_URL = "https://eclass.yuntech.edu.tw/";
    process.env.TRONCLASS_DOWNLOAD_HOSTS = "cdn.example.test, *.yuntech.edu.tw";
    const extended = loadConfig();
    assert.deepEqual(extended.downloadHosts, [
      "eclass.yuntech.edu.tw",
      "tcmedia.yuntech.edu.tw",
      "cdn.example.test",
      "*.yuntech.edu.tw",
    ]);
    assert.equal(isDownloadHostAllowed("cdn.example.test", extended.downloadHosts), true);
    assert.equal(isDownloadHostAllowed("media.yuntech.edu.tw", extended.downloadHosts), true);
    assert.equal(isDownloadHostAllowed("yuntech.edu.tw", extended.downloadHosts), false);
    assert.equal(isDownloadHostAllowed("evil-yuntech.edu.tw", extended.downloadHosts), false);
    assert.equal(isDownloadHostAllowed("cdn.example.test.evil.example", extended.downloadHosts), false);
    assert.equal(isDownloadHostAllowed("localhost", extended.downloadHosts), false);

    process.env.TRONCLASS_DOWNLOAD_HOSTS = "https://evil.example";
    assert.throws(() => loadConfig(), /TRONCLASS_DOWNLOAD_HOSTS.*无效项目/);
    process.env.TRONCLASS_DOWNLOAD_HOSTS = "*.yuntech.edu.tw:443";
    assert.throws(() => loadConfig(), /TRONCLASS_DOWNLOAD_HOSTS/);
    process.env.TRONCLASS_DOWNLOAD_HOSTS = "*";
    assert.throws(() => loadConfig(), /TRONCLASS_DOWNLOAD_HOSTS/);
  } finally {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
});

test("guard maps 401, 403, login redirects and login HTML to SessionExpiredError", async () => {
  const srv = await startServer((req, res) => {
    const path = new URL(req.url, "http://x").pathname;
    if (path === "/api/expired401") {
      res.writeHead(401, { "content-type": "application/json" });
      res.end('{"error":"unauthorized"}');
    } else if (path === "/api/forbidden403") {
      res.writeHead(403);
      res.end("");
    } else if (path === "/api/redirect-login") {
      res.writeHead(302, { location: "https://identity.yuntech.edu.tw/cas/login?service=x" });
      res.end();
    } else if (path === "/api/redirect-sso") {
      res.writeHead(302, { location: "https://webapp.yuntech.edu.tw/YuntechSSO/Account/Login" });
      res.end();
    } else if (path === "/api/login-page") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end("<html><body><script>location='https://webapp.yuntech.edu.tw/YuntechSSO/Account/Login'</script></body></html>");
    } else if (path === "/api/notfound") {
      res.writeHead(404, { "content-type": "application/json" });
      res.end('{"message":"not found"}');
    } else if (path === "/api/plain") {
      res.writeHead(500, { "content-type": "text/plain" });
      res.end("boom");
    } else if (path === "/api/content-mentions-login") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ title: "請先登入以查看完整公告" }));
    } else {
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"ok":true}');
    }
  });
  try {
    const client = new TronClassClient(makeConfig(srv.url));
    for (const path of ["/api/expired401", "/api/forbidden403", "/api/redirect-login", "/api/redirect-sso", "/api/login-page"]) {
      await assert.rejects(client.getJson(path), SessionExpiredError, path);
    }
    await assert.rejects(client.getJson("/api/notfound"), (error) => error instanceof ApiError && error.status === 404);
    await assert.rejects(client.getJson("/api/plain"), (error) => error instanceof ApiError && error.status === 500 && /boom/.test(error.body));
    assert.deepEqual(await client.getJson("/api/content-mentions-login"), { title: "請先登入以查看完整公告" });
  } finally {
    await srv.stop();
  }
});

test("session rotation updates in-process cookie, merges cookies and never persists rejected responses", async () => {
  const dir = tmpDir();
  const cookieFile = join(dir, "cookie.txt");
  writeFileSync(cookieFile, "session=V2-old; other=keep\n");
  let seenCookie = "";
  let forbidCount = 0;
  const srv = await startServer((req, res) => {
    const path = new URL(req.url, "http://x").pathname;
    seenCookie = req.headers.cookie ?? "";
    if (path === "/api/rotate") {
      res.writeHead(200, {
        "content-type": "application/json",
        "set-cookie": ["session=V2-rotated; Path=/; HttpOnly", "extra=1; Path=/"],
      });
      res.end('{"ok":true}');
    } else if (path === "/api/xsid") {
      res.writeHead(200, { "content-type": "application/json", "x-session-id": "V2-from-header-9876" });
      res.end('{"ok":true}');
    } else if (path === "/api/forbidden") {
      forbidCount += 1;
      res.writeHead(403, { "set-cookie": "session=; Max-Age=0; Path=/" });
      res.end("");
    } else if (path === "/api/missing-rotated") {
      res.writeHead(404, { "content-type": "application/json", "set-cookie": "session=V2-rotated-404; Path=/; HttpOnly" });
      res.end('{"message":"not found"}');
    } else if (path === "/api/echo") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ cookie: req.headers.cookie ?? "" }));
    } else {
      res.writeHead(404);
      res.end("");
    }
  });
  try {
    const client = new TronClassClient(makeConfig(srv.url, { cookieFile }));
    await client.getJson("/api/rotate");
    const afterRotate = "session=V2-rotated; other=keep; extra=1";
    assert.equal(readFileSync(cookieFile, "utf8").trim(), afterRotate);
    assert.equal((await client.getJson("/api/echo")).cookie, afterRotate);

    await client.getJson("/api/xsid");
    const afterHeader = "session=V2-from-header-9876; other=keep; extra=1";
    assert.equal(readFileSync(cookieFile, "utf8").trim(), afterHeader);
    assert.equal((await client.getJson("/api/echo")).cookie, afterHeader);

    await assert.rejects(client.getJson("/api/missing-rotated"), (error) => error instanceof ApiError && error.status === 404);
    const after404 = "session=V2-rotated-404; other=keep; extra=1";
    assert.equal(readFileSync(cookieFile, "utf8").trim(), after404);
    assert.equal((await client.getJson("/api/echo")).cookie, after404);

    await assert.rejects(client.getJson("/api/forbidden"), SessionExpiredError);
    assert.equal(forbidCount, 1);
    assert.equal(readFileSync(cookieFile, "utf8").trim(), after404);
    assert.equal((await client.getJson("/api/echo")).cookie, after404);
  } finally {
    await srv.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("requests are serialized and spaced by rpm", async () => {
  const hits = [];
  const srv = await startServer((req, res) => {
    hits.push(Date.now());
    setTimeout(() => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"ok":true}');
    }, 15);
  });
  try {
    // 1200 rpm -> 50 ms gap between request starts.
    const client = new TronClassClient(makeConfig(srv.url, { rpm: 1200 }));
    const started = Date.now();
    await Promise.all([client.getJson("/api/1"), client.getJson("/api/2"), client.getJson("/api/3")]);
    const elapsed = Date.now() - started;
    assert.equal(hits.length, 3);
    assert.ok(hits[1] - hits[0] >= 40, `gap1=${hits[1] - hits[0]}`);
    assert.ok(hits[2] - hits[1] >= 40, `gap2=${hits[2] - hits[1]}`);
    assert.ok(elapsed >= 95, `elapsed=${elapsed}`);
  } finally {
    await srv.stop();
  }
});

test("download keeps cookies same-origin, never sends them to external hosts, and sanitizes results", async () => {
  const dir = tmpDir();
  const downloadDir = join(dir, "downloads");
  const mediaCookies = [];
  const media = await startServer((req, res) => {
    mediaCookies.push(req.headers.cookie);
    res.writeHead(200, {
      "content-type": "application/pdf",
      "content-disposition": "attachment; filename*=UTF-8''%E6%95%99%E6%9D%90%20100%25.pdf",
    });
    res.end("MEDIA");
  });
  const mainHits = [];
  const main = await startServer((req, res) => {
    const path = new URL(req.url, "http://x").pathname;
    mainHits.push({ path, cookie: req.headers.cookie });
    if (path === "/file/direct") {
      res.writeHead(200, { "content-type": "text/plain", "content-disposition": 'attachment; filename="plain.txt"' });
      res.end("HELLO");
    } else if (path === "/file/redirect-same") {
      res.writeHead(302, { location: "/file/direct" });
      res.end();
    } else if (path === "/file/redirect-external") {
      res.writeHead(302, { location: `${media.url}/media/file.pdf` });
      res.end();
    } else if (path === "/file/redirect-login") {
      res.writeHead(302, { location: "https://identity.yuntech.edu.tw/cas/login?service=x" });
      res.end();
    } else if (path === "/file/redirect-scheme") {
      res.writeHead(302, { location: "file:///etc/passwd" });
      res.end();
    } else if (path === "/file/redirect-loop") {
      res.writeHead(302, { location: "/file/redirect-loop" });
      res.end();
    } else if (path === "/file/auth-401") {
      res.writeHead(401, { "content-type": "application/json" });
      res.end('{"message":""}');
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  try {
    const client = new TronClassClient(makeConfig(main.url, { downloadDir }));

    const first = await client.download("/file/direct");
    assert.equal(first.filename, "plain.txt");
    assert.equal(first.bytes, 5);
    assert.equal(first.path, join(downloadDir, "plain.txt"));
    assert.equal(readFileSync(first.path, "utf8"), "HELLO");

    const second = await client.download("/file/direct");
    assert.equal(second.filename, "plain.txt");
    assert.equal(second.path, join(downloadDir, "plain (2).txt"));
    assert.ok(existsSync(second.path));

    const same = await client.download("/file/redirect-same");
    assert.equal(same.filename, "plain.txt");
    assert.equal(same.path, join(downloadDir, "plain (3).txt"));
    const sameHops = mainHits.filter((hit) => hit.path === "/file/redirect-same" || hit.path === "/file/direct");
    assert.ok(sameHops.every((hit) => (hit.cookie ?? "").includes("session=V2-test-initial")));

    const external = await client.download("/file/redirect-external");
    assert.equal(external.filename, "教材 100%.pdf");
    assert.equal(external.bytes, 5);
    assert.equal(external.contentType, "application/pdf");
    assert.equal(readFileSync(external.path, "utf8"), "MEDIA");
    assert.deepEqual(mediaCookies, [undefined]);
    const externalHop = mainHits.find((hit) => hit.path === "/file/redirect-external");
    assert.ok((externalHop.cookie ?? "").includes("session=V2-test-initial"));

    await assert.rejects(client.download("/file/redirect-login"), SessionExpiredError);
    await assert.rejects(client.download("/file/auth-401"), SessionExpiredError);
    await assert.rejects(client.download("file:///etc/passwd"), /只允许下载 http\(s\) URL/);
    await assert.rejects(client.download("/file/redirect-scheme"), (error) => error instanceof ApiError && /协定不允许/.test(error.message));
    await assert.rejects(client.download("/file/redirect-loop"), (error) => error instanceof ApiError && /上限/.test(error.message));
    const loopHits = mainHits.filter((hit) => hit.path === "/file/redirect-loop");
    assert.equal(loopHits.length, 7);
    assert.equal(mediaCookies.length, 1, "no extra request may reach the external media host");
  } finally {
    await main.stop();
    await media.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("download host allowlist checks every redirect, allows configured patterns, and never fetches blocked hosts", async () => {
  const dir = tmpDir();
  const downloadDir = join(dir, "downloads");
  const hits = [];
  const main = await startServer((req, res) => {
    const path = new URL(req.url, "http://x").pathname;
    hits.push({ path, cookie: req.headers.cookie });
    if (path === "/file/redirect-media") {
      res.writeHead(302, { location: "https://tcmedia.yuntech.edu.tw/media/file.txt" });
      res.end();
    } else if (path === "/file/redirect-cdn") {
      res.writeHead(302, { location: "https://cdn.example.test/cdn/file.txt" });
      res.end();
    } else if (path === "/file/redirect-evil") {
      res.writeHead(302, { location: "https://evil.example/payload" });
      res.end();
    } else if (path === "/file/redirect-meta") {
      res.writeHead(302, { location: "http://169.254.169.254/latest/meta-data/" });
      res.end();
    } else if (path === "/file/redirect-apex") {
      res.writeHead(302, { location: "https://example.test/apex" });
      res.end();
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  const realFetch = globalThis.fetch;
  const remoteFetches = [];
  globalThis.fetch = async (input, init) => {
    const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const target = new URL(href);
    const headers = init?.headers ?? {};
    remoteFetches.push({ host: target.hostname, href, cookie: headers.Cookie ?? headers.cookie });
    if (target.hostname === "tcmedia.yuntech.edu.tw" || target.hostname === "cdn.example.test") {
      const name = target.hostname === "tcmedia.yuntech.edu.tw" ? "media.txt" : "cdn.txt";
      return new Response("REMOTE:" + target.hostname, {
        status: 200,
        headers: { "content-type": "text/plain", "content-disposition": 'attachment; filename="' + name + '"' },
      });
    }
    return realFetch(input, init);
  };
  try {
    const downloadHosts = buildDownloadHosts(main.url, "*.example.test");
    const client = new TronClassClient(makeConfig(main.url, { downloadDir, downloadHosts }));

    const media = await client.download("/file/redirect-media");
    assert.equal(media.filename, "media.txt");
    assert.equal(media.path, join(downloadDir, "media.txt"));
    assert.equal(readFileSync(media.path, "utf8"), "REMOTE:tcmedia.yuntech.edu.tw");

    const cdn = await client.download("/file/redirect-cdn");
    assert.equal(cdn.filename, "cdn.txt");
    assert.equal(cdn.path, join(downloadDir, "cdn.txt"));
    assert.equal(readFileSync(cdn.path, "utf8"), "REMOTE:cdn.example.test");

    const remoteHops = remoteFetches.filter((entry) => entry.host !== "127.0.0.1");
    assert.deepEqual(remoteHops.map((entry) => entry.host), ["tcmedia.yuntech.edu.tw", "cdn.example.test"]);
    for (const hop of remoteHops) {
      assert.equal(hop.cookie, undefined, "cross-origin media host must not receive the session cookie");
    }
    assert.ok(hits.every((hit) => (hit.cookie ?? "").includes("session=V2-test-initial")));

    const before = remoteFetches.filter((entry) => entry.host !== "127.0.0.1").length;
    await assert.rejects(client.download("/file/redirect-evil"), /不在允许清单/);
    await assert.rejects(client.download("/file/redirect-meta"), /不在允许清单/);
    await assert.rejects(client.download("/file/redirect-apex"), /不在允许清单/);
    await assert.rejects(client.download("https://evil.example/direct"), /不在允许清单/);
    await assert.rejects(client.download("http://169.254.169.254/latest/meta-data/"), /不在允许清单/);
    const after = remoteFetches.filter((entry) => entry.host !== "127.0.0.1").length;
    assert.equal(after, before, "blocked hosts must not be fetched");
    for (const blocked of ["evil.example", "169.254.169.254", "example.test"]) {
      assert.ok(remoteFetches.every((entry) => entry.host !== blocked), blocked + " must not be fetched");
    }
  } finally {
    globalThis.fetch = realFetch;
    await main.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("download destDir is confined to TRONCLASS_DOWNLOAD_DIR, including symlink escapes", async () => {
  const base = tmpDir();
  const downloadDir = join(base, "downloads");
  const outside = join(base, "outside");
  let hits = 0;
  const srv = await startServer((req, res) => {
    hits += 1;
    res.writeHead(200, {
      "content-type": "text/plain",
      "content-disposition": 'attachment; filename="plain.txt"',
    });
    res.end("HELLO");
  });
  let linkPath;
  try {
    const client = new TronClassClient(makeConfig(srv.url, { downloadDir }));

    const rootFile = await client.download("/file/direct");
    assert.equal(rootFile.path, join(downloadDir, "plain.txt"));
    assert.equal(readFileSync(rootFile.path, "utf8"), "HELLO");

    const relativeFile = await client.download("/file/direct", "sub");
    assert.equal(relativeFile.path, join(downloadDir, "sub", "plain.txt"));
    assert.equal(readFileSync(relativeFile.path, "utf8"), "HELLO");

    const absoluteInside = await client.download("/file/direct", join(downloadDir, "abs"));
    assert.equal(absoluteInside.path, join(downloadDir, "abs", "plain.txt"));

    const hitsAfterValid = hits;
    await assert.rejects(client.download("/file/direct", "../escape"), /下载根目录/);
    await assert.rejects(client.download("/file/direct", "sub/../../escape"), /下载根目录/);
    await assert.rejects(client.download("/file/direct", outside), /下载根目录/);
    await assert.rejects(client.download("/file/direct", downloadDir + "-sibling"), /下载根目录/);
    assert.equal(hits, hitsAfterValid, "invalid destDir must fail before any HTTP request");
    assert.equal(existsSync(join(base, "escape")), false);
    assert.equal(existsSync(outside), false);
    assert.equal(existsSync(downloadDir + "-sibling"), false);

    mkdirSync(downloadDir, { recursive: true });
    mkdirSync(outside, { recursive: true });
    linkPath = join(downloadDir, "link-outside");
    let linked = false;
    try {
      symlinkSync(outside, linkPath, process.platform === "win32" ? "junction" : "dir");
      linked = true;
    } catch {
      /* 無權限建立連結的環境略過 symlink 子測試 */
    }
    if (linked) {
      const hitsBeforeLink = hits;
      await assert.rejects(client.download("/file/direct", "link-outside"), /下载根目录/);
      await assert.rejects(client.download("/file/direct", join("link-outside", "nested")), /下载根目录/);
      assert.equal(hits, hitsBeforeLink, "symlink escape must fail before any HTTP request");
      assert.equal(existsSync(join(outside, "plain.txt")), false);
      assert.equal(existsSync(join(outside, "nested")), false);
    }
  } finally {
    if (linkPath) {
      try {
        rmSync(linkPath, { recursive: false, force: true });
      } catch {
        /* ignore link cleanup errors */
      }
    }
    await srv.stop();
    rmSync(base, { recursive: true, force: true });
  }
});
