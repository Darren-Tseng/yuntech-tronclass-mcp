# 雲科 TronClass MCP — 開發規劃（交接用）

> 本檔供**新會話**接手施工。先讀本檔與 `src/` 現有程式，**不要重寫已完成的骨架**。
> 目前只做到「檔案已寫、依賴已裝」，**尚未編譯驗證、尚未接真實 cookie 測試**。

## 1. 目標與範圍

- 標的：`https://eclass.yuntech.edu.tw/`（國立雲林科技大學 TronClass / eclass）。
- 產出：本機 stdio MCP server，讓 AI 以**唯讀**方式查課程、待辦、作業、教材並下載教材。
- **Phase 1（本次施工）**：只讀工具，全部標 `readOnlyHint: true`。
- **Phase 2（暫緩）**：作業繳交。必須等 Phase 1 實測正常、且使用者再次明確同意才開工。

## 2. 已定決策（不要重新討論）

| 項目 | 決定 |
|---|---|
| 授權方式 | **方案 A：session cookie 注入**。不存學校帳密、不處理驗證碼。 |
| 技術stack | Node 22+、TypeScript ESM、`@modelcontextprotocol/sdk` 1.32.3、`zod` 3.25、`dotenv` |
| 路徑 | `E:\MyProject\yuntech-tronclass-mcp` |
| Cookie | `session=V2-...`（整串 Cookie header），放 `cookie.txt`，由 `TRONCLASS_COOKIE_FILE` 指向 |
| Session 輪替 | 每次成功回應讀 `Set-Cookie` 與 `X-SESSION-ID`，merge 後寫回 cookie 檔 |
| 限流 | 預設 30 rpm，序列化請求 |
| 下載安全 | 簽名 URL 的主機若非 base host，**不送 cookie** |
| 寫入邊界 | 不做點名、考試作答、代寫；Phase 2 只做「繳交使用者自己完成的作業」 |

## 3. 目前檔案狀態

已完成並離線驗證：
- `package.json`、`tsconfig.json`、`.gitignore`、`.env.example`
- `src/config.ts`：env / cookie 檔載入、cookie 正規化、輪替 cookie 寫回
- `src/client.ts`：API 請求、序列化限流、session 輪替、401/403/登入頁過期判定、安全下載
- `src/format.ts`：MCP 結果格式化
- `src/tools.ts`：19 個只讀工具註冊
- `src/index.ts`：MCP stdio 入口
- `scripts/smoke.mjs`、`scripts/client.test.mjs`、`scripts/tools.test.mjs`、`scripts/live-probe.mjs`（npm scripts：`test`、`smoke`、`probe`）
- `README.md`：安裝、cookie 取得、環境變數、DSH 設定（原生 YAML＋JSON）、工具表、隱私與限制
- `dist/`：`npm run build` 建置通過
- `node_modules/`、`package-lock.json`：`npm install` 已完成（102 packages）

真實端點驗證（2026-12-19）：
- 真實 cookie 與真實端點測試：**19 個工具全數實測通過**（`npm run probe` 21 次 tool call、0 錯誤），詳見第 9 節。
- `cookie.txt` 由使用者自行建立（已 gitignore，未提交）；實測後已被 client 寫回輪替後的 `session=V2-...`。
- git 初始化與首次提交：已執行（見 `git log`；`cookie.txt`、`downloads/`、`dist/`、`node_modules/` 不進版控）。

## 4. Phase 1 施工順序（新會話照此做）

1. **編譯驗證**：`npm run check`，再 `npm run build`。修正型別錯誤，特別注意：
   - `server.registerTool(name, config, cb)` 的 `inputSchema` / `annotations` 型別
   - `zod` 版本與 SDK 的相容性
   - `Headers.getSetCookie()` 在 `@types/node` 的宣告
   - stdio 模式下**不可寫 stdout**；log 一律 `console.error`。
2. **離線冒煙**：用假 cookie 啟動 server，確認 `tools/list` 列出 19 個工具且全部唯讀。
3. **取得真實 cookie**：請使用者登入 eclass → F12 → Network → 任一 `/api/*` 請求 → Request Headers → 複製整串 `Cookie` 到 `cookie.txt`（權限 600，勿提交）。
4. **逐端點實測**（按順序，記錄每個的實際欄位與狀態碼）：
   `check_auth` → `whoami` → `list_semesters` → `list_courses` → `list_todos` → `list_homework` → `get_homework_detail` → `list_materials` → `get_upload_info` → `get_upload_url` → `download_upload`。
