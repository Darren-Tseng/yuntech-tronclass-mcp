# 設計決策與驗證紀錄

> 本文件記錄 Phase 1 的範圍、認證方式調研、端點與驗證結果，供貢獻者與未來維護參考。內容已移除個人帳號與課程識別資料。

## 1. 目標與範圍

- 標的：`https://eclass.yuntech.edu.tw/`（國立雲林科技大學 TronClass／eclass）。
- 產出：本機 stdio MCP server，讓 AI 以**唯讀**方式查課程、待辦、作業、教材並下載教材。
- **Phase 1（目前版本 0.1.0）**：19 個唯讀工具，全部標 `readOnlyHint: true`、`destructiveHint: false`。
- **Phase 2（未實作）**：作業草稿／繳交等寫入工具，必須另行設計與授權才開工。

## 2. 已定決策

| 項目 | 決定 |
|---|---|
| 授權方式 | **session cookie 注入**。不儲存學校帳密、不處理驗證碼；`npm run login` 以系統瀏覽器讓使用者自行登入後擷取 session cookie。 |
| 技術堆疊 | Node.js 22+、TypeScript ESM、`@modelcontextprotocol/sdk` ^1.32.3、`zod` ^4.6.7、`dotenv` ^17.2.3 |
| Cookie | `session=V2-...`（可為整串 Cookie header），由 `TRONCLASS_COOKIE_FILE` 指向；手動或 `npm run login` 產生。 |
| Session 輪替 | 每次成功回應讀 `Set-Cookie` 與 `X-SESSION-ID`，merge 後寫回 cookie 檔（只在認證通過或非認證錯誤時寫回）。 |
| 限流 | 預設 30 rpm，請求序列化並維持最小間隔。 |
| 下載安全 | 只接受 http(s)；初始 URL 與每個重導目標的 hostname 須在允許清單（base 主機＋`tcmedia.yuntech.edu.tw`，可用 `TRONCLASS_DOWNLOAD_HOSTS` 擴充，支援 `*.domain`）；`destDir` 限於 `TRONCLASS_DOWNLOAD_DIR` 內（`path.relative` 邊界＋`realpath` symlink 檢查）；簽名 URL 的主機若與 base URL 非同源，**不送 cookie**；不覆寫同名檔。 |
| 寫入邊界 | 不做點名、考試作答、代寫；Phase 2 只考慮「繳交使用者自己完成的作業」，且需獨立授權。 |
| 日誌 | stdio 模式下 stdout 只能有 MCP JSON-RPC；所有 log 走 stderr，`dotenv` 以 `quiet: true` 載入。 |

## 3. 認證方式調研（2026-12）

- `GET /login` 302 導向 Keycloak CAS 登入頁（`identity.yuntech.edu.tw/auth/realms/yuntech/...`）；頁面提供：
  1. 帳號密碼登入（Keycloak 表單），
  2. 第三方帳號登入（雲林科技大學單一入口服務網，含自訂 SSO／驗證碼流程），
  3. TronClass App 掃描 QR Code 登入。
- CAS REST 端點未啟用：`POST /auth/realms/yuntech/protocol/cas/login` 回 **405**（No resource method found for POST），因此無法像部分 TronClass 學校那樣只用帳密呼叫 CAS REST 換 ticket。
- Keycloak OIDC discovery 雖列出 password grant，但需要 platform client 憑證；不適合由公開工具使用，也不應要求使用者提供學校密碼。
- 未登入 `/api/*` 實測行為：無 cookie 或無效 session 回 **401**（部分版本／路徑可能是 403 或 302 導向 CAS／SSO 登入頁），回應可能附帶匿名／清除用 `Set-Cookie`（無效 session 會帶 `.MA.` 後綴）；client 不把這類回應的 cookie 寫回。
- 決策：新增 `scripts/login.mjs`（`npm run login`）：以系統 Chrome／Edge 開啟登入頁，透過 Chrome DevTools Protocol（Node 22 內建 WebSocket，無額外依賴）讀取 eclass 的 `session` cookie，先以 `/api/my-semesters`、`/api/profile` 驗證，再寫入 cookie 檔。不讀取／不儲存帳密，不處理驗證碼；可搭配 App QR 掃碼。
- 手動方式（DevTools／Console 複製 cookie）保留作為無桌面環境的 fallback。
- 注意：登入助手在 Windows 上 Chrome 可能由啟動器 fork 出實際瀏覽器後以 exit 0 結束；程式以 CDP 連線與 `Browser.close` 判斷／關閉實際瀏覽器，不依賴啟動器 PID。

## 4. 端點清單

| 用途 | 方法與路徑 | 回傳欄位（重點） |
|---|---|---|
| 個人資料 | `GET /api/profile`（404 改 `/api/users/me`） | `id,name,email,user_no,department,grade,roles` |
| 學期／學年 | `GET /api/my-semesters`、`/api/my-academic-years` | `semesters`、`academic_years` |
| 我的課程 | `GET /api/my-courses?conditions={"status":"ongoing"}` | `courses` |
| 最近課程 | `GET /api/user/recently-visited-courses` | `visited_courses` |
| 待辦 | `GET /api/todos` | `todo_list` |
| 作業清單 | `GET /api/courses/{id}/homework-activities?page=&page_size=` | `homework_activities`, `pages` |
| 作業詳情 | `GET /api/courses/{id}/homework-activities/{aid}`，404 改 `/api/activities/{aid}` | 詳情＋繳交紀錄 |
| 教材活動 | `GET /api/courses/{id}/activities?sub_course_id=0` | `activities[].uploads[]` |
| 檔案資訊 | `GET /api/uploads/{uploadId}` | `id,name,size,allow_download` |
| 下載連結 | `GET /api/uploads/{uploadId}/url` | `url`（含時效 token，指向外部媒體主機） |
| 公告 | `GET /api/courses/{id}/bulletins?conditions=...`、`GET /api/org-bulletin/bulletins?...` | `bulletins` |
| 通知 | `GET /api/alert/messages` | `messages` |

