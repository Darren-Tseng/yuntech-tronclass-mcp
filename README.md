# 雲科 TronClass MCP（yuntech-tronclass-mcp）

以**唯讀**方式存取國立雲林科技大學 TronClass／eclass（<https://eclass.yuntech.edu.tw/>）的本機 stdio MCP server。
透過注入瀏覽器登入後的 `session` cookie 取得資料，不儲存學校帳密、不處理驗證碼、不對平台做任何寫入。

> **Phase 1（本版本）**：19 個唯讀工具，全部標記 `readOnlyHint: true`、`destructiveHint: false`。
> **Phase 2（未實作、需另行授權）**：作業草稿／繳交等寫入工具，不在本版本範圍。

> ⚠️ Cookie 等同密碼：請勿提交、分享、同步或貼到聊天室。詳細風險見下方[隱私與限制](#隱私與限制)。

## 目錄

- [需求與安裝](#需求與安裝)
- [取得 cookie](#取得-cookie)
- [設定項目](#設定項目)
- [DSH MCP 設定](#dsh-mcp-設定)
- [工具表](#工具表)
- [下載行為與安全機制](#下載行為與安全機制)
- [離線驗證](#離線驗證)
- [隱私與限制](#隱私與限制)
- [專案結構](#專案結構)

## 需求與安裝

- Node.js **22 或更新**（`fetch`、`Headers.getSetCookie()`、`AbortSignal.timeout()`）
- Windows／macOS／Linux 皆可；以下範例以 Windows 路徑為主。

```powershell
cd E:\MyProject\yuntech-tronclass-mcp
npm install
npm run build
```

建置產物在 `dist/`；MCP client 執行的是 `dist/index.js`，修改 `src/` 後請重新 `npm run build`。
也可以 `copy .env.example .env` 後修改設定，server 啟動時會以 `dotenv` 讀取專案根目錄的 `.env`。

## 取得 cookie

1. 用瀏覽器登入 <https://eclass.yuntech.edu.tw/>。
2. 按 F12 開啟 DevTools → **Network**。
3. 在頁面點任何一個會呼叫 `/api/*` 的操作（例如重新整理課程頁）。
4. 選一個 `/api/...` 請求 → **Request Headers** → 複製整段 `Cookie` 的值（或直接複製包含 `Cookie: ` 前綴的整行，程式會自動去掉前綴；只貼 session cookie 的 `V2-...` 值也可以，程式會自動補上 `session=`）。
5. 貼到專案根目錄的 `cookie.txt`，存成 UTF-8 純文字即可。內容應包含 `session=V2-...`，例如：

   ```text
   session=V2-xxxxxxxxxxxxxxxx; other_cookie=value
   ```

   - `cookie.txt` 已列在 `.gitignore`，**不要**提交或備份到公開位置。
   - 在 POSIX 系統可用 `chmod 600 cookie.txt` 限制權限；Windows 請確保只有自己的帳號可讀取。
   - 每次成功回應的 `Set-Cookie`／`X-SESSION-ID` 會合併後自動寫回 cookie 檔（欄位輪替）；若 response 是 401／403／登入頁，**不會**把清除用的 cookie 寫回。
   - session 失效時（實測本平台未帶 cookie 或無效 session 的 `/api/*` 回 **401**；其他版本／情境也可能回 **403** 或 **302 導向 CAS／SSO 登入頁**，三種都會判定為失效），重新登入後再複製一次 cookie 覆蓋即可。失效回應附帶的匿名／清除用 `Set-Cookie` 不會寫回 cookie 檔。

## 設定項目

可透過環境變數或 `.env` 設定：

| 變數 | 預設值 | 說明 |
|---|---|---|
| `TRONCLASS_COOKIE_FILE` | 未設定 | cookie 檔路徑；建議設為 `./cookie.txt` 的絕對路徑 |
| `TRONCLASS_SESSION_COOKIE` | 未設定 | 直接提供 cookie 字串（不建議；優先使用檔案） |
| `TRONCLASS_BASE_URL` | `https://eclass.yuntech.edu.tw` | 平台 base URL（測試用可指向 mock server） |
| `TRONCLASS_DOWNLOAD_DIR` | `./downloads` | 教材下載儲存目錄 |
| `TRONCLASS_RPM` | `30` | 每分鐘最多請求數；所有請求序列化並維持最小間隔 `60000/rpm` 毫秒 |
| `TRONCLASS_TIMEOUT_MS` | `30000` | 單次 HTTP 請求逾時（毫秒） |
| `TRONCLASS_USER_AGENT` | 內建 Chrome UA | 可選：覆寫 User-Agent |

載入優先序：若設定 `TRONCLASS_COOKIE_FILE` 且檔案存在且非空，使用檔案內容；否則使用 `TRONCLASS_SESSION_COOKIE`；兩者皆無或找不到 `session=` 會啟動失敗並在 stderr 印出原因。

## DSH MCP 設定

先在專案目錄執行 `npm run build`，再把下列設定加入 DSH（DeepSeek Harness）。工具會以 `mcp__yuntech__<tool>` 形式出現（例如 `mcp__yuntech__check_auth`）。

### DSH 原生插件設定（YAML overlay）

DSH 原生 MCP server 設定是 Cordis patch YAML，不是 JSON。把以下 `insert` 合併進目前 profile 的 `cordis.patch.yml`（例如 `%USERPROFILE%\.dsh\profiles\desktop\cordis.patch.yml`；**不要覆蓋**既有內容），或存成獨立檔案以 `dsh web --patch <檔案>` 載入：

```yaml
- insert:
    - id: yuntech-tronclass
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: yuntech
        transport: stdio
        command: node
        args:
          - E:/MyProject/yuntech-tronclass-mcp/dist/index.js
        cwd: E:/MyProject/yuntech-tronclass-mcp
        env:
          TRONCLASS_COOKIE_FILE: E:/MyProject/yuntech-tronclass-mcp/cookie.txt
          TRONCLASS_DOWNLOAD_DIR: E:/MyProject/yuntech-tronclass-mcp/downloads
        failOnStartupError: false
```

- `command: node` 需要 PATH 找得到 Node 22+；找不到時改成 `node.exe` 的絕對路徑。
- `env` 只需要 `TRONCLASS_COOKIE_FILE`（以及想覆寫的選項）；不要把 cookie 字串本身寫進設定檔。
- `cwd` 設為專案根目錄，讓 `.env` 與相對路徑（若使用）行為一致。
- 若初始連線失敗，`failOnStartupError: false` 可避免整個 DSH 啟動失敗；錯誤會出現在 DSH log。

### JSON 設定（DSH 連接器匯入／通用 MCP 客戶端）

若使用 DSH 的連接器匯入功能，或 Claude Desktop／Cursor 等接受 `mcpServers` 的客戶端，可使用：

```json
{
  "mcpServers": {
    "yuntech": {
      "command": "node",
      "args": ["E:/MyProject/yuntech-tronclass-mcp/dist/index.js"],
      "cwd": "E:/MyProject/yuntech-tronclass-mcp",
      "env": {
        "TRONCLASS_COOKIE_FILE": "E:/MyProject/yuntech-tronclass-mcp/cookie.txt",
        "TRONCLASS_DOWNLOAD_DIR": "E:/MyProject/yuntech-tronclass-mcp/downloads"
      }
    }
  }
}
```

- 請確認 `dist/index.js` 已建置存在。
- JSON 字串中的反斜線需轉義（上例使用 `/` 避免轉義問題）；路徑請改成你機器上的實際位置。
- stdio 模式下 server **只會把 log 寫到 stderr**，stdout 保留給 MCP 協定。

## 工具表

全部為唯讀工具，annotations：`readOnlyHint: true`、`destructiveHint: false`、`idempotentHint: true`、`openWorldHint: true`。

| # | 工具 | 用途 | 主要參數 | 對應端點 |
|---:|---|---|---|---|
| 1 | `check_auth` | 驗證 session；有效回 `{valid:true, semesterCount}`，失效回 `{valid:false, reason}` | — | `GET /api/my-semesters` |
| 2 | `whoami` | 目前登入者資料（姓名、學號、系所、角色） | — | `GET /api/profile`，404 改 `/api/users/me` |
| 3 | `list_semesters` | 我的學期清單 | — | `GET /api/my-semesters` |
| 4 | `list_academic_years` | 我的學年清單 | — | `GET /api/my-academic-years` |
| 5 | `list_courses` | 我的課程 | `status`: `ongoing`（預設）／`notStarted`／`closed`／`all` | `GET /api/my-courses?conditions={...}` |
| 6 | `list_recent_courses` | 最近瀏覽的課程 | — | `GET /api/user/recently-visited-courses` |
| 7 | `get_course` | 單一課程資訊 | `courseId` | `GET /api/courses/{courseId}` |
| 8 | `list_course_modules` | 課程章節／模組 | `courseId` | `GET /api/courses/{courseId}/modules` |
| 9 | `list_todos` | 待辦（作業、測驗等） | — | `GET /api/todos` |
| 10 | `list_homework` | 課程作業清單；省略 `page` 時自動翻頁（上限 100 頁） | `courseId`, `page?`, `pageSize?`（預設 100，上限 200） | `GET /api/courses/{courseId}/homework-activities` |
| 11 | `get_homework_detail` | 作業詳情與繳交紀錄 | `courseId`, `activityId` | `GET /api/courses/{courseId}/homework-activities/{activityId}`，404 改 `/api/activities/{activityId}` |
| 12 | `list_materials` | 課程活動與教材附件（`activities[].uploads[]`） | `courseId`, `subCourseId?`（預設 0） | `GET /api/courses/{courseId}/activities?sub_course_id=0` |
| 13 | `get_upload_info` | 上傳檔案 metadata（名稱、大小、是否允許下載） | `uploadId` | `GET /api/uploads/{uploadId}` |
| 14 | `get_upload_url` | 取得有時效的簽名下載 URL | `uploadId` | `GET /api/uploads/{uploadId}/url` |
| 15 | `download_upload` | 依 upload id 取得簽名 URL 並下載到本機 | `uploadId`, `destDir?` | 先 `GET /api/uploads/{uploadId}/url`，再下載 `url` |
| 16 | `download_material` | 依指定 URL 下載教材到本機 | `fileUrl`, `destDir?` | 直接下載 `fileUrl`（相對路徑以 base URL 解析） |
| 17 | `list_course_bulletins` | 課程公告 | `courseId`, `keyword?` | `GET /api/courses/{courseId}/bulletins?conditions=...` |
| 18 | `list_school_bulletins` | 全校／機構公告 | `page?`（預設 1）, `pageSize?`（預設 20，上限 100） | `GET /api/org-bulletin/bulletins?page=&page_size=&conditions={}` |
| 19 | `list_notifications` | 平台通知／提醒 | — | `GET /api/alert/messages` |

- 工具失敗時回傳 `isError: true` 與可讀錯誤訊息；session 失效的訊息會提示重新登入並更新 cookie 檔。
- `destDir` 可指定任意本機目錄（請只填你可信任的位置）；未指定時使用 `TRONCLASS_DOWNLOAD_DIR`。

## 下載行為與安全機制

- 只接受 `http:`／`https:` URL；其餘協定（例如 `file:`）直接拒絕。
- **Cookie 只送給與 `TRONCLASS_BASE_URL` 同源的位址**（scheme＋host＋port 都要相同）。簽名 URL 若為外部媒體主機或其他協定，不附帶 `Cookie`，也不接受同源降級到 http。
- 手動跟隨重導，最多 6 次；重導目標為登入頁（YuntechSSO／CAS／SSO）時視為 session 失效。
- 檔名取自 `Content-Disposition`（支援 `filename*` UTF-8）或 URL 末段，去除路徑分隔與控制字元；遇到同名檔自動命名為 `name (2).ext`，**不覆寫**既有檔案。
- 下載內容只寫入本機，不會回傳到平台，也不呼叫任何寫入 API。

## 離線驗證

不需要真實 cookie 或外網：

```powershell
npm run check     # TypeScript 型別檢查
npm run build     # 編譯到 dist/
npm test          # 11 個離線測試：client（輪替、401/403/登入頁、限流、下載安全）＋ in-memory MCP 工具整合
npm run smoke     # 以假 cookie 啟動 stdio server，確認 tools/list 有 19 個工具且全部唯讀
```

- `scripts/client.test.mjs` 以本機 `127.0.0.1` mock server 測試 `src/client.ts` 的行為。
- `scripts/tools.test.mjs` 以 `InMemoryTransport` 連接 `registerTools` 與 MCP client，測試工具參數、回應與錯誤處理。
- `scripts/smoke.mjs` 直接 spawn `dist/index.js`，跑 MCP initialize → tools/list，並檢查所有工具名稱、`inputSchema` 與 `readOnlyHint`／`destructiveHint`。
- 2026-12-19 已以真實 cookie 完成全部 19 個工具的真實端點實測（21 次 tool call、0 錯誤，含翻頁與 PDF 下載）；詳細欄位與結果記錄在 [`PLAN.md`](PLAN.md) 第 9 節。

準備好有效 `cookie.txt` 後可執行真實端點唯讀探測：

```powershell
npm run probe     # 依序呼叫 19 個工具，輸出狀態、耗時與回傳欄位結構；下載寫入 downloads/live-probe/
```

- `scripts/live-probe.mjs` 只透過 MCP stdio 呼叫工具，不直接連網；輸出不含 cookie 與個資欄位值（只印結構），`check_auth` 無效時立即中止。
- 探測會依實際回傳自動挑選 `courseId`／`activityId`／`uploadId` 繼續測試後續工具；找不到時標記 `[SKIP]`。

## 隱私與限制

- **非官方 API**：TronClass 平台沒有公開 API 合約，改版可能導致端點或欄位失效；沒有 SLA。
- **Cookie 即憑證**：`cookie.txt` 內容足以冒用你的登入狀態。請保持在個人電腦、勿提交版控、勿分享、勿貼進對話或雲端同步；懷疑外洩時請登出 eclass 使 session 失效並重新登入。
- **僅供個人學習**：教材與公告版權屬課程教師／學校；下載檔案僅供自己學習，勿散布或公開分享。
- **不碰越權資料**：只呼叫課程、作業、教材、公告、通知等個人可見端點；不存取全班成績、點名座標或他人資料。
- **Phase 1 不寫入**：不繳交作業、不點名、不考試作答、不寄信、不修改任何平台狀態。Phase 2 寫入工具尚未實作，需使用者另行明確授權。
- **模型可見性**：工具回傳的課程、公告、教材名稱等內容會進入 MCP client／模型上下文；分享 session 或 log 前請留意。
- **限流與禮貌**：預設 30 rpm、序列化請求；請勿自行大幅調高 `TRONCLASS_RPM`，以免造成平台負擔或被封鎖。
- 本專案與國立雲林科技大學及 TronClass 原廠無關。

## 專案結構

```text
yuntech-tronclass-mcp/
├─ src/
│  ├─ index.ts      # MCP stdio 入口（log 一律 console.error）
│  ├─ config.ts     # env／cookie 檔載入、cookie 正規化與寫回
│  ├─ client.ts     # fetch、序列化限流、session 輪替、過期判定、安全下載
│  ├─ tools.ts      # 19 個唯讀工具註冊
│  └─ format.ts     # MCP 文字結果格式化
├─ scripts/
│  ├─ smoke.mjs         # stdio MCP 離線冒煙
│  ├─ live-probe.mjs    # 真實端點唯讀探測（需有效 cookie.txt）
│  ├─ client.test.mjs   # client／config mock 行為測試
│  └─ tools.test.mjs    # in-memory MCP 工具整合測試
├─ dist/            # tsc 建置輸出（已 gitignore）
├─ cookie.txt       # 你的 session cookie（已 gitignore，勿提交）
├─ downloads/       # 下載教材（已 gitignore）
├─ .env.example
├─ PLAN.md          # 調研結論、Phase 2 邊界與驗證紀錄
└─ README.md
```
