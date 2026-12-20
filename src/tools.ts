import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { TronClassClient } from "./client.js";
import { SessionExpiredError } from "./client.js";
import { ok, fail, type ToolResult } from "./format.js";

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

async function guarded(fn: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await fn();
  } catch (error) {
    return fail(`执行失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

function arr(data: Record<string, unknown>, key: string): unknown[] {
  const value = data[key];
  return Array.isArray(value) ? value : [];
}

export function registerTools(server: McpServer, client: TronClassClient): void {

  server.registerTool("check_auth", {
    title: "检查 Session",
    description: "验证目前注入的 session cookie 是否仍有效；不会修改平台资料。",
    inputSchema: {},
    annotations: READ_ONLY,
  }, async () =>
    guarded(async () => {
      try {
        const data = await client.getJson<Record<string, unknown>>("/api/my-semesters");
        return ok({ valid: true, semesterCount: arr(data, "semesters").length });
      } catch (error) {
        if (error instanceof SessionExpiredError) {
          return ok({ valid: false, reason: error.message });
        }
        throw error;
      }
    }),
  );

  server.registerTool("whoami", {
    title: "目前使用者",
    description: "取得目前登入者的姓名、学号、系所与角色。",
    inputSchema: {},
    annotations: READ_ONLY,
  }, async () =>
    guarded(async () => {
      try {
        return ok(await client.getJson<unknown>("/api/profile"));
      } catch (error) {
        if ((error as { status?: number }).status === 404) {
          return ok(await client.getJson<unknown>("/api/users/me"));
        }
        throw error;
      }
    }),
  );

  server.registerTool("list_semesters", {
    title: "列出学期",
    description: "列出我的学期清单。",
    inputSchema: {},
    annotations: READ_ONLY,
  }, async () =>
    guarded(async () => ok(arr(await client.getJson<Record<string, unknown>>("/api/my-semesters"), "semesters"))),
  );

  server.registerTool("list_academic_years", {
    title: "列出学年",
    description: "列出我的学年度清单。",
    inputSchema: {},
    annotations: READ_ONLY,
  }, async () =>
    guarded(async () => ok(arr(await client.getJson<Record<string, unknown>>("/api/my-academic-years"), "academic_years"))),
  );

  server.registerTool("list_courses", {
    title: "列出我的课程",
    description: "列出已选课程；status 可筛选进行中/未开始/已结束。",
    inputSchema: {
      status: z.enum(["ongoing", "notStarted", "closed", "all"]).optional().describe("预设为 ongoing"),
    },
    annotations: READ_ONLY,
  }, async ({ status }) =>
    guarded(async () => {
      const conditions = status === "all" ? {} : { status: status ?? "ongoing" };
      const query = `?conditions=${encodeURIComponent(JSON.stringify(conditions))}`;
      const data = await client.getJson<Record<string, unknown>>(`/api/my-courses${query}`);
      return ok(arr(data, "courses"));
    }),
  );

  server.registerTool("list_recent_courses", {
    title: "最近浏览的课程",
    description: "列出最近浏览过的课程。",
    inputSchema: {},
    annotations: READ_ONLY,
  }, async () =>
    guarded(async () => ok(arr(await client.getJson<Record<string, unknown>>("/api/user/recently-visited-courses"), "visited_courses"))),
  );

  server.registerTool("get_course", {
    title: "课程资讯",
    description: "取得单一课程的详细资讯。",
    inputSchema: { courseId: z.number().int().positive().describe("课程 ID，可由 list_courses 取得") },
    annotations: READ_ONLY,
  }, async ({ courseId }) =>
    guarded(async () => ok(await client.getJson<unknown>(`/api/courses/${courseId}`))),
  );

  server.registerTool("list_course_modules", {
    title: "课程章节",
    description: "列出课程的週次/章节模组。",
    inputSchema: { courseId: z.number().int().positive() },
    annotations: READ_ONLY,
  }, async ({ courseId }) =>
    guarded(async () => ok(arr(await client.getJson<Record<string, unknown>>(`/api/courses/${courseId}/modules`), "modules"))),
  );

  server.registerTool("list_todos", {
    title: "待办事项",
    description: "列出所有课程的待办（作业、测验等）。",
    inputSchema: {},
    annotations: READ_ONLY,
  }, async () =>
    guarded(async () => ok(arr(await client.getJson<Record<string, unknown>>("/api/todos"), "todo_list"))),
  );

  server.registerTool("list_homework", {
    title: "列出作业",
    description: "列出某课程的所有作业（自动翻页），含截止时间与缴交状态。",
    inputSchema: {
      courseId: z.number().int().positive(),
      page: z.number().int().positive().optional().describe("只要单一页面时指定"),
      pageSize: z.number().int().positive().max(200).optional().describe("预设 100"),
    },
    annotations: READ_ONLY,
  }, async ({ courseId, page, pageSize }) =>
    guarded(async () => {
      const size = pageSize ?? 100;
      const fetchPage = (p: number) =>
        client.getJson<Record<string, unknown>>(
          `/api/courses/${courseId}/homework-activities?page=${p}&page_size=${size}`,
        );
      const first = await fetchPage(page ?? 1);
      if (page !== undefined) return ok(arr(first, "homework_activities"));
      const all = [...arr(first, "homework_activities")];
      const totalPages = typeof first.pages === "number" ? first.pages : 1;
      for (let p = 2; p <= Math.min(totalPages, 100); p++) {
        const items = arr(await fetchPage(p), "homework_activities");
        if (items.length === 0) break;
        all.push(...items);
      }
      return ok(all);
    }),
  );

  server.registerTool("get_homework_detail", {
    title: "作业详情",
    description: "取得单一作业的说明、截止时间、我的缴交纪录与草稿。",
    inputSchema: { courseId: z.number().int().positive(), activityId: z.number().int().positive() },
    annotations: READ_ONLY,
  }, async ({ courseId, activityId }) =>
    guarded(async () => {
      try {
        return ok(await client.getJson<unknown>(`/api/courses/${courseId}/homework-activities/${activityId}`));
      } catch (error) {
        if ((error as { status?: number }).status === 404) {
          return ok(await client.getJson<unknown>(`/api/activities/${activityId}`));
        }
        throw error;
      }
    }),
  );

  server.registerTool("list_materials", {
    title: "列出教材与活动",
    description: "列出课程的所有学习活动与教材附件；从结果中取得 upload id 后可呼叫 get_upload_url / download_upload。",
    inputSchema: {
      courseId: z.number().int().positive(),
      subCourseId: z.number().int().optional().describe("预设 0"),
    },
    annotations: READ_ONLY,
  }, async ({ courseId, subCourseId }) =>
    guarded(async () =>
      ok(arr(
        await client.getJson<Record<string, unknown>>(
          `/api/courses/${courseId}/activities?sub_course_id=${subCourseId ?? 0}`,
        ),
        "activities",
      )),
    ),
  );

  server.registerTool("get_upload_info", {
    title: "教材档案资讯",
    description: "取得单一上传档案的 metadata（名称、大小、是否允许下载）。",
    inputSchema: { uploadId: z.number().int().positive() },
    annotations: READ_ONLY,
  }, async ({ uploadId }) =>
    guarded(async () => ok(await client.getJson<unknown>(`/api/uploads/${uploadId}`))),
  );

  server.registerTool("get_upload_url", {
    title: "取得教材下载连结",
    description: "取得有时效性的档案下载 URL（含 token）；仅供下载，勿分享给他人。",
    inputSchema: { uploadId: z.number().int().positive() },
    annotations: READ_ONLY,
  }, async ({ uploadId }) =>
    guarded(async () => ok(await client.getJson<unknown>(`/api/uploads/${uploadId}/url`))),
  );

  server.registerTool("download_upload", {
    title: "下载教材档案",
    description: "以 upload id 下载档案到本机下载根目录（TRONCLASS_DOWNLOAD_DIR）内；会自动取得签名 URL，仅允许清单内主机，也不会把 cookie 送到外部媒体主机。",
    inputSchema: {
      uploadId: z.number().int().positive(),
      destDir: z
        .string()
        .optional()
        .describe("可选：下载根目录（TRONCLASS_DOWNLOAD_DIR）下的相对子目录，或位于其中的绝对路径；不可指向根目录之外"),
    },
    annotations: READ_ONLY,
  }, async ({ uploadId, destDir }) =>
    guarded(async () => {
      const info = await client.getJson<{ url?: string }>(`/api/uploads/${uploadId}/url`);
      if (!info.url) throw new Error("此档案没有可用的下载 URL");
      return ok(await client.download(info.url, destDir));
    }),
  );

  server.registerTool("download_material", {
    title: "依 URL 下载教材",
    description:
      "把指定档案 URL 下载到本机下载根目录（TRONCLASS_DOWNLOAD_DIR）内；仅允许 http(s) 且主机在允许清单内（base URL 主机、tcmedia.yuntech.edu.tw，可用 TRONCLASS_DOWNLOAD_HOSTS 扩充，重导也逐跳检查）；不会在平台写入资料。",
    inputSchema: {
      fileUrl: z
        .string()
        .min(1)
        .describe("相对或绝对 URL，取自 list_materials / get_upload_url；主机必须在允许清单内"),
      destDir: z
        .string()
        .optional()
        .describe("可选：下载根目录（TRONCLASS_DOWNLOAD_DIR）下的相对子目录，或位于其中的绝对路径；不可指向根目录之外"),
    },
    annotations: READ_ONLY,
  }, async ({ fileUrl, destDir }) =>
    guarded(async () => ok(await client.download(fileUrl, destDir))),
  );

  server.registerTool("list_course_bulletins", {
    title: "课程公告",
    description: "列出某课程的公告。",
    inputSchema: {
      courseId: z.number().int().positive(),
      keyword: z.string().optional().describe("可选：关键词筛选"),
    },
    annotations: READ_ONLY,
  }, async ({ courseId, keyword }) =>
    guarded(async () => {
      const conditions = encodeURIComponent(JSON.stringify({
        start_date: "",
        end_date: "",
        keyword: keyword ?? "",
      }));
      const data = await client.getJson<Record<string, unknown>>(
        `/api/courses/${courseId}/bulletins?conditions=${conditions}`,
      );
      return ok(arr(data, "bulletins"));
    }),
  );

  server.registerTool("list_school_bulletins", {
    title: "全校公告",
    description: "列出全校/机构公告。",
    inputSchema: {
      page: z.number().int().positive().optional(),
      pageSize: z.number().int().positive().max(100).optional(),
    },
    annotations: READ_ONLY,
  }, async ({ page, pageSize }) =>
    guarded(async () =>
      ok(arr(
        await client.getJson<Record<string, unknown>>(
          `/api/org-bulletin/bulletins?page=${page ?? 1}&page_size=${pageSize ?? 20}&conditions=${encodeURIComponent("{}")}`,
        ),
        "bulletins",
      )),
    ),
  );

  server.registerTool("list_notifications", {
    title: "通知清单",
    description: "列出平台通知/提醒讯息。",
    inputSchema: {},
    annotations: READ_ONLY,
  }, async () =>
    guarded(async () => ok(arr(await client.getJson<Record<string, unknown>>("/api/alert/messages"), "messages"))),
  );
}