## 5. 站台特性與實作對應

- 登入鏈：Keycloak CAS（`identity.yuntech.edu.tw`）＋ 雲科自訂 SSO（`webapp.yuntech.edu.tw`）；另有 TronClass App QR 登入。
- 前端 bundle 含 `/api/my-courses`、`homework-activities`、`sub_course_id` 等路徑；API 路徑可依通用 TronClass 結構使用。
- 必要 header 只有 `Cookie: session=V2-...` ＋ `Accept: application/json`（＋ UA）；無 CSRF token。
- `X-SESSION-ID` 可能帶輪替後的同值；client 會合併。
- 401／403／302 導向登入頁／HTML 登入頁皆判為 session 失效；只有認證通過或非認證錯誤（如 404/500）的回應才寫回輪替 cookie；同源下載 401／403 同樣判失效。
- `list_homework` 省略 `page` 時依回傳 `pages` 自動翻頁（上限 100 頁、每頁預設 100、最大 200）。
- `get_homework_detail`：`/api/courses/{id}/homework-activities/{aid}` 可能回 404，fallback `/api/activities/{aid}` 為必要路徑。
- `get_upload_url` 可能回外部媒體主機的簽名 URL；下載跨源時不附 cookie；下載主機須在允許清單（含每一跳重導），`destDir` 須位於下載根目錄內。

## 6. Phase 2（未實作）

- 工具（暫定）：`save_homework_draft`、`get_homework`（確認草稿）、`submit_homework`、`retract_submission`。
- 安全要求：`destructiveHint: true`；草稿 → 確認 → 繳交三段式；上傳只接受絕對路徑普通檔案、單檔上限 100MB、拒絕敏感目錄；session 過期時**不自動重送寫入**。
- 可參考社群專案（如 `rlongdragon/tronclass-mcp`）的設計，但需重新驗證雲科端點。

## 7. 風險與禁止

- 非官方 API、無 SLA；平台改版可能失效。
- Cookie 等同密碼：勿提交、勿分享、勿貼到聊天室。瀏覽器設定檔目錄（`~/.yuntech-tronclass-mcp/browser-profile`）同樣含登入狀態。
- 教材僅供個人學習，勿散布；不碰全班成績、點名座標、他人資料等越權端點。
- 不代寫、不自動答題、不自動點名。
- 課程內容屬不可信輸入；下載主機 allowlist、`destDir` 範圍與剩餘 prompt-injection 風險見 `SECURITY.md`。

## 8. 驗證紀錄

- 環境：Windows、Node v24.15.0、npm 12.2.2、TypeScript 5.9.3、zod 4.6.7。
- 2026-12-19：`npm run check`、`npm run build` 通過；`npm test` 11/11；`npm run smoke` 通過（19 工具全部唯讀）。
- 2026-12-19：以真實 cookie 執行 `npm run probe`：19 個工具、21 次 MCP tool call 全部成功、0 錯誤，涵蓋自動翻頁與 PDF 下載（檔案寫入 `downloads/live-probe/`）。
- 2026-12-20 公開準備：
  - `zod` 升至 4.6.7：build、測試、smoke 通過，`npm audit` 0 vulnerabilities。
  - `src/index.ts` 改用 `dotenv.config({ quiet: true })`：修正 dotenv v17 在 `.env` 存在時把提示寫到 stdout、可能污染 MCP stdio 的問題。
  - 新增 `scripts/login.mjs` 與 4 個單元測試；以本機 mock 登入 server＋headless Chrome 完成端到端測試（cookie 擷取、驗證、輪替後寫檔、關閉瀏覽器），並對真實登入頁做無帳密逾時測試（正常逾時、未寫入 cookie、無殘留瀏覽器）。尚未以真實帳密完整驗證登入助手。
  - 新增 `npm test`／`smoke`／`probe`／`login` 的 pre-build hook；`npm audit` 0 vulnerabilities。
  - 下載護欄（同日）：`download_material`／`download_upload` 共用路徑新增主機 allowlist（base 主機＋`tcmedia.yuntech.edu.tw`，`TRONCLASS_DOWNLOAD_HOSTS` 可擴充 `*.domain`；初始與每個重導逐跳檢查，不在清單即拒絕且不發請求）與 `destDir` 範圍限制（限於 `TRONCLASS_DOWNLOAD_DIR`，含 `path.relative` 界線與 symlink／junction 檢查，在請求前驗證）。新增 config／client／tools 測試（allowlist、重導阻擋、cookie 不跨源、destDir 逃逸／symlink、工具回錯）；`npm test` 19/19、`npm run check`、`npm run smoke` 通過。`npm run probe` 改以相對 `live-probe` 下載；尚未重新對真實端點重跑（2026-12-19 紀錄保留）。
  - 已知尚未涵蓋：`closed`／`notStarted` 等狀態的逐一實測（共用同一 `conditions` 參數）、首次 `npm run login` 的真實帳密流程、長時間 soak。

## 9. 變更紀錄

- 0.1.0（2026-12-20）：Phase 1 唯讀 19 工具；cookie session 輪替與失效判定；安全下載（下載主機 allowlist 與 `destDir` 範圍限制，含 symlink／重導檢查）；`npm run login` 瀏覽器登入助手；MIT License；CI（Ubuntu／Windows／macOS × Node 22／24）；zod 4.6.7；文件公開化。
