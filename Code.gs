// ============================================
// FoodGo V8.0 完整訂餐結帳系統
// Google Sheets REST API + OAuth
// ============================================

const SPREADSHEET_ID =
  PropertiesService.getScriptProperties().getProperty("FOODGO_SPREADSHEET_ID") || "";

const SESSION_SECONDS = 1800;
const DELIVERY_FEE = 30;

// ============================================
// 1. 資料庫結構
// ============================================

const SCHEMA = {
  categories: [
    "category_id", "name"
  ],

  products: [
    "product_id", "category_id",
    "name", "price", "available"
  ],

  customers: [
    "customer_id", "name", "phone", "address"
  ],

  delivery_staff: [
    "staff_id", "name", "phone"
  ],

  orders: [
    "order_id", "customer_id", "staff_id",
    "total", "status", "created_at"
  ],

  order_details: [
    "detail_id", "order_id",
    "product_id", "quantity", "price"
  ],

  payments: [
    "payment_id", "order_id", "amount",
    "payment_method", "payment_status",
    "paid_at", "refunded_at", "created_at"
  ],

  payment_logs: [
    "log_id", "payment_id", "action",
    "amount", "note", "created_at"
  ],

  checkout_info: [
    "checkout_id", "order_id", "fulfillment",
    "delivery_fee", "note",
    "request_hash", "created_at"
  ]
};

// ============================================
// 2. 資料表關聯
// ============================================

const FK = {
  products: {
    category_id: "categories"
  },

  orders: {
    customer_id: "customers",
    staff_id: "delivery_staff"
  },

  order_details: {
    order_id: "orders",
    product_id: "products"
  },

  payments: {
    order_id: "orders"
  },

  payment_logs: {
    payment_id: "payments"
  },

  checkout_info: {
    order_id: "orders"
  }
};

const ENUMS = {
  available: ["0", "1"],

  status: [
    "待處理",
    "已接單",
    "餐點製作中",
    "待取餐",
    "外送途中",
    "已完成",
    "已取消"
  ],

  payment_method: [
    "現金", "信用卡", "電子支付"
  ]
};

const READ_ONLY = [
  "payment_logs",
  "checkout_info"
];

// ============================================
// 3. 網站入口
// ============================================

function doGet() {
  return HtmlService
    .createHtmlOutputFromFile("Index")
    .setTitle("FoodGo V8 智慧餐飲外送平台")
    .addMetaTag(
      "viewport",
      "width=device-width, initial-scale=1"
    );
}

// ============================================
// 4. 基本工具
// ============================================

function props_() {
  return PropertiesService.getScriptProperties();
}

function cache_() {
  return CacheService.getScriptCache();
}

function db_() {
  return SpreadsheetApp.openById(SPREADSHEET_ID);
}

function now_() {
  return Utilities.formatDate(
    new Date(),
    "Asia/Taipei",
    "yyyy-MM-dd HH:mm:ss"
  );
}

function hash_(value) {
  return Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    String(value),
    Utilities.Charset.UTF_8
  ).map(
    b => ("0" + (b & 255).toString(16)).slice(-2)
  ).join("");
}

function equal_(a, b) {
  if (a.length !== b.length) return false;

  let result = 0;

  for (let i = 0; i < a.length; i++) {
    result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }

  return result === 0;
}

