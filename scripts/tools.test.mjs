import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { TronClassClient } from "../dist/client.js";
import { registerTools } from "../dist/tools.js";

function startServer(handler) {
  return new Promise((resolvePromise) => {
    const server = createServer(handler);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolvePromise({
        url: `http://127.0.0.1:${address.port}`,
        async stop() {
          server.closeAllConnections?.();
          await new Promise((done) => server.close(done));
        },
      });
    });
  });
}

async function connectPair(cookieHeader) {
  const requests = [];
  const httpServer = await startServer((req, res) => {
    const url = new URL(req.url, "http://x");
    requests.push({ path: url.pathname, search: url.search, cookie: req.headers.cookie ?? "" });
    if (url.pathname === "/api/my-semesters") {
      if (cookieHeader.includes("V2-invalid")) {
        res.writeHead(403);
        res.end("");
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ semesters: [{ id: 1 }, { id: 2 }] }));
      return;
    }
    if (url.pathname === "/api/profile") {
      res.writeHead(404, { "content-type": "application/json" });
      res.end('{"message":"not found"}');
      return;
    }
    if (url.pathname === "/api/users/me") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: 7, name: "Test User", user_no: "M1234567" }));
      return;
    }
    if (url.pathname === "/api/my-courses") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ courses: [{ id: 42, name: "Test Course" }] }));
      return;
    }
    if (url.pathname === "/api/courses/42/homework-activities") {
      const page = Number(url.searchParams.get("page"));
      const body = page === 1
        ? { homework_activities: [{ id: 1 }], pages: 2 }
        : { homework_activities: [{ id: 2 }, { id: 3 }], pages: 2 };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
      return;
    }
    if (url.pathname === "/api/courses/42/activities") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ activities: [{ id: 9, uploads: [{ id: 100 }] }] }));
      return;
    }
    if (url.pathname === "/api/todos") {
      res.writeHead(500, { "content-type": "text/plain" });
      res.end("todo backend down");
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end("{}");
  });
  const config = {
    baseUrl: httpServer.url,
    cookieHeader,
    downloadDir: "unused",
    rpm: 60000,
    timeoutMs: 5000,
    userAgent: "offline-test",
  };
  const client = new TronClassClient(config);
  const server = new McpServer({ name: "yuntech-tronclass-test", version: "0.1.0" });
  registerTools(server, client);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const mcp = new Client({ name: "tools-test-client", version: "1.0.0" });
  await Promise.all([server.connect(serverTransport), mcp.connect(clientTransport)]);
  return { requests, httpServer, server, mcp };
}

function parse(result) {
  return JSON.parse(result.content[0].text);
}

test("check_auth reports valid and invalid sessions", async () => {
  const okPair = await connectPair("session=V2-valid; other=1");
  try {
    const result = await okPair.mcp.callTool({ name: "check_auth", arguments: {} });
    assert.equal(result.isError, undefined);
    assert.deepEqual(parse(result), { valid: true, semesterCount: 2 });
    assert.equal(okPair.requests[0].cookie, "session=V2-valid; other=1");
  } finally {
    await okPair.httpServer.stop();
    await okPair.server.close();
  }

  const badPair = await connectPair("session=V2-invalid");
  try {
    const result = await badPair.mcp.callTool({ name: "check_auth", arguments: {} });
    assert.equal(result.isError, undefined);
    const payload = parse(result);
    assert.equal(payload.valid, false);
    assert.match(payload.reason, /403/);
  } finally {
    await badPair.httpServer.stop();
    await badPair.server.close();
  }
});

test("whoami falls back to /api/users/me on 404", async () => {
  const pair = await connectPair("session=V2-valid");
  try {
    const result = await pair.mcp.callTool({ name: "whoami", arguments: {} });
    assert.equal(result.isError, undefined);
    assert.equal(parse(result).name, "Test User");
    assert.deepEqual(pair.requests.map((r) => r.path), ["/api/profile", "/api/users/me"]);
  } finally {
    await pair.httpServer.stop();
    await pair.server.close();
  }
});