5. **依實測修正**：回傳欄位名（`courses` / `homework_activities` / `activities` / `bulletins` 等）、分頁參數、404 fallback、過期判定（本平台未登入時實測回 **403**，開源專案多為 **401** 或 **302 到 CAS**，三種都要處理）。
6. **補 README**：安裝、取得 cookie、DSH MCP 設定 JSON、工具表、隱私與限制。
7. **回填驗證紀錄**到本檔第 8 節，再向使用者回報。

## 5. 關鍵端點（已完成調研，可直接用）

| 用途 | 方法與路徑 | 回傳欄位 |
|---|---|---|
| 個人資料 | `GET /api/profile`（失敗改 `/api/users/me`） | `id,name,email,user_no,department,grade,roles` |
| 學期 / 學年 | `GET /api/my-semesters`、`/api/my-academic-years` | `semesters`、`academic_years` |
| 我的課程 | `GET /api/my-courses?conditions={"status":"ongoing"}` | `courses` |
| 最近課程 | `GET /api/user/recently-visited-courses` | `visited_courses` |
| 待辦 | `GET /api/todos` | `todo_list` |
| 作業清單 | `GET /api/courses/{id}/homework-activities?page=&page_size=` | `homework_activities`, `pages` |
| 作業詳情 | `GET /api/courses/{id}/homework-activities/{aid}`，404 改 `/api/activities/{aid}` | 詳情 + 繳交紀錄 |
| 教材活動 | `GET /api/courses/{id}/activities?sub_course_id=0` | `activities[].uploads[]` |
| 檔案資訊 | `GET /api/uploads/{uploadId}` | `id,name,size,allow_download` |
| 下載連結 | `GET /api/uploads/{uploadId}/url` | `url`（含時效 token） |
| 直接下载 | `GET /api/uploads/reference/{rid}/blob` | 302 到媒體主機 |
| 公告 | `GET /api/courses/{id}/bulletins?conditions=...`、`GET /api/org-bulletin/bulletins?...` | `bulletins` |
| 通知 | `GET /api/alert/messages` | `messages` |

## 6.站台特性（調研結論）

- 登入鏈：Keycloak CAS (`identity.yuntech.edu.tw`) → 雲科大自訂 SSO (`webapp.yuntech.edu.tw/YuntechSSO/Account/Login`)，表單含 `pLoginName` / `pLoginPassword` / **`pSecretString` 驗證碼**，另有 `auth_token/auth_sig/auth_nonce/auth_ts`。**所以不走帳密登入，改 cookie 注入。**
- 前端 bundle 已實測含 `/api/my-courses`、`homework-activities`、`sub_course_id`，API 路徑可相信通用版本。
- 未登入時所有 `/api/*` 為統一鑑權閘門（2026-12-19 以無 cookie／無效 `session=V2-offline-invalid` 實測 `/api/my-semesters`、`/api/todos`、`/api/profile`、`/api/courses/1/homework-activities`、`/api/uploads/1/url`、`/api/no-such-endpoint-xyz` 皆回 **401**，body `{"message":""}`；原調研曾見 403，可能因路徑／版本而異，client 兩種都處理）。401 回應仍會帶輪替後的 `Set-Cookie` 與 `X-SESSION-ID`（無效 session 會被加上 `.MA.` 後綴），client **不**把這類失效回應的 cookie 寫回。
- 必要 header 只有 `Cookie: session=V2-...` + `Accept: application/json`（+ UA）；無 CSRF token、無必要 device header。
- `X-SESSION-ID` 可能帶輪替後的同值，Client 已處理。

## 7. Phase 2（待授權，勿提前施工）

- 工具：`save_homework_draft`、`get_homework`（確認草稿）、`submit_homework`、`retract_submission`。
- 安全要求：`destructiveHint: true`；草稿 → 確認 → 繳交三段式；上傳只接受絕對路徑普通檔案、單檔上限 100MB、拒絕敏感目錄；session 過期時**不自動重送寫入**。
- 可直接參考 `rlongdragon/tronclass-mcp` 的設計（README 有完整工具表與安全說明）。

## 8. 風險與禁止

- 非官方 API、無 SLA；`tronclass-api` 已停止維護，平台改版可能失效。
- Cookie 等同密碼：勿提交、勿分享、勿貼到聊天室。
- 教材僅供個人學習，勿散布；不碰全班成績、點名座標等越權端點。
- 不代寫、不自動答題、不自動點名。