function locked_(fn) {
  const lock = LockService.getScriptLock();

  lock.waitLock(30000);

  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

function number_(value) {
  const text = String(value ?? "")
    .replace(/NT\$|TWD|\$|,/g, "")
    .trim();

  if (!text) return 0;

  const n = Number(text);

  if (!Number.isFinite(n)) {
    throw new Error("金額或數量格式錯誤");
  }

  return n;
}

function cents_(value) {
  const n = number_(value);
  const cents = Math.round(n * 100);

  if (
    n < 0 ||
    !Number.isSafeInteger(cents)
  ) {
    throw new Error("金額不合法");
  }

  return cents;
}

function text_(value, label, max, required = true) {
  const result = String(value ?? "").trim();

  if (required && !result) {
    throw new Error(label + "不可空白");
  }

  if (result.length > max) {
    throw new Error(label + "資料過長");
  }

  return result;
}

// ============================================
// 5. 管理員帳號設定
// ============================================

function adminConfig_() {
  const p = props_();

  const username =
    p.getProperty("ADMIN_USERNAME") || "";

  const password =
    p.getProperty("ADMIN_PASSWORD") || "";

  if (
    !username ||
    password.length < 24 ||
    password.length > 256
  ) {
    return null;
  }

  return {
    username,
    password,

    fingerprint: hash_(
      JSON.stringify([username, password])
    )
  };
}

// ============================================
// 6. 管理員登入
// ============================================

function login_(username, password) {
  return locked_(() => {
    const config = adminConfig_();

    if (!config) {
      throw new Error("管理員帳號尚未完成設定");
    }

    const p = props_();
    const time = Date.now();

    let attempts = JSON.parse(
      p.getProperty("ADMIN_ATTEMPTS") ||
      '{"count":0,"until":0}'
    );

    if (time >= attempts.until) {
      attempts = {
        count: 0,
        until: time + 300000
      };
    }

    if (attempts.count >= 5) {
      throw new Error(
        "登入錯誤次數過多，請稍後再試"
      );
    }

    const user = String(username ?? "");
    const pass = String(password ?? "");

    if (
      user.length > 100 ||
      pass.length > 256 ||
      !equal_(hash_(user), hash_(config.username)) ||
      !equal_(hash_(pass), hash_(config.password))
    ) {
      attempts.count++;

      p.setProperty(
        "ADMIN_ATTEMPTS",
        JSON.stringify(attempts)
      );

      throw new Error("帳號或密碼錯誤");
    }

    p.deleteProperty("ADMIN_ATTEMPTS");

    const token =
      Utilities.getUuid().replace(/-/g, "") +
      Utilities.getUuid().replace(/-/g, "");

    cache_().put(
      "SESSION_" + hash_(token),

      JSON.stringify({
        fingerprint: config.fingerprint,
        expires: time + SESSION_SECONDS * 1000
      }),

      SESSION_SECONDS
    );

    return {
      token,
      role: "admin",
      expiresIn: SESSION_SECONDS
    };
  });
}

// ============================================
// 7. 權限驗證及登出
// ============================================

function isAdmin_(token) {
  if (
    typeof token !== "string" ||
    !/^[a-f0-9]{64}$/i.test(token)
  ) {
    return false;
  }

  const config = adminConfig_();

  if (!config) return false;

  const value = cache_().get(
    "SESSION_" + hash_(token)
  );

  if (!value) return false;

  const session = JSON.parse(value);

  return (
    session.expires > Date.now() &&
    session.fingerprint === config.fingerprint
  );
}

function requireAdmin_(token) {
  if (!isAdmin_(token)) {
    throw new Error(
      "AUTH_REQUIRED：請重新登入管理員"
    );
  }
}

function logout_(token) {
  if (
    typeof token === "string" &&
    /^[a-f0-9]{64}$/i.test(token)
  ) {
    cache_().remove(
      "SESSION_" + hash_(token)
    );
  }

  return true;
}

// ============================================
// 8. 檢查資料表及欄位
// ============================================

function sheet_(name) {
  if (
    !Object.prototype.hasOwnProperty.call(
      SCHEMA, name
    )
  ) {
    throw new Error("不合法的資料表");
  }

  const sheet = db_().getSheetByName(name);

  if (!sheet) {
    throw new Error("找不到資料表：" + name);
  }

  const headers = sheet.getRange(
    1, 1, 1, SCHEMA[name].length
  ).getDisplayValues()[0];

  if (
    JSON.stringify(headers) !==
    JSON.stringify(SCHEMA[name])
  ) {
    throw new Error(
      name + " 的資料表欄位不符合設定"
    );
  }

  return sheet;
}

// ============================================
// 9. Google Sheets REST API
// ============================================

function requestAPI_(path, method, body) {
  const key = (
    props_().getProperty("SHEETS_API_KEY") || ""
  ).trim();

  if (!key) {
    throw new Error("尚未設定 SHEETS_API_KEY");
  }

  const url =
    "https://sheets.googleapis.com/v4/spreadsheets/" +
    encodeURIComponent(SPREADSHEET_ID) +
    path;

  const options = {
    method: method,

    headers: {
      Authorization:
        "Bearer " + ScriptApp.getOAuthToken(),

      "x-goog-api-key": key,

      Accept: "application/json"
    },

    muteHttpExceptions: true
  };

  if (body !== undefined) {
    options.contentType = "application/json";
    options.payload = JSON.stringify(body);
  }

  const response = UrlFetchApp.fetch(
    url, options
  );

  const code = response.getResponseCode();

  if (code !== 200) {
    let status = "";

    try {
      status = JSON.parse(
        response.getContentText()
      ).error.status || "";
    } catch (error) {}

    Logger.log(
      "Google Sheets API HTTP " +
      code + " " + status
    );

    throw new Error(
      "資料庫服務錯誤：" + code + " " + status
    );
  }

  return JSON.parse(
    response.getContentText()
  );
}

// ============================================
// 10. 讀取 Google Sheets
// ============================================

function records_(name, useAPI = false) {
  const sheet = sheet_(name);

  const range = sheet.getRange(
    1,
    1,
    Math.max(1, sheet.getLastRow()),
    SCHEMA[name].length
  );

  let values;

  if (useAPI) {
    const a1 =
      "'" + name + "'!" + range.getA1Notation();

    const result = requestAPI_(
      "/values/" +
      encodeURIComponent(a1) +
      "?valueRenderOption=FORMATTED_VALUE",
      "get"
    );

    values = result.values || [];

  } else {
    values = range.getDisplayValues();
  }

  return values.slice(1).map((row, index) => ({
    row: index + 2,

    values: SCHEMA[name].map(
      (_, i) => String(row[i] ?? "")
    )
  })).filter(
    item => item.values[0] !== ""
  );
}

function getTable_(name) {
  const rows = records_(name, true);

  return {
    headers: SCHEMA[name],

    rows: rows.map(
      item => item.values
    )
  };
}

// ============================================
// 11. Sheets 批次寫入工具
// ============================================

function cell_(value) {
  // 使用明確的字串及數值型態
  // 避免使用者輸入被當成試算表公式

  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error("不合法的數字");
    }

    return {
      userEnteredValue: {
        numberValue: value
      }
    };
  }

  if (value === "" || value == null) {
    return {};
  }

  return {
    userEnteredValue: {
      stringValue: String(value)
    }
  };
}

