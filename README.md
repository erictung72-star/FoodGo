# FoodGo — 智慧餐飲外送暨雲端資料庫管理系統

資料庫系統期末專題｜技術手冊（第 2.3 項）

**版本：V8.0 後端 + V8.2 Real Food Edition 前端**。本儲存庫收錄課堂專題完整的兩份 Apps Script 原始程式，並另外附上技術說明與本機測試。系統讓訪客瀏覽餐點、調整購物車及提交訂單，管理員登入後可管理九張工作表、匯出 CSV 及模擬收退款。

> 本專題的付款是資料庫流程模擬，不會扣款或處理信用卡資料。公開程式已移除原試算表 ID；API Key 與管理員帳密須由各部署者自行設定，不在 GitHub 上保存。此版本尚未重新對正式 Google Sheets 執行端對端測試。

## 1. 系統架構

```mermaid
flowchart LR
    G[訪客：瀏覽與訂餐] --> H[Index.html]
    A[管理員：登入與後台] --> H
    H -->|google.script.run| B[Code.gs api]
    B -->|權限、資料驗證、鎖| C[Google Sheets REST API]
    C -->|讀取／批次寫入| D[(Google Sheets 九張工作表)]
    D --> C --> B --> H
    H -->|圖片及署名| W[Wikimedia Commons]
```

| 元件 | 用途 |
| --- | --- |
| HTML / CSS / JavaScript | 商品商城、照片、搜尋排序、購物車及管理介面 |
| Google Apps Script | 網站入口、登入工作階段、後端讀寫及輸入驗證 |
| Google Sheets | 以九張工作表保存資料及關聯 |
| Google Sheets REST API | 透過 Values API 讀取、batchUpdate 寫入 |
| API Key 與 OAuth | API Key 識別 Google Cloud 專案，OAuth Token 提供授權，不等同管理員密碼 |
| Wikimedia Commons | 由前端讀取照片及來源授權資訊 |

## 2. 原始碼與檔案配置

```text
FoodGo/
├── README.md              # 技術手冊（本檔）
├── Code.gs                # FoodGo V8.0 後端原始碼
├── Index.html             # FoodGo V8.2 真實食物版前端
└── tests/
    └── backend.test.cjs   # Node.js 本機模擬測試（不連線 Google）
```

公開版僅修改後端的試算表 ID 設定：由原本寫在程式中的實際 ID 改為從指令碼屬性 `FOODGO_SPREADSHEET_ID` 讀取。其餘後端和前端功能均保留自專題現行提供的程式。

## 3. 資料庫設計

Google 試算表建議命名 FoodGo_Cloud_DB，每張工作表第 1 列使用下列英文欄位名稱及順序。PK 為主鍵，FK 為外鍵；Google Sheets 沒有傳統關聯式資料庫的原生外鍵約束，因此由 Apps Script 驗證。

| 工作表 | 欄位（由左至右） | 關聯 |
| --- | --- | --- |
| categories | category_id, name | category_id (PK) |
| products | product_id, category_id, name, price, available | product_id (PK), category_id (FK) |
| customers | customer_id, name, phone, address | customer_id (PK) |
| delivery_staff | staff_id, name, phone | staff_id (PK) |
| orders | order_id, customer_id, staff_id, total, status, created_at | order_id (PK), customer_id、staff_id (FK) |
| order_details | detail_id, order_id, product_id, quantity, price | detail_id (PK), order_id、product_id (FK) |
| payments | payment_id, order_id, amount, payment_method, payment_status, paid_at, refunded_at, created_at | payment_id (PK), order_id (FK) |
| payment_logs | log_id, payment_id, action, amount, note, created_at | log_id (PK), payment_id (FK) |
| checkout_info | checkout_id, order_id, fulfillment, delivery_fee, note, request_hash, created_at | checkout_id (PK), order_id (FK) |

```mermaid
erDiagram
    categories ||--o{ products : category_id
    customers ||--o{ orders : customer_id
    delivery_staff o|--o{ orders : staff_id
    orders ||--o{ order_details : order_id
    products ||--o{ order_details : product_id
    orders ||--o{ payments : order_id
    payments ||--o{ payment_logs : payment_id
    orders ||--o| checkout_info : order_id
```

