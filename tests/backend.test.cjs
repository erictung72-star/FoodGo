const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const source = fs.readFileSync(path.join(__dirname, '..', 'Code.gs'), 'utf8');
const front = fs.readFileSync(path.join(__dirname, '..', 'Index.html'), 'utf8');
const serialize = x => JSON.parse(JSON.stringify(x));

function setup() {
  // Entirely local fake data. No Google API calls, credentials, or real customer records.
  const fakePassword = 'LOCAL_TEST_ONLY_' + 'x'.repeat(24);
  const props = new Map([
    ['FOODGO_SPREADSHEET_ID', 'LOCAL_MOCK_ID'],
    ['ADMIN_USERNAME', 'local_test_admin'],
    ['ADMIN_PASSWORD', fakePassword]
  ]);
  const cache = new Map();
  const state = {
    categories: [['1', '測試分類']],
    products: [
      ['1','1','測試餐點A','120','1'],
      ['2','1','測試餐點B','65','1'],
      ['3','1','暫停供應餐點','80','0']
    ],
    customers: [], delivery_staff: [], orders: [],
    order_details: [], payments: [], payment_logs: [], checkout_info: []
  };
  let batches = 0;
  const ctx = vm.createContext({
    console: { log() {} },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: k => props.get(k) ?? null,
      setProperty: (k,v) => props.set(k, String(v)),
      deleteProperty: k => props.delete(k)
    }) },
    CacheService: { getScriptCache: () => ({
      get: k => cache.get(k) ?? null,
      put: (k,v) => cache.set(k,v),
      remove: k => cache.delete(k)
    }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Utilities: {
      DigestAlgorithm: { SHA_256: 'SHA-256' }, Charset: { UTF_8: 'utf-8' },
      computeDigest: (_,v) => Array.from(crypto.createHash('sha256').update(v).digest()),
      getUuid: () => crypto.randomUUID(),
      formatDate: (_,tz,fmt) => fmt === 'yyyy-MM-dd' ? '2027-01-02' : '2027-01-02 08:00:00'
    }
  });
  vm.runInContext(source, ctx, { timeout: 1000 });
  // Substitute only external I/O and batch transport. Keep validation, auth,
  // request assembly, id generation, status transitions and calculations from Code.gs.
  ctx.records_ = (name) => {
    assert.ok(Object.hasOwn(state,name), 'known mock sheet');
    return state[name].map((values,i) => ({ row:i+2, values:[...values] }));
  };
  ctx.sheet_ = name => {
    assert.ok(Object.hasOwn(state,name), 'known mock sheet');
    return { getSheetId: () => name };
  };
  const value = cell => String(cell?.userEnteredValue?.numberValue ?? cell?.userEnteredValue?.stringValue ?? '');
  ctx.batch_ = requests => {
    if (!requests.length) return;
    batches++;
    for (const request of requests) {
      if (request.appendCells) {
        const r = request.appendCells;
        state[r.sheetId].push(...r.rows.map(row => row.values.map(value)));
      } else if (request.updateCells) {
        const r = request.updateCells;
        const target = state[r.start.sheetId][r.start.rowIndex-1];
        const values = r.rows[0].values.map(value);
        values.forEach((v,i) => {target[r.start.columnIndex+i]=v;});
      } else if (request.deleteDimension) {
        const r = request.deleteDimension.range;
        state[r.sheetId].splice(r.startIndex-1,r.endIndex-r.startIndex);
      } else throw Error('Unexpected mock request');
    }
  };
  const call = (action, token='', payload={}) => ctx.api(action, token, payload);
  const login = () => call('login','',{username:'local_test_admin',password:fakePassword}).token;
  const payload = (overrides={}) => ({
    requestId:'11111111111111111111111111111111', name:'測試顧客',
    phone:'0900000000', fulfillment:'外送', address:'測試地址',
    method:'現金', note:'', items:[{id:'1',quantity:1},{id:'2',quantity:2}],
    expectedCents:28000, ...overrides
  });
  return { call, login, payload, state, ctx, get batches() {return batches;} };
}

test('兩個來源的 JavaScript 皆可解析；前端設定 30 種照片', () => {
  new vm.Script(source);
  const script = front.match(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/i)[1];
  new vm.Script(script);
  const map = front.split('const FOOD_PHOTOS = {')[1].split('};')[0];
  assert.equal((map.match(/^\s*"[^"]+":\s*\[/gm)||[]).length,30);
});
test('訪客商品目錄僅含公開欄位、未授權管理 API 被拒絕', () => {
  const t=setup();
  assert.deepEqual(serialize(t.call('catalog').headers),['product_id','name','price','available']);
  for (const action of ['table','dashboard','export','save','delete','payment']) {
    assert.throws(()=>t.call(action),/AUTH_REQUIRED/);
  }
});
test('管理員登入、權杖驗證及登出', () => {
  const t=setup();
  assert.throws(()=>t.call('login','',{username:'local_test_admin',password:'wrong'}),/帳號或密碼錯誤/);
  const token=t.login();
  assert.equal(t.call('session',token).role,'admin');
  assert.equal(t.call('table',token,{table:'products'}).rows.length,3);
  t.call('logout',token);
  assert.equal(t.call('session',token).role,'guest');
  assert.throws(()=>t.call('dashboard',token),/AUTH_REQUIRED/);
});
test('外送結帳以 120 + 65×2 + 30 = NT$280 寫入五表，重送不新增', () => {
  const t=setup();
  const p=t.payload();
  const r=t.call('checkout','',p);
  assert.equal(r.total,280);
  assert.equal(r.duplicate,false);
  assert.equal(t.batches,1);
  assert.deepEqual(['customers','orders','order_details','payments','checkout_info'].map(k=>t.state[k].length),[1,1,2,1,1]);
  assert.equal(t.state.payments[0][4],'未付款');
  assert.equal(t.state.checkout_info[0][3],'30');
  assert.equal(t.call('checkout','',p).duplicate,true);
  assert.equal(t.batches,1);
  assert.throws(()=>t.call('checkout','',{...p,note:'changed'}),/不同內容/);
});
test('自取免外送費、錯誤金額／停供餐點／非法數量不寫入', () => {
  const t=setup();
  assert.throws(()=>t.call('checkout','',t.payload({expectedCents:1})),/商品價格已變更/);
  assert.throws(()=>t.call('checkout','',t.payload({items:[{id:'3',quantity:1}],expectedCents:11000})),/暫停供應/);
  assert.throws(()=>t.call('checkout','',t.payload({items:[{id:'1',quantity:0}]})),/商品數量或編號/);
  assert.equal(t.batches,0);
  assert.equal(t.call('checkout','',t.payload({fulfillment:'自行取餐',expectedCents:25000})).total,250);
  assert.equal(t.state.checkout_info[0][3],'0');
});
test('管理員模擬收款與退款同步更新付款狀態及金流紀錄', () => {
  const t=setup();
  t.call('checkout','',t.payload());
  const token=t.login();
  const pay=operation=>t.call('payment',token,{id:t.state.payments[0][0],operation,old:[...t.state.payments[0]]});
  pay('收款');
  assert.equal(t.state.payments[0][4],'已付款');
  assert.equal(t.state.payment_logs[0][2],'收款');
  assert.throws(()=>pay('收款'),/不允許此付款狀態轉換/);
  pay('退款');
  assert.equal(t.state.payments[0][4],'已退款');
  assert.equal(t.state.payment_logs[1][2],'退款');
});