function appendRequest_(name, rows) {
  return {
    appendCells: {
      sheetId: sheet_(name).getSheetId(),

      rows: rows.map(row => ({
        values: row.map(cell_)
      })),

      fields: "userEnteredValue"
    }
  };
}

function updateRequest_(name, row, values, startColumn = 0) {
  return {
    updateCells: {
      start: {
        sheetId: sheet_(name).getSheetId(),
        rowIndex: row - 1,
        columnIndex: startColumn
      },

      rows: [{
        values: values.map(cell_)
      }],

      fields: "userEnteredValue"
    }
  };
}

function deleteRequest_(name, row) {
  return {
    deleteDimension: {
      range: {
        sheetId: sheet_(name).getSheetId(),
        dimension: "ROWS",
        startIndex: row - 1,
        endIndex: row
      }
    }
  };
}

function batch_(requests) {
  if (!requests.length) return;

  requestAPI_(
    ":batchUpdate",
    "post",
    { requests }
  );
}

// ============================================
// 12. 編號及資料搜尋
// ============================================

function find_(table, id) {
  return records_(table).find(
    r => r.values[0] === String(id)
  );
}

function current_(table, id, old) {
  const record = records_(table, true).find(
    r => r.values[0] === String(id)
  );

  if (!record) {
    throw new Error("資料不存在");
  }

  if (
    !Array.isArray(old) ||
    JSON.stringify(record.values) !==
    JSON.stringify(old)
  ) {
    throw new Error(
      "資料已經變更，請重新整理"
    );
  }

  return record;
}