架構上，未分配外送員的 staff_id 可留空。payment_logs 與 checkout_info 是系統紀錄，只能由相應的付款及結帳流程寫入，管理員不可直接新增、修改或刪除。原始示範 Excel 的前八張表共 280 筆；不能以此推定現在線上即時筆數。

## 4. 安裝與設定

1. 準備 Google 帳號與 Google 試算表，依第 3 節建立九張工作表。
2. 在 Google Cloud 專案啟用 Google Sheets API，建立限制於 Sheets API 的 API Key，確認對試算表的 OAuth 授權。
3. 於試算表的「擴充功能 → Apps Script」開啟專案。將 Code.gs 貼入指令碼分頁（可命名 Code 或程式碼），新增 HTML 分頁命名為 **Index**，貼入 Index.html。保留專案必要的 OAuth 授權設定。
4. 於 Apps Script「專案設定 → 指令碼屬性」建立以下四個屬性。**不要將實際值寫入 GitHub、HTML 或 README。**

| 屬性名稱 | 如何設定 |
| --- | --- |
| FOODGO_SPREADSHEET_ID | 自己的試算表網址中 /d/ 與 /edit 之間的 ID |
| SHEETS_API_KEY | 自己 Google Cloud 專案所建立的 API Key |
| ADMIN_USERNAME | 自行設定的管理員名稱 |
| ADMIN_PASSWORD | 自行設定 24–256 字元的強密碼（原程式的長度要求） |

5. 儲存後選擇「部署 → 新增部署作業 → 網頁應用程式」，確認執行身分與存取範圍。課堂測試先限於自己，確認身分授權後再依學校環境開放需要的存取權；不要為了部署而公開試算表的編輯權限。
6. 取得 Web App 的 /exec 網址，開啟後先確認商品目錄能讀取。使用示範資料測試訪客結帳及管理員登入。修改程式後必須更新部署版本。
7. 若遇到 HTTP 403、API 未啟用、權限不足或表頭不符，檢查 API Key 限制、OAuth 授權、試算表 ID 及表頭；請勿把真正金鑰放入錯誤畫面或提交給他人。

**注意：** 此版本沒有獨立的 testConnection 函式；可使用部署後的商品目錄和管理後台核對資料，並在 Apps Script 執行記錄檢查錯誤。不能直接雙擊 Index.html 當成已串接後端的網站，因其使用 Apps Script 的 google.script.run 介面。

## 5. 後端程式碼說明（Code.gs）

### 5.1 網站入口、API 串接

```javascript
function doGet() {
  return HtmlService
    .createHtmlOutputFromFile("Index")
    .setTitle("FoodGo V8 智慧餐飲外送平台")
    .addMetaTag("viewport", "width=device-width, initial-scale=1");
}
```

`doGet()` 回傳 Index 頁面；`db_()` 使用 SpreadsheetApp.openById 開啟試算表；`requestAPI_()` 設定 HTTP Method、OAuth Bearer Token、API Key 和 JSON Payload，並處理 HTTP 錯誤。以下為讀取 API 的核心概念（完整實作在原始碼第 9–10 區段）：

```javascript
headers: {
  Authorization: "Bearer " + ScriptApp.getOAuthToken(),
  "x-goog-api-key": key,
  Accept: "application/json"
}
```

`records_(name, true)` 呼叫 /values/ 讀取格式化的資料；未指定 true 時會使用 SpreadsheetApp 直接讀取。寫入由 `batch_()` 組成 Sheets API 的 `:batchUpdate` 請求。此版需要設定 SHEETS_API_KEY 才可執行 REST API。

### 5.2 管理員登入及伺服器端權限

管理員登入使用指令碼屬性設定的帳密；五次錯誤後在該五分鐘計數視窗內限制登入。成功後產生工作階段權杖，CacheService 保存權杖雜湊、帳密指紋與到期時間，期限 1800 秒（30 分鐘），登出或修改帳密後可使舊工作階段失效。網站所有管理讀寫操作須經過 `requireAdmin_()`，寫入在鎖內再次驗證。