test("list_courses defaults to ongoing and supports all", async () => {
  const pair = await connectPair("session=V2-valid");
  try {
    await pair.mcp.callTool({ name: "list_courses", arguments: {} });
    await pair.mcp.callTool({ name: "list_courses", arguments: { status: "all" } });
    await pair.mcp.callTool({ name: "list_courses", arguments: { status: "closed" } });
    const conditions = pair.requests.map((r) => JSON.parse(new URLSearchParams(r.search.slice(1)).get("conditions")));
    assert.deepEqual(conditions, [{ status: "ongoing" }, {}, { status: "closed" }]);
  } finally {
    await pair.httpServer.stop();
    await pair.server.close();
  }
});

test("list_homework auto-paginates and supports explicit single pages", async () => {
  const pair = await connectPair("session=V2-valid");
  try {
    const all = await pair.mcp.callTool({ name: "list_homework", arguments: { courseId: 42 } });
    assert.deepEqual(parse(all).map((item) => item.id), [1, 2, 3]);

    const single = await pair.mcp.callTool({ name: "list_homework", arguments: { courseId: 42, page: 2, pageSize: 50 } });
    assert.deepEqual(parse(single).map((item) => item.id), [2, 3]);

    const hwRequests = pair.requests.filter((r) => r.path === "/api/courses/42/homework-activities");
    assert.equal(hwRequests.length, 3);
    const query = (r) => Object.fromEntries(new URLSearchParams(r.search.slice(1)));
    assert.deepEqual(hwRequests.map(query), [
      { page: "1", page_size: "100" },
      { page: "2", page_size: "100" },
      { page: "2", page_size: "50" },
    ]);
  } finally {
    await pair.httpServer.stop();
    await pair.server.close();
  }
});

test("list_materials passes sub_course_id and tool failures set isError", async () => {
  const pair = await connectPair("session=V2-valid");
  try {
    const materials = await pair.mcp.callTool({ name: "list_materials", arguments: { courseId: 42 } });
    assert.deepEqual(parse(materials), [{ id: 9, uploads: [{ id: 100 }] }]);
    await pair.mcp.callTool({ name: "list_materials", arguments: { courseId: 42, subCourseId: 3 } });
    const activityRequests = pair.requests.filter((r) => r.path === "/api/courses/42/activities");
    assert.deepEqual(activityRequests.map((r) => r.search), ["?sub_course_id=0", "?sub_course_id=3"]);

    const failed = await pair.mcp.callTool({ name: "list_todos", arguments: {} });
    assert.equal(failed.isError, true);
    assert.match(failed.content[0].text, /500.*todo backend down/);
  } finally {
    await pair.httpServer.stop();
    await pair.server.close();
  }
});

test("download_material rejects disallowed hosts and destDir outside the download root", async () => {
  const pair = await connectPair("session=V2-valid");
  try {
    const hostResult = await pair.mcp.callTool({
      name: "download_material",
      arguments: { fileUrl: "https://evil.example/file.pdf" },
    });
    assert.equal(hostResult.isError, true);
    assert.match(hostResult.content[0].text, /不在允许清单/);
    assert.match(hostResult.content[0].text, /TRONCLASS_DOWNLOAD_HOSTS/);

    const before = pair.requests.length;
    const dirResult = await pair.mcp.callTool({
      name: "download_material",
      arguments: { fileUrl: "/api/my-semesters", destDir: "../escape" },
    });
    assert.equal(dirResult.isError, true);
    assert.match(dirResult.content[0].text, /下载根目录/);
    assert.match(dirResult.content[0].text, /TRONCLASS_DOWNLOAD_DIR/);
    assert.equal(pair.requests.length, before, "destDir validation must happen before fetching");
  } finally {
    await pair.httpServer.stop();
    await pair.server.close();
  }
});