function nextId_(table, count = 1) {
  const p = props_();
  const key = "SEQ_" + table;

  const previous = Number(
    p.getProperty(key) || 0
  );

  const max = records_(table).reduce(
    (m, r) => Math.max(
      m, Number(r.values[0]) || 0
    ),
    previous
  );

  if (
    !Number.isSafeInteger(max + count)
  ) {
    throw new Error("資料編號超出範圍");
  }

  p.setProperty(
    key, String(max + count)
  );

  return max + 1;
}

// ============================================
// 13. 檢查資料關聯
// ============================================

function referenced_(table, id) {
  for (const [child, refs] of Object.entries(FK)) {
    for (const [field, parent] of Object.entries(refs)) {
      if (parent !== table) continue;

      const index = SCHEMA[child].indexOf(field);

      if (
        records_(child).some(
          r => r.values[index] === String(id)
        )
      ) {
        throw new Error(
          "此資料仍被 " + child + " 使用，不可刪除"
        );
      }
    }
  }
}

function hasSettledPayment_(orderId) {
  return records_("payments").some(
    r =>
      r.values[1] === String(orderId) &&
      ["已付款", "已退款"].includes(r.values[4])
  );
}

function hasCheckout_(orderId) {
  return records_("checkout_info").some(
    r => r.values[1] === String(orderId)
  );
}

// ============================================
// 14. 驗證管理員輸入資料
// ============================================

function normalized_(table, input, id, old) {
  if (!input || typeof input !== "object") {
    throw new Error("缺少輸入資料");
  }

  return SCHEMA[table].map((field, index) => {
    if (index === 0) {
      return Number(id);
    }

    let value = text_(
      input[field], field, 500, false
    );

    if (field === "created_at") {
      return old ? old[index] : now_();
    }

    if (
      table === "payments" &&
      ["payment_status", "paid_at", "refunded_at"]
        .includes(field)
    ) {
      return field === "payment_status"
        ? "未付款"
        : "";
    }

    // 尚未分配外送人員時可以留空

    if (
      table === "orders" &&
      field === "staff_id" &&
      !value
    ) {
      return "";
    }

    if (FK[table] && FK[table][field]) {
      if (
        !/^[1-9]\d*$/.test(value) ||
        !find_(FK[table][field], value)
      ) {
        throw new Error(
          field + " 找不到對應資料"
        );
      }

      return Number(value);
    }

    if (ENUMS[field]) {
      if (!ENUMS[field].includes(value)) {
        throw new Error(
          field + " 選項不合法"
        );
      }

      return field === "available"
        ? Number(value)
        : value;
    }

    if (
      ["price", "total", "amount", "quantity"]
        .includes(field)
    ) {
      if (
        !/^\d+(\.\d{1,2})?$/.test(value) ||
        Number(value) > 1e10
      ) {
        throw new Error(
          field + " 數字格式錯誤"
        );
      }

      const n = Number(value);

      if (
        field === "quantity" &&
        (!Number.isInteger(n) || n < 1)
      ) {
        throw new Error("數量必須為正整數");
      }

      return n;
    }

    if (
      !value &&
      !["phone", "address"].includes(field)
    ) {
      throw new Error(field + " 不可空白");
    }

    return value;
  });
}