| api(action, token, payload) | 權限 | 說明 |
| --- | --- | --- |
| login / logout / session | 公開入口 | 登入、登出及查詢本工作階段角色 |
| catalog | 訪客／公開 | 只傳商品編號、名稱、價格、供應狀態及配送費 |
| checkout | 訪客／公開 | 驗證購物車及顧客資料，再建立訂單，不能任意操作其他表 |
| table / dashboard / export | 管理員 | 查詢九表、營運統計、資料匯出 |
| save / delete / payment | 管理員 | CRUD、模擬收退款 |

伺服器端登入檢查和角色驗證已在原始碼中實作；實際部署的工作階段行為、錯誤限制和存取安全仍應重新測試，不能視為經正式資安稽核的系統。

### 5.3 資料一致性與 CRUD

| 後端函式 | 工作內容 |
| --- | --- |
| SCHEMA / FK / ENUMS / READ_ONLY | 定義表名、欄位、關聯、狀態及唯讀表 |
| sheet_ / records_ / getTable_ | 確認合法表名與表頭，讀取資料 |
| nextId_ / current_ | 依既有資料及指令碼屬性取得編號；核對編輯前資料是否變動 |
| normalized_ / referenced_ | 驗證輸入及外鍵；刪除前檢查其他表是否引用 |
| saveRecord_ / deleteRecord_ | 新增、更新、刪除，保護已結帳訂單、有效付款及系統唯讀表 |
| locked_ | 使用 LockService 降低同時寫入競爭 |
| cell_ / appendRequest_ / updateRequest_ / deleteRequest_ / batch_ | 將資料轉成明確型態、組成並執行 Sheets 批次寫入 |
| changePayment_ | 模擬未付款→已付款→已退款；付款狀態和金流記錄一併寫入 |
| getDashboard_ | 各表筆數、訂單與付款金額、今日訂單數及近 7 日淨金流 |

### 5.4 訪客結帳

外送費設定為 NT$30，自行取餐不收外送費。付款方式為現金、信用卡或電子支付，全部只是模擬。

1. 前端建立 32 碼隨機結帳編號 requestId，提交商品 ID、數量、顧客資料、取餐方式及預期總金額。
2. 後端 `checkout_()` 驗證訂單內容、電話、配送方式、數量和金額格式。
3. 從 products 重新讀取供應狀態與價格，以分為單位重新計算金額，不信任前端商品單價。
4. 檢查 checkout_info 是否已有相同 requestId，並比較內容雜湊 request_hash；相同內容重送時回傳原訂單。不同內容則拒絕。
5. 取得寫入鎖、確認所需工作表與編號，組合五張表的 appendCells 要求：
   customers、orders、order_details、payments、checkout_info。
6. 透過 batchUpdate 執行單次批次請求。返回成功後，前端才清空購物車及請求 ID。
7. 管理員後續可在 orders 處理訂單、於 payments 登記模擬收款或退款。

示範計算：餐點 A NT$120 × 1 + 餐點 B NT$65 × 2 + 外送費 NT$30 = **NT$280**。自取為 NT$250。本機測試使用上述虛構商品資料，不是線上餐點售價的實時證明。

## 6. 前端程式碼說明（Index.html）

### 6.1 前後端通訊

```javascript
function rpc(action, payload = {}, auth = token) {
    return new Promise((resolve, reject) => {
        google.script.run
            .withSuccessHandler(resolve)
            .withFailureHandler(reject)
            .api(action, auth, payload);
    });
}
```

前端呼叫唯一的後端 api 函式；成功或錯誤均回傳到介面。管理員工作階段權杖僅保存在頁面記憶體中。訪客結帳 ID 及商品購物車使用 localStorage 保留。

