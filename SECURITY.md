# 安全性政策（Security Policy）

## 支援版本

目前維護 `0.1.x`（Phase 1 唯讀工具）。修正會直接提交到 `main`。

## 回報弱點

請**不要**在公開 issue 貼出 cookie、session、學號或可重現的帳號資料，也不要附上含憑證的截圖或 log。

請使用 GitHub 的 Private vulnerability reporting（本 repo 的 **Security → Report a vulnerability**）；若尚未啟用，請先聯絡維護者再提供細節。

## 敏感資料

| 資料 | 位置 | 說明 |
|---|---|---|
| Session cookie | `cookie.txt`（預設，已 gitignore）、`TRONCLASS_COOKIE_FILE` 指向的檔案、`TRONCLASS_SESSION_COOKIE` | **等同密碼**，可冒用你的 eclass 登入狀態。外洩時請登出 eclass／重新登入，讓舊 session 失效並更新 cookie。 |
| 瀏覽器登入狀態 | `~/.yuntech-tronclass-mcp/browser-profile`（可用 `YUNTECH_BROWSER_PROFILE_DIR`／`--profile` 更改） | `npm run login` 使用的 Chrome/Edge 設定檔，內含登入 cookie／token，視同憑證。 |
| 環境設定 | `.env`（已 gitignore） | 不應提交。 |

本專案**不會**讀取或儲存學校帳密：`npm run login` 只在使用者自己的瀏覽器裡完成登入，再透過 Chrome DevTools Protocol 讀取 eclass.yuntech.edu.tw 的 cookie。`identity.yuntech.edu.tw` 等其他網域的 SSO cookie 不會寫入 cookie 檔。

## 信任邊界與已知風險

- 這是本機 stdio MCP server，沒有監聽網路埠；能叫用工具的是你設定的 MCP client 與其模型。
- 工具回傳的課程、公告、教材內容，以及下載的檔案，都是**外部不可信輸入**。若課程公告含 prompt injection，模型可能被誘導呼叫工具（例如用 `download_material` 抓任意 `http(s)` URL、寫入任意 `destDir`）。請只連接可信任的 MCP client，並在授予自動工具執行權限時留意。
- `download_material` 目前只檢查 `http:`／`https:` 協定，不限制主機，也不限制 `destDir` 必須在 `TRONCLASS_DOWNLOAD_DIR` 之下；請只傳入從 `list_materials`／`get_upload_url` 取得的 URL 與可信任目錄。這是已知的強化方向（host allowlist／目錄限制）。
- 下載會把 cookie 限制在同源（scheme＋host＋port）；外部簽名 URL 不附帶 cookie、不允許協定降級、不覆寫同名檔案。
- 本專案非官方 API，平台改版可能造成工具失效；沒有 SLA。