// ============================================
// 15. 管理員新增及修改
// ============================================

function saveRecord_(table, input, id, old) {
  sheet_(table);

  if (READ_ONLY.includes(table)) {
    throw new Error("此資料表由系統自動建立");
  }

  const existing = id
    ? current_(table, id, old)
    : null;

  if (
    table === "payments" &&
    existing &&
    existing.values[4] !== "未付款"
  ) {
    throw new Error("已付款或退款紀錄不可修改");
  }

  const newId = existing
    ? id
    : nextId_(table);

  const values = normalized_(
    table,
    input,
    newId,
    existing && existing.values
  );

  // 保護已結帳或已發生金流的訂單

  if (
    table === "orders" &&
    existing &&
    (
      hasCheckout_(id) ||
      hasSettledPayment_(id)
    )
  ) {
    if (
      cents_(values[3]) !==
      cents_(existing.values[3]) ||

      String(values[1]) !== existing.values[1]
    ) {
      throw new Error(
        "已結帳訂單不可變更金額或顧客"
      );
    }
  }

  if (
    table === "orders" &&
    existing &&
    values[4] === "已取消" &&
    records_("payments").some(
      r =>
        r.values[1] === String(id) &&
        r.values[4] === "已付款"
    )
  ) {
    throw new Error("請先退款，再取消訂單");
  }

  // 保護已結帳訂單的商品明細

  if (table === "order_details") {
    const protectedOrder = orderId =>
      hasCheckout_(orderId) ||
      hasSettledPayment_(orderId);

    if (
      protectedOrder(values[1]) ||
      (
        existing &&
        protectedOrder(existing.values[1])
      )
    ) {
      throw new Error(
        "已結帳的訂單明細不可直接修改"
      );
    }
  }

  // 驗證付款資料

  if (table === "payments") {
    const order = find_("orders", values[1]);

    if (
      !order ||
      order.values[4] === "已取消"
    ) {
      throw new Error("訂單不存在或已取消");
    }

    if (
      cents_(order.values[3]) !== cents_(values[2]) ||
      values[2] <= 0
    ) {
      throw new Error("付款金額必須等於訂單總額");
    }

    if (
      existing &&
      hasCheckout_(existing.values[1]) &&
      String(values[1]) !== existing.values[1]
    ) {
      throw new Error("結帳付款不可轉移至其他訂單");
    }

    if (
      records_("payments").some(
        r =>
          r.values[1] === String(values[1]) &&
          r.values[0] !== String(newId) &&
          r.values[4] !== "已退款"
      )
    ) {
      throw new Error("此訂單已有有效付款資料");
    }
  }

  batch_([
    existing

      ? updateRequest_(
          table, existing.row, values
        )

      : appendRequest_(
          table, [values]
        )
  ]);

  return {
    success: true,
    id: newId
  };
}

// ============================================
// 16. 管理員刪除資料
// ============================================

function deleteRecord_(table, id, old) {
  sheet_(table);

  const record = current_(table, id, old);

  if (READ_ONLY.includes(table)) {
    throw new Error("系統紀錄不可刪除");
  }

  if (
    table === "payments" &&
    (
      record.values[4] !== "未付款" ||
      hasCheckout_(record.values[1])
    )
  ) {
    throw new Error("此付款紀錄不可刪除");
  }

  if (
    table === "order_details" &&
    (
      hasCheckout_(record.values[1]) ||
      hasSettledPayment_(record.values[1])
    )
  ) {
    throw new Error("此訂單明細不可刪除");
  }

  referenced_(table, id);

  batch_([
    deleteRequest_(table, record.row)
  ]);

  return true;
}

// ============================================
// 17. 模擬收款及退款
// ============================================

