# 雲科 TronClass MCP（yuntech-tronclass-mcp）

以**唯讀**方式存取國立雲林科技大學 TronClass／eclass（<https://eclass.yuntech.edu.tw/>）的本機 stdio MCP server。
透過瀏覽器登入後的 `session` cookie 取得資料；**不儲存學校帳密、不處理驗證碼、不對平台做任何寫入**。

> **Phase 1（目前版本 0.1.0）**：19 個唯讀工具，全部標記 `readOnlyHint: true`、`destructiveHint: false`。
> **Phase 2（未實作）**：作業草稿／繳交等寫入工具，不在本版本範圍。

> ⚠️ Cookie 等同密碼：請勿提交、分享、同步或貼到聊天室。詳細風險見下方[隱私與限制](#隱私與限制)。
> 本專案與國立雲林科技大學及 TronClass 原廠無關，非官方 API、無 SLA；依 [MIT License](LICENSE) 提供。

## 目錄

- [需求與安裝](#需求與安裝)
- [取得 cookie](#取得-cookie)
- [驗證與快速開始](#驗證與快速開始)
- [設定項目](#設定項目)
- [MCP 設定](#mcp-設定)
- [工具表](#工具表)
- [下載行為與安全機制](#下載行為與安全機制)
- [離線驗證](#離線驗證)
- [隱私與限制](#隱私與限制)
- [專案結構](#專案結構)
- [授權](#授權)

## 需求與安裝

- Node.js **22 或更新**（`fetch`、`Headers.getSetCookie()`、`AbortSignal.timeout()`、內建 `WebSocket`）
- `npm run login` 需要系統已安裝 **Google Chrome／Microsoft Edge／Brave**（直接使用系統瀏覽器，不會下載額外瀏覽器）；Windows／macOS／Linux 皆可
- 以下用 `<專案路徑>` 代表你 clone 下來的資料夾，例如 `C:/Users/you/yuntech-tronclass-mcp`

```powershell
git clone https://github.com/Darren-Tseng/yuntech-tronclass-mcp.git <專案路徑>
cd <專案路徑>
npm ci
npm run build
Copy-Item .env.example .env    # macOS/Linux: cp .env.example .env
```

`.env` 預設把 cookie 檔指向 `./cookie.txt`；修改 `src/` 後請重新 `npm run build`。`dist/` 不進版控，全新 clone 需先建置（`npm test`、`npm run smoke`、`npm run login` 會自動先 build）。

## 取得 cookie

### 推薦：`npm run login`（一鍵登入）

```powershell
npm run login
```

1. 腳本會開啟**系統 Chrome／Edge** 到 <https://eclass.yuntech.edu.tw/login>。
2. 在瀏覽器完成登入：帳號密碼、雲科單一入口 SSO、或 TronClass App 掃碼皆可。腳本不會讀取、儲存或傳送你的帳密。
3. 偵測到有效 session 後，自動把 eclass 的 cookie 寫入 cookie 檔（POSIX 權限 600），並以 `/api/my-semesters`、`/api/profile` 驗證；成功時顯示姓名／學號與學期數，然後關閉由腳本開啟的瀏覽器。
4. 預設等待 300 秒，可用 `--timeout 秒數` 調整；`npm run login -- --help` 可看所有選項。

- 登入狀態使用 `~/.yuntech-tronclass-mcp/browser-profile`（Chrome 設定檔）。**該目錄包含登入狀態，請勿分享**；刪除該目錄可清除。可用 `--profile <目錄>` 或 `YUNTECH_BROWSER_PROFILE_DIR` 更改。
- 找不到瀏覽器時可用 `--browser <執行檔路徑>` 或 `YUNTECH_BROWSER_PATH` 指定；Linux 可用 `google-chrome`／`chromium`／`microsoft-edge`。
- 腳本只會取用 `eclass.yuntech.edu.tw` 的 cookie（不會把 `identity.yuntech.edu.tw` 的 SSO cookie 寫進 cookie 檔）。
- 沒有桌面環境（SSH／容器）或無法使用瀏覽器自動化時，請改用手動方式，或設定 `TRONCLASS_SESSION_COOKIE`。

### 手動：從瀏覽器複製 cookie

1. 用瀏覽器登入 <https://eclass.yuntech.edu.tw/>。
2. 按 F12 → **Console**（需在 eclass 分頁）執行 `copy(document.cookie)`，可直接把整串 cookie 複製到剪貼簿；或到 **Network** → 任一 `/api/*` 請求 → **Request Headers** → 複製整段 `Cookie` 的值（包含 `Cookie: ` 前綴，或只複製 `session=V2-...` 裸值都可以，程式會自動正規化）。
   - 若 `document.cookie` 中沒有 `session=`（平台可能改成 HttpOnly），請改用 Network 方式。
3. 貼到專案根目錄的 `cookie.txt`（UTF-8 純文字），內容例如：

   ```text
   session=V2-xxxxxxxxxxxxxxxx; other_cookie=value
   ```

   - `cookie.txt` 已列在 `.gitignore`，**不要**提交或備份到公開位置。POSIX 可 `chmod 600 cookie.txt`；Windows 請確保只有自己的帳號可讀取。
   - 每次成功回應的 `Set-Cookie`／`X-SESSION-ID` 會合併後自動寫回 cookie 檔（session 輪替）；若 response 是 401／403／登入頁，**不會**把清除用的 cookie 寫回。
   - session 失效時（未帶 cookie 或無效 session 的 `/api/*` 實測回 401；其他版本／情境也可能回 403 或 302 導向 CAS／SSO 登入頁，三種都會判定為失效），重新登入並執行 `npm run login` 或再次手動覆蓋 `cookie.txt` 即可。
   - 在 POSIX 系統，每次寫回既有 cookie 檔時會嘗試把權限收緊為 `0600`。

### 為什麼不直接存帳密自動登入？

- 學校入口是 Keycloak CAS／自訂 SSO 登入頁（含驗證碼流程）與 TronClass App QR 掃碼；CAS REST 端點未啟用（`POST /auth/realms/yuntech/protocol/cas/login` 實測回 405）。
- 儲存學校密碼或處理驗證碼會把風險與維護成本大幅提高；現行作法是讓使用者在自己信任的瀏覽器完成登入，程式只取得有時效的 session cookie，且每次成功請求都會輪替。
- 因此「最方便又安全」的方式是 `npm run login`；session 過期時重跑一次即可。

## 驗證與快速開始

```powershell
npm run login    # 取得／更新 cookie 並驗證登入（需系統瀏覽器）
npm test         # 離線測試（會先自動 build）
npm run smoke    # 離線冒煙：19 個工具、全部唯讀
npm run probe    # 真實端點唯讀探測（需要有效 cookie；下載寫入 downloads/live-probe/）
```

- 只想確認 session 是否有效：在 MCP client 呼叫 `check_auth`（有效回 `{valid:true, semesterCount}`，失效回 `{valid:false, reason}`）；或執行 `npm run probe`，第一個工具就是 `check_auth`。
- 登入成功後，MCP client 可依序呼叫 `whoami` → `list_semesters` → `list_courses` → `list_todos`，取得帳號底下的課程、待辦與教材。
- `npm run probe` 只透過 MCP stdio 呼叫工具，輸出狀態、耗時與欄位結構（不含 cookie 與個資值）；`check_auth` 無效時立即中止。
- cookie 檔位置：伺服器讀取 `TRONCLASS_COOKIE_FILE`（`.env` 預設 `./cookie.txt`）；`npm run login` 未設定該變數時寫入專案根目錄的 `cookie.txt`。

## 設定項目

可透過環境變數或 `.env` 設定（既有環境變數優先於 `.env`）：

| 變數 | 預設值 | 說明 |
|---|---|---|
| `TRONCLASS_COOKIE_FILE` | 未設定（`.env.example` 設 `./cookie.txt`） | cookie 檔路徑；建議設為 `./cookie.txt` 的絕對路徑 |
| `TRONCLASS_SESSION_COOKIE` | 未設定 | 直接提供 cookie 字串（不建議；優先使用檔案） |
| `TRONCLASS_BASE_URL` | `https://eclass.yuntech.edu.tw` | 平台 base URL（測試用可指向 mock server） |
| `TRONCLASS_DOWNLOAD_DIR` | `./downloads` | 下載根目錄；`destDir` 只能位於此目錄內（含符號連結檢查） |
| `TRONCLASS_DOWNLOAD_HOSTS` | 未設定 | 額外允許的下載主機，逗號或空白分隔（例如 `cdn.yuntech.edu.tw,*.yuntech.edu.tw`）；預設已含 `TRONCLASS_BASE_URL` 主機與 `tcmedia.yuntech.edu.tw`，支援 `*.domain`（只匹配子網域，不含 apex 本身） |
| `TRONCLASS_RPM` | `30` | 每分鐘最多請求數；所有請求序列化並維持最小間隔 `60000/rpm` 毫秒 |
| `TRONCLASS_TIMEOUT_MS` | `30000` | 單次 HTTP 請求逾時（毫秒） |
| `TRONCLASS_USER_AGENT` | 內建 Chrome UA | 可選：覆寫 User-Agent |

`npm run login` 專用（也可用命令列選項）：

| 變數／選項 | 預設值 | 說明 |
|---|---|---|
| `YUNTECH_BROWSER_PATH`／`--browser` | 自動尋找 | 指定 Chrome／Edge／Brave 執行檔 |
| `YUNTECH_BROWSER_PROFILE_DIR`／`--profile` | `~/.yuntech-tronclass-mcp/browser-profile` | 登入助手使用的瀏覽器設定檔目錄（含登入狀態，勿分享） |
| `YUNTECH_LOGIN_TIMEOUT_MS`／`--timeout` | `300000`（300 秒） | 等待登入完成的逾時 |
| `YUNTECH_BROWSER_HEADLESS`／`--headless` | 未設定 | 無視窗模式，**僅供測試**；需要手動輸入或掃碼時請勿使用 |

載入優先序：若設定 `TRONCLASS_COOKIE_FILE` 且檔案存在且非空，使用檔案內容；否則使用 `TRONCLASS_SESSION_COOKIE`；兩者皆無或找不到 `session=` 會啟動失敗並在 stderr 印出原因。

## MCP 設定

先執行 `npm run login`（或手動放好 `cookie.txt`）並確認 `dist/index.js` 已建置存在。工具會以 `mcp__yuntech__<tool>` 形式出現（例如 `mcp__yuntech__check_auth`）。

### DSH 原生插件設定（YAML overlay）

DSH 原生 MCP server 設定是 Cordis patch YAML，不是 JSON。把以下 `insert` 合併進目前 profile 的 `cordis.patch.yml`（例如 `%USERPROFILE%\.dsh\profiles\desktop\cordis.patch.yml`；**不要覆蓋**既有內容），或存成獨立檔案以 `dsh web --patch <檔案>` 載入。把 `<專案路徑>` 換成實際絕對路徑（Windows 建議用 `/`，例如 `C:/Users/you/yuntech-tronclass-mcp`）：

```yaml
- insert:
    - id: yuntech-tronclass
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: yuntech
        transport: stdio
        command: node
        args:
          - <專案路徑>/dist/index.js
        cwd: <專案路徑>
        env:
          TRONCLASS_COOKIE_FILE: <專案路徑>/cookie.txt
          TRONCLASS_DOWNLOAD_DIR: <專案路徑>/downloads
        failOnStartupError: false
```

- `command: node` 需要 PATH 找得到 Node 22+；找不到時改成 `node.exe` 的絕對路徑。
- `env` 只需要 `TRONCLASS_COOKIE_FILE`（以及想覆寫的選項）；不要把 cookie 字串本身寫進設定檔。
- `cwd` 設為專案根目錄，讓 `.env`（由 `dotenv` 從工作目錄讀取）與相對路徑行為一致；若 `.env` 已設定，`env` 可省略對應項目。
- 若初始連線失敗，`failOnStartupError: false` 可避免整個 DSH 啟動失敗；錯誤會出現在 DSH log。

### JSON 設定（DSH 連接器匯入／通用 MCP 客戶端）

若使用 DSH 的連接器匯入功能，或 Claude Desktop／Cursor 等接受 `mcpServers` 的客戶端，可使用：

```json
{
  "mcpServers": {
    "yuntech": {
      "command": "node",
      "args": ["<專案路徑>/dist/index.js"],
      "cwd": "<專案路徑>",
      "env": {
        "TRONCLASS_COOKIE_FILE": "<專案路徑>/cookie.txt",
        "TRONCLASS_DOWNLOAD_DIR": "<專案路徑>/downloads"
      }
    }
  }
}
```

- 請確認 `dist/index.js` 已建置存在。
- JSON 字串中的反斜線需轉義（上例使用 `/` 避免轉義問題）；`<專案路徑>` 請改成你機器上的實際位置。
- 若客戶端不支援 `cwd`，`env` 內的絕對路徑仍可運作（只是不會載入專案根目錄的 `.env`）。
- stdio 模式下 server **只會把 log 寫到 stderr**（`dotenv` 也已關閉 stdout 日誌），stdout 保留給 MCP 協定。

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
| 15 | `download_upload` | 依 upload id 取得簽名 URL 並下載到本機下載根目錄內 | `uploadId`, `destDir?` | 先 `GET /api/uploads/{uploadId}/url`，再下載 `url` |
| 16 | `download_material` | 依指定 URL 下載教材到本機下載根目錄內（主機需在允許清單） | `fileUrl`, `destDir?` | 直接下載 `fileUrl`（相對路徑以 base URL 解析；逐跳檢查重導主機） |
| 17 | `list_course_bulletins` | 課程公告 | `courseId`, `keyword?` | `GET /api/courses/{courseId}/bulletins?conditions=...` |
| 18 | `list_school_bulletins` | 全校／機構公告 | `page?`（預設 1）, `pageSize?`（預設 20，上限 100） | `GET /api/org-bulletin/bulletins?page=&page_size=&conditions={}` |
| 19 | `list_notifications` | 平台通知／提醒 | — | `GET /api/alert/messages` |

- 工具失敗時回傳 `isError: true` 與可讀錯誤訊息；session 失效的訊息會提示重新登入並執行 `npm run login`（或手動更新 cookie 檔）。
- `destDir` 可省略（使用 `TRONCLASS_DOWNLOAD_DIR`），或指定**下載根目錄內**的相對子目錄／絕對路徑（相對路徑以根目錄為基準）；`..` 逃逸、根目錄外的絕對路徑、指向外部的符號連結／目錄聯接都會在發出 HTTP 請求前被拒絕。
- 下載主機需在允許清單：`TRONCLASS_BASE_URL` 主機＋`tcmedia.yuntech.edu.tw`，可用 `TRONCLASS_DOWNLOAD_HOSTS` 擴充（逗號／空白分隔，支援 `*.domain`，只匹配子網域、不匹配 apex）。初始 URL 與每個重導目標都逐跳檢查；其他主機（含 `localhost`、內網、雲端 metadata 位址）一律拒絕且不發送請求。
- 若平台改用其他媒體主機，下載會回傳「下載主機不在允許清單內」；把該 hostname 加入 `TRONCLASS_DOWNLOAD_HOSTS` 後重試（勿加入可被攻擊者控制的網域）。

## 下載行為與安全機制

- 只接受 `http:`／`https:` URL，且初始 URL 與每個重導目標的 hostname 都須在允許清單（`TRONCLASS_BASE_URL` 主機、`tcmedia.yuntech.edu.tw`、`TRONCLASS_DOWNLOAD_HOSTS` 的擴充）；其餘協定或主機直接拒絕，被拒絕的主機不會收到請求。
- **Cookie 只送給與 `TRONCLASS_BASE_URL` 同源的位址**（scheme＋host＋port 都要相同）。簽名 URL 若為外部媒體主機或其他協定，不附帶 `Cookie`，也不接受同源降級到 http。
- 手動跟隨重導，最多 6 次；每一跳都檢查協定與主機允許清單，重導目標為登入頁（YuntechSSO／CAS／SSO）時視為 session 失效。
- **下載目錄限制**：`destDir` 必須位於 `TRONCLASS_DOWNLOAD_DIR` 之下；以 `path.relative` 做路徑界線檢查（避免 `downloads-evil` 這類前綴繞過），並解析既有前綴的 `realpath` 以拒絕符號連結／目錄聯接逃逸；驗證在發出請求前完成，目錄在成功取得回應後才建立。
- 檔名取自 `Content-Disposition`（支援 `filename*` UTF-8）或 URL 末段，去除路徑分隔與控制字元；遇到同名檔自動命名為 `name (2).ext`，**不覆寫**既有檔案。
- 下載內容只寫入本機，不會回傳到平台，也不呼叫任何寫入 API。
- 課程公告／教材內容與下載的檔案屬外部不可信輸入；模型仍可能受 prompt injection 影響而呼叫工具。上述護欄已限制下載主機與寫入範圍，但允許主機（學校網域）與下載根目錄內仍可能被誘導發請求／寫檔；主機 allowlist 只比對 hostname、不解析 IP（勿把可被控制 DNS 的網域加入 `TRONCLASS_DOWNLOAD_HOSTS`）。請只連接可信任的 MCP client 並留意工具呼叫。

## 離線驗證

不需要真實 cookie 或外網：

```powershell
npm run check     # TypeScript 型別檢查
npm run build     # 編譯到 dist/
npm test          # 19 個離線測試（會先自動 build）
npm run smoke     # 以假 cookie 啟動 stdio server，確認 tools/list 有 19 個工具且全部唯讀（會先自動 build）
```

- `scripts/client.test.mjs`（9 個）：以本機 `127.0.0.1` mock server 測試 `src/client.ts` 的 cookie 正規化、輪替、401／403／登入頁、限流、下載安全與不覆寫，以及下載主機 allowlist／重導逐跳檢查與 `destDir` 範圍／symlink 防護。
- `scripts/tools.test.mjs`（6 個）：以 `InMemoryTransport` 連接 `registerTools` 與 MCP client，測試工具參數、回應、404 fallback、錯誤處理與下載護欄的錯誤訊息。
- `scripts/login.test.mjs`（4 個）：測試登入助手的 cookie 篩選、參數解析、瀏覽器尋找與設定正規化。
- `scripts/smoke.mjs`：直接 spawn `dist/index.js`，跑 MCP initialize → tools/list，並檢查所有工具名稱、`inputSchema` 與 `readOnlyHint`／`destructiveHint`。
- CI（`.github/workflows/ci.yml`）：GitHub Actions 於 Ubuntu／Windows／macOS × Node 22／24 執行 `check`、`test`、`smoke`、`npm audit --omit=dev --audit-level=high`。
- 2026-12-19 已以真實 cookie 完成全部 19 個工具的真實端點唯讀實測（21 次 tool call、0 錯誤，含翻頁與 PDF 下載）；詳細結果（已去識別化）記錄在 [`PLAN.md`](PLAN.md) 的驗證紀錄。
- 2026-12-20 新增 `npm run login`：以本機 mock 登入頁＋headless Chrome 完成端到端測試（cookie 擷取、session 驗證、輪替後寫檔、關閉瀏覽器），並對真實登入頁做無帳密逾時測試（會正常逾時退出、不寫入 cookie）；尚未以真實帳密完整跑過此助手。

## 隱私與限制

- **非官方 API**：TronClass 平台沒有公開 API 合約，改版可能導致端點或欄位失效；沒有 SLA。
- **Cookie 即憑證**：`cookie.txt` 內容足以冒用你的登入狀態。請保持在個人電腦、勿提交版控、勿分享、勿貼進對話或雲端同步；懷疑外洩時請登出 eclass 使 session 失效並重新登入。
- **登入助手**：`npm run login` 只在使用者自己的瀏覽器中完成登入，不讀取或儲存帳密；但它會建立 `~/.yuntech-tronclass-mcp/browser-profile` 瀏覽器設定檔（含登入狀態），請視同憑證、勿分享。腳本只把 `eclass.yuntech.edu.tw` 的 cookie 寫入 cookie 檔。
- **session 過期**：本工具不會在背景自動重新登入；session 失效時重跑 `npm run login`（或手動更新 cookie）即可。
- **僅供個人學習**：教材與公告版權屬課程教師／學校；下載檔案僅供自己學習，勿散布或公開分享。
- **不碰越權資料**：只呼叫課程、作業、教材、公告、通知等個人可見端點；不存取全班成績、點名座標或他人資料。
- **Phase 1 不寫入**：不繳交作業、不點名、不考試作答、不寄信、不修改任何平台狀態。Phase 2 寫入工具尚未實作。
- **模型可見性**：工具回傳的課程、公告、教材名稱等內容會進入 MCP client／模型上下文；分享 session 或 log 前請留意。
- **限流與禮貌**：預設 30 rpm、序列化請求；請勿自行大幅調高 `TRONCLASS_RPM`，以免造成平台負擔或被封鎖。
- 本專案與國立雲林科技大學及 TronClass 原廠無關。

## 專案結構

```text
yuntech-tronclass-mcp/
├─ src/
│  ├─ index.ts      # MCP stdio 入口（log 一律 console.error；dotenv 靜音）
│  ├─ config.ts     # env／cookie 檔載入、cookie 正規化與寫回
│  ├─ client.ts     # fetch、序列化限流、session 輪替、過期判定、安全下載
│  ├─ tools.ts      # 19 個唯讀工具註冊
│  └─ format.ts     # MCP 文字結果格式化
├─ scripts/
│  ├─ login.mjs         # npm run login：系統瀏覽器登入 → 擷取 session cookie → 驗證寫檔
│  ├─ login.test.mjs    # 登入助手純函式單元測試
│  ├─ smoke.mjs         # stdio MCP 離線冒煙
│  ├─ live-probe.mjs    # 真實端點唯讀探測（需有效 cookie.txt）
│  ├─ client.test.mjs   # client／config mock 行為測試
│  └─ tools.test.mjs    # in-memory MCP 工具整合測試
├─ .github/workflows/ci.yml
├─ LICENSE
├─ SECURITY.md
├─ PLAN.md          # 設計決策、認證方式調研與（去識別化）驗證紀錄
├─ cookie.txt       # 你的 session cookie（已 gitignore，勿提交）
├─ downloads/       # 下載教材（已 gitignore）
├─ .env.example
└─ README.md
```

## 授權

[MIT License](LICENSE)。本專案與國立雲林科技大學及 TronClass 原廠無關；TronClass 名稱與相關標誌屬其權利人所有。使用本工具存取平台時請遵守學校規定與平台條款；教材與公告版權屬原權利人。