## 9. 驗證紀錄（由新會話回填）

- 編譯：通過。環境 Node v24.15.0、npm 12.2.2、TypeScript 5.9.3。`npm run check` 與 `npm run build` 皆無錯誤，產出 `dist/`。
  - 修正：`src/format.ts` 的 `ToolResult` 加上 index signature `[key: string]: unknown`，才能符合 SDK `registerTool` callback 的回傳型別。
- 冒煙：通過。`npm run smoke`（假 cookie `session=V2-offline-smoke`，spawn `dist/index.js` 跑 MCP initialize → tools/list）輸出：
  `SMOKE OK: server=yuntech-tronclass@0.1.0, tools=19, all read-only`。
  19 個工具名稱全數符合清單，全部 `readOnlyHint: true`、`destructiveHint: false`，`inputSchema.type === "object"`。
- 離線測試：通過。`npm test` → 11/11。
  - `scripts/client.test.mjs`（6 個）：cookie 前綴／BOM／換行正規化、cookie 檔載入與缺少 `session=` 拒絕、401／403／302 到 CAS 或 SSO／HTML 登入頁判定、非 HTML JSON 含「請先登入」不誤判、Set-Cookie 與 X-SESSION-ID 輪替且 in-process 後續請求使用新值、失敗回應（403 附帶清除 cookie）不覆寫 cookie 檔、並行請求序列化與 rpm 間隔、下載同源附 cookie／外部主機不附 cookie、拒 `file:` 與重導降級、重導上限 6 次、`filename*` UTF-8 與檔名不覆寫。
  - `scripts/tools.test.mjs`（5 個）：以 in-memory MCP client／server 測 `check_auth`（有效／403 失效回 `{valid:false}`）、`whoami` 404 fallback、`list_courses` 預設 ongoing／all／closed 的 conditions、`list_homework` 自動翻頁與指定單頁、`list_materials` 的 `sub_course_id`、工具失敗回 `isError: true`。
- 端點實測（2026-12-19，真實 cookie，`npm run probe`）：**通過**。21 次 MCP tool call 全部成功（`SUMMARY: ok=21, err=0, total=21`），涵蓋全部 19 個工具；下載實寫入 `downloads/live-probe/`。
  - **Cookie 形式**：使用者提供的 `cookie.txt` 只有 session cookie 的裸值 `V2-...`（92 字元、無 `session=`、無 `=`）。已讓 `normalizeCookieHeader` 自動補成 `session=V2-...`；經多輪 API 呼叫與輪替後，client 把 cookie 檔寫回為 `session=V2-...`（101 bytes、無 `.MA.`），重新啟動 process 執行 probe 仍成功，確認輪替可跨 process 持續有效。
  - `check_auth`：`{valid:true, semesterCount:5}`（`/api/my-semesters` 200）。
  - `whoami`：`/api/profile` 直接 200（不再走 fallback；`/api/users/me` fallback 僅由 mock 測試覆蓋）。
  - `list_semesters`：5 筆（`semesters[]` 含 `academic_year_id,id,is_active,name,real_name,sort`）；`list_academic_years`：3 筆。
  - `list_courses`：`ongoing` 49 筆、`all` 54 筆（`status:all` 送 `conditions={}` 有效）；未指定 status 的預設 ongoing 已由 mock 與實測確認。`closed`／`notStarted` 未逐一實測（共用同一 conditions 參數）。
  - `list_recent_courses`：6 筆（`visited_courses[]`）；`list_todos`：2 筆（`todo_list[]`，`type=homework`、含 `course_id`）。
  - 選定有內容的課程 `courseId=131807`（由 todo 的 `course_id` 取得）：
    - `get_course` 200（含 `course_outline`、`modules[13]`、`instructors` 等）。
    - `list_course_modules`：13 筆（`modules[]` 欄位 `id,imported_from,is_hidden,lesson_time_id,name,sort,sticky_time,syllabuses`）。
    - `list_homework`：7 筆；回應含 `homework_activities,page,page_size,pages,total`（首頁 `pages=1`）。另以 `pageSize=3` 實測自動翻頁：3 次頁面請求合併回 7 筆（耗時 6156ms），分頁邏輯正確。
    - `list_materials`：16 個 `activities`，巢狀 `uploads` 共 12 個（從中取 `uploadId=8448185`）；`sub_course_id=0` 有效。
    - `list_course_bulletins`：1 筆（`conditions` 含 `start_date/end_date/keyword` 有效）。
    - `get_homework_detail`（`courseId=131807, activityId=881501`）：`/api/courses/131807/homework-activities/881501` 實測回 **404**（`{"message":"未找到資源"}`）→ fallback `/api/activities/881501` 回 **200**，工具成功回傳詳情（耗時 3921ms，含兩次請求）。**404 fallback 是必要路徑**。
  - `get_upload_info(8448185)`：200（`allow_download,name,size,key,source,owner_id,...`）。
  - `get_upload_url(8448185)`：200 `{url:string}`；實測 `url` 指向外部媒體主機 `https://tcmedia.yuntech.edu.tw/download/file/...?...`（含 timestamp/token），與 base host 不同源。
  - `download_upload`：成功下載 5,588,160 bytes、`application/pdf` 至 `downloads/live-probe/`；檔案開頭為 `%PDF-`、UTF-8 檔名解析正確；同名再下載自動加 ` (2)` 不覆寫。
  - `download_material`：以 `get_upload_url` 的外部簽名 URL 下載成功（5,588,160 bytes PDF）；跨源請求不附 cookie（origin 不同源，單元測試亦驗證）。
  - `list_school_bulletins(page=1,pageSize=5)`：5 筆（`conditions={}` 有效）；`list_notifications`：200 空陣列 `[]`（測試帳號當下無通知，非錯誤）。
  - 端點實測未發現需改路徑或欄位名的偏差；唯一新增修正為裸 `V2-...` cookie 值正規化。
  - 已先以**無 cookie／假 cookie**探測真實站台（唯讀 GET）：所有測過的 `/api/*`（含不存在路徑）目前回 **401**、`content-type: application/json`、body `{"message":""}`，並附帶 `set-cookie: session=V2-...; Secure; Path=/; SameSite=lax` 與 `x-session-id`。實作已對應：401／403／302 到 CAS 或 SSO／HTML 登入頁皆判為 session 失效；失效回應不寫回 cookie；`check_auth` 回 `{valid:false, reason}`。
  - 另以 `TRONCLASS_SESSION_COOKIE=session=V2-offline-invalid npm run probe` 走完整 MCP stdio → 真實 401 路徑：`check_auth` 回 `{valid:false, reason:"...状态 401"}` 並中止（exit 2），未修改任何 cookie 或平台資料。