function changePayment_(id, action, old) {
  const record = current_(
    "payments", id, old
  );

  const values = record.values.slice();
  const amount = number_(values[2]);
  const time = now_();

  if (amount <= 0) {
    throw new Error("付款金額不合法");
  }

  if (
    action === "收款" &&
    values[4] === "未付款"
  ) {
    const order = find_("orders", values[1]);

    if (
      !order ||
      order.values[4] === "已取消" ||
      cents_(order.values[3]) !== cents_(amount)
    ) {
      throw new Error("訂單已取消或金額不符");
    }

    if (
      records_("payments").some(
        r =>
          r.values[1] === values[1] &&
          r.values[0] !== values[0] &&
          r.values[4] === "已付款"
      )
    ) {
      throw new Error("此訂單已經收款");
    }

    values[4] = "已付款";
    values[5] = time;
    values[6] = "";

  } else if (
    action === "退款" &&
    values[4] === "已付款"
  ) {
    values[4] = "已退款";
    values[6] = time;

  } else {
    throw new Error("不允許此付款狀態轉換");
  }

  const logId = nextId_("payment_logs");

  // 付款狀態與金流紀錄一起更新

  batch_([
    updateRequest_(
      "payments",
      record.row,
      values.slice(4, 7),
      4
    ),

    appendRequest_("payment_logs", [[
      logId,
      Number(id),
      action,
      amount,
      "網站模擬" + action,
      time
    ]])
  ]);

  return true;
}

// ============================================
// 18. 公開商品資料
// ============================================

function publicProducts_() {
  const data = getTable_("products");

  // 訪客只取得餐點選購所需欄位
  // 不提供商品分類頁面

  return {
    headers: [
      "product_id",
      "name",
      "price",
      "available"
    ],

    rows: data.rows.map(row => [
      row[0],
      row[2],
      row[3],
      row[4]
    ]),

    deliveryFee: DELIVERY_FEE
  };
}

// ============================================
// 19. 結帳頻率限制
// ============================================

function limitCheckout_() {
  // 課堂展示用全站頻率限制

  const key =
    "CHECKOUT_LIMIT_" +
    Math.floor(Date.now() / 60000);

  const c = cache_();
  const n = Number(c.get(key) || 0);

  if (n >= 30) {
    throw new Error(
      "目前訂單較多，請稍後再試"
    );
  }

  c.put(key, String(n + 1), 120);
}

// ============================================
// 20. 訪客結帳、自動建立訂單
// ============================================