| 前端函式／區段 | 工作內容 |
| --- | --- |
| loadCatalog / updateCatalog / filteredProducts / renderProducts | 讀取商品、搜尋、價格排序、僅顯示供應商品選項 |
| readCart / persistCart / addToCart / setQuantity / removeCartItem | 保存購物車、加入、修改數量與移除 |
| subtotalCents / checkoutFeeCents / renderCheckout | 以分計算餐點費用及配送費、顯示結帳資料 |
| getRequestId / clearRequest / checkoutForm.onsubmit | 結帳請求 ID、防重送、確認資料庫寫入成功後清空購物車 |
| updateRole / clearAdmin / expireSession | 依角色顯示訪客或後台；登出及到期清除管理資料 |
| loadDashboard / renderTable / edit / refreshAfterWrite / remove / payment | 後台統計、管理表格、編輯刪除、模擬付款 |
| export click handler | CSV 檔案匯出，針對可能被解讀為公式的欄位轉義 |
| FOOD_PHOTOS / FOOD_ALIASES / foodPhoto / getImageMetadata | 30 種商品的照片映射、別名、載入備援與授權標示 |

### 6.2 V8.2 真實餐點照片

FOOD_PHOTOS 對應 30 種商品，記錄 Commons 檔名、路徑、作者與授權字串。前端嘗試縮圖、檔案轉址、其他尺寸與原圖；固定來源失敗再透過 Commons API 查詢，若無法讀取則顯示提示。照片成功載入後顯示作者、來源及授權連結。

本儲存庫不複製或封裝照片實體檔案，而保留原程式中的圖檔來源、署名及授權資訊。照片是餐點示意，不代表實際供應的餐點外觀。30 項映射已核對，但未逐張對外部網站重新驗證授權及載入結果；公開展示前應確認每張來源頁及授權符合使用方式。

## 7. 測試及驗收

### 7.1 本機自動化測試

使用 Node.js 執行（不需第三方套件）：

```bash
node --test tests/backend.test.cjs
```

測試以模擬試算表資料及 Apps Script 服務替代真正外部 I/O，不連線 Google、不使用真實個資。六項測試均已通過：

| 編號 | 測試項目 | 本機結果 |
| --- | --- | --- |
| 1 | 兩份來源語法檢查及前端 30 種照片映射 | 通過 |
| 2 | 公開商品欄位、訪客未授權管理 API | 通過 |
| 3 | 管理員登入、權杖驗證、登出 | 通過 |
| 4 | 外送費計算、五表批次結帳、相同 ID 重送不新增 | 通過 |
| 5 | 自取免外送費、錯誤金額、停供商品及不合法數量拒絕寫入 | 通過 |
| 6 | 模擬收款／退款及對應金流紀錄 | 通過 |

### 7.2 正式部署驗收清單

| 項目 | 驗收方式 | 目前證據 |
| --- | --- | --- |
| API 連線 | 網站讀取商品、API HTTP 200 | 原專題實際紀錄曾讀取 categories 30 筆；本次未重新連線 |
| 訪客下單 | 加購餐點、調整數量、結帳後五表新增 | 原始碼及本機模擬測試通過；實際部署待確認 |
| 管理員 | 登入、越權拒絕、CRUD、登出、工作階段到期 | 本機權限測試通過；正式部署待確認 |
| 模擬金流 | 收款時新增金流記錄，退款同步更新 | 本機模擬測試通過 |
| 圖片及跨裝置 | 逐項檢查 30 個商品圖、署名、手機及電腦介面 | 30 項映射已核對；線上載入尚未驗證 |

## 8. 安全與未來工作

此為課堂專案，仍需強化管理員安全性、真實部署權限、多使用者流量限制、顧客資料保護、錯誤復原、備份及營運監控。不可公開試算表 ID、API Key、帳密、OAuth 或工作階段權杖，也不附原始含顧客資料的試算表。未來可加入庫存、顧客會員、訂單狀態追蹤與更完整營收分析。課堂模擬付款不代表已有真實金流服務。

## 9. 資料來源

- 專題提供的 FoodGo V8.0 Code.gs 與 V8.2 Index.html（公開版只修改試算表 ID 設定方式）。
- FoodGo 期末專題簡報之既有實作及 API 連線紀錄。
- 專題開發對話與本機模擬測試。