- 已知偏差與修正：
  - `ToolResult` 型別缺 index signature → 已加。
  - `src/client.ts` cookie 輪替只寫檔、未更新 client 記憶體中的 `cookieHeader`，同 process 後續請求仍送舊值 → 已同步更新。
  - 未登入判定原本只認 401／302／登入頁；補上 **403**（其他 TronClass 版本／情境）與 `X-SESSION-ID` 合併；**認證通過的回應（含 404/500）**才寫回 cookie（若平台在 404 也輪替 session 可保留），401/403／登入頁的匿名或清除 Set-Cookie 不寫回；登入頁 body 判定僅限 HTML，避免 API JSON 內文誤判；下載最終回應為同源 401/403 也判 session 失效。
  - 限流原本只排請求起始時間，改為整個請求（含讀 body）序列化，避免並行工具呼叫造成 cookie 輪替競態。
  - 下載改用 origin（scheme/host/port）比對才附 cookie、拒絕非 http(s) 與重導降級、修正重導上限判定、處理 `filename*` UTF-8 與含 `%` 檔名、重導時 cancel body。
  - `check_auth` 失效時改回 `{valid:false, reason}`（不再讓檢查工具本身回 isError）。
  - `list_courses` 未指定 status 時原本送 `conditions={}`，與描述「預設 ongoing」不符；已改為預設 `{status:"ongoing"}`，只有 `all` 才送 `{}`。
  - DSH 原生 MCP 設定是 `cordis.patch.yml` YAML（`@deepseek-ai/dsh-mcp-client`）而非 JSON；README 同時提供原生 YAML 與 `mcpServers` JSON（DSH 連接器匯入／通用 MCP 客戶端）。
  - 真實 cookie 檔案只含裸 `V2-...` 值（無 `session=`）→ `normalizeCookieHeader` 自動補上 `session=`，並新增 mock 測試。
  - `scripts/live-probe.mjs` 依真實回傳（todos 的 `course_id`）選課、自動找作業／上傳檔案，日誌只輸出欄位結構與簽名 URL 去參數後的形式（不輸出 cookie 與個資值）。