function checkout_(payload) {
  return locked_(() => {

    const requestId = text_(
      payload.requestId,
      "結帳編號",
      64
    );

    if (
      !/^[a-f0-9-]{32,36}$/i.test(requestId)
    ) {
      throw new Error("結帳編號不合法");
    }

    const name = text_(
      payload.name, "顧客姓名", 100
    );

    const phone = text_(
      payload.phone, "聯絡電話", 30
    );

    if (!/^[0-9+()\s-]{7,30}$/.test(phone)) {
      throw new Error("電話格式錯誤");
    }

    const fulfillment = text_(
      payload.fulfillment,
      "取餐方式", 20
    );

    if (
      !["外送", "自行取餐"].includes(fulfillment)
    ) {
      throw new Error("取餐方式不合法");
    }

    const address = fulfillment === "外送"

      ? text_(payload.address, "外送地址", 300)

      : "";

    const note = text_(
      payload.note, "訂單備註", 300, false
    );

    const method = text_(
      payload.method, "付款方式", 20
    );

    if (!ENUMS.payment_method.includes(method)) {
      throw new Error("付款方式不合法");
    }

    if (
      !Array.isArray(payload.items) ||
      !payload.items.length ||
      payload.items.length > 100
    ) {
      throw new Error("購物車內容不合法");
    }

    const itemsMap = new Map();

    payload.items.forEach(item => {
      const id = String(item.id);
      const qty = Number(item.quantity);

      if (
        !/^[1-9]\d*$/.test(id) ||
        !Number.isInteger(qty) ||
        qty < 1 ||
        qty > 99 ||
        itemsMap.has(id)
      ) {
        throw new Error("商品數量或編號不合法");
      }

      itemsMap.set(id, qty);
    });

    const items = [...itemsMap.entries()].sort(
      (a, b) => a[0].localeCompare(b[0])
    );

    const expected = Number(payload.expectedCents);

    if (
      !Number.isSafeInteger(expected) ||
      expected <= 0
    ) {
      throw new Error("結帳金額不合法");
    }

    // 比對重複送出的訂單

    const requestHash = hash_(
      JSON.stringify([
        name,
        phone,
        fulfillment,
        address,
        note,
        method,
        items,
        expected
      ])
    );

    const previous = records_("checkout_info", true)
      .find(r => r.values[0] === requestId);

    if (previous) {
      if (previous.values[5] !== requestHash) {
        throw new Error(
          "此結帳編號已有不同內容的訂單，請聯絡管理員"
        );
      }

      const order = find_(
        "orders", previous.values[1]
      );

      if (!order) {
        throw new Error("請管理員核對原訂單");
      }

      return {
        success: true,
        duplicate: true,
        orderId: previous.values[1],
        total: number_(order.values[3])
      };
    }

    // 後端重新取得真實商品與價格
    // 不信任前端傳入的單價

    const products = new Map(
      records_("products", true).map(
        r => [r.values[0], r.values]
      )
    );

    let subtotalCents = 0;

    const selected = items.map(([id, quantity]) => {
      const p = products.get(id);

      if (!p || p[4] !== "1") {
        throw new Error(
          "購物車內有已下架或暫停供應的餐點"
        );
      }

      const priceCents = cents_(p[3]);

      subtotalCents += priceCents * quantity;

      if (
        !Number.isSafeInteger(subtotalCents)
      ) {
        throw new Error("訂單金額超出範圍");
      }

      return {
        id: Number(id),
        quantity,
        price: priceCents / 100
      };
    });

    const fee = fulfillment === "外送"
      ? DELIVERY_FEE
      : 0;

    const totalCents =
      subtotalCents + fee * 100;

    if (
      !Number.isSafeInteger(totalCents) ||
      totalCents !== expected
    ) {
      throw new Error(
        "商品價格已變更，請重新整理購物車"
      );
    }

    if (totalCents <= 0) {
      throw new Error("訂單總金額必須大於0");
    }

    limitCheckout_();

    // 確認全部資料表存在

    [
      "customers",
      "orders",
      "order_details",
      "payments",
      "checkout_info"
    ].forEach(sheet_);

    const customerId = nextId_("customers");
    const orderId = nextId_("orders");
    const paymentId = nextId_("payments");

    const firstDetailId = nextId_(
      "order_details",
      selected.length
    );

    const time = now_();
    const total = totalCents / 100;

    // 單一批次新增完整訂單

    const requests = [

      // 1. 新增顧客

      appendRequest_("customers", [[
        customerId,
        name,
        phone,
        address
      ]]),

      // 2. 新增訂單
      // staff_id 暫時留空

      appendRequest_("orders", [[
        orderId,
        customerId,
        "",
        total,
        "待處理",
        time
      ]]),

      // 3. 新增所有商品明細

      appendRequest_(
        "order_details",

        selected.map((p, index) => [
          firstDetailId + index,
          orderId,
          p.id,
          p.quantity,
          p.price
        ])
      ),

      // 4. 新增未付款紀錄

      appendRequest_("payments", [[
        paymentId,
        orderId,
        total,
        method,
        "未付款",
        "",
        "",
        time
      ]]),

      // 5. 新增結帳詳細資料

      appendRequest_("checkout_info", [[
        requestId,
        orderId,
        fulfillment,
        fee,
        note,
        requestHash,
        time
      ]])
    ];

    batch_(requests);

    return {
      success: true,
      duplicate: false,
      orderId,
      total
    };
  });
}

// ============================================
// 21. 管理員營運統計
// ============================================

function getDashboard_() {
  const data = {};

  Object.keys(SCHEMA).forEach(name => {
    data[name] = records_(name);
  });

  const sum = (rows, index) => rows.reduce(
    (total, r) =>
      total + cents_(r.values[index]),
    0
  ) / 100;

  const activeOrders = data.orders.filter(
    r => r.values[4] !== "已取消"
  );

  const activeIds = new Set(
    activeOrders.map(r => r.values[0])
  );

  const paid = data.payments.filter(
    r => r.values[4] === "已付款"
  );

  const pending = data.payments.filter(
    r =>
      r.values[4] === "未付款" &&
      activeIds.has(r.values[1])
  );

  const refunded = data.payments.filter(
    r => r.values[4] === "已退款"
  );

  const today = now_().slice(0, 10);

  const daily = [];

  // 近7日收款扣除退款的淨金流

  for (let i = 6; i >= 0; i--) {
    const date = Utilities.formatDate(
      new Date(Date.now() - i * 86400000),
      "Asia/Taipei",
      "yyyy-MM-dd"
    );

    const logs = data.payment_logs.filter(
      r => r.values[5].slice(0, 10) === date
    );

    const income = sum(
      logs.filter(r => r.values[2] === "收款"), 3
    );

    const refund = sum(
      logs.filter(r => r.values[2] === "退款"), 3
    );

    daily.push({
      date,
      income,
      refund,
      net: Math.round(
        (income - refund) * 100
      ) / 100
    });
  }

  return {
    counts: Object.fromEntries(
      Object.keys(SCHEMA).map(
        name => [name, data[name].length]
      )
    ),

    todayOrders: data.orders.filter(
      r =>
        r.values[5].slice(0, 10) === today &&
        r.values[4] !== "已取消"
    ).length,

    ordersTotal: sum(activeOrders, 3),

    paid: sum(paid, 2),
    pending: sum(pending, 2),
    refunded: sum(refunded, 2),

    receivedLogs: sum(
      data.payment_logs.filter(
        r => r.values[2] === "收款"
      ),
      3
    ),

    refundLogs: sum(
      data.payment_logs.filter(
        r => r.values[2] === "退款"
      ),
      3
    ),

    daily
  };
}

// ============================================
// 22. 唯一公開的網站 API
// ============================================

function api(action, token, payload) {
  payload = payload || {};

  // 公開功能：管理員登入

  if (action === "login") {
    return login_(
      payload.username,
      payload.password
    );
  }

  if (action === "logout") {
    return logout_(token);
  }

  if (action === "session") {
    return {
      role: isAdmin_(token)
        ? "admin"
        : "guest"
    };
  }

  // 公開功能：商品目錄

  if (action === "catalog") {
    return publicProducts_();
  }

  // 公開功能：提交結帳訂單
  // 訪客不能藉此執行任意資料表寫入

  if (action === "checkout") {
    return checkout_(payload);
  }

  // 以下全部需要管理員權限

  requireAdmin_(token);

  if (action === "table") {
    return getTable_(payload.table);
  }

  if (action === "dashboard") {
    return getDashboard_();
  }

  if (action === "export") {
    return getTable_(payload.table);
  }

  if (action === "save") {
    return locked_(() => {
      requireAdmin_(token);

      return saveRecord_(
        payload.table,
        payload.input,
        payload.id,
        payload.old
      );
    });
  }

  if (action === "delete") {
    return locked_(() => {
      requireAdmin_(token);

      return deleteRecord_(
        payload.table,
        payload.id,
        payload.old
      );
    });
  }

  if (action === "payment") {
    return locked_(() => {
      requireAdmin_(token);

      return changePayment_(
        payload.id,
        payload.operation,
        payload.old
      );
    });
  }

  throw new Error("不支援此操作");
}