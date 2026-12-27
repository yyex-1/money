const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const bundle = fs.readFileSync(path.resolve(__dirname, '../dist/core.bundle.js'), 'utf8');

function load(data = new Map(), failWrites = false, nativeStorage = null) {
  const storage = {
    getItem: key => data.has(key) ? data.get(key) : null,
    setItem: (key, value) => { if (failWrites) throw new Error('QuotaExceededError'); data.set(key, value); },
    removeItem: key => data.delete(key),
  };
  const context = vm.createContext({ window: { localStorage: storage, LedgerNativeStorage: nativeStorage } });
  context.wx = { getStorageSync: key => context.window.wx.getStorageSync(key),
    setStorageSync: (key, value) => context.window.wx.setStorageSync(key, value),
    removeStorageSync: key => context.window.wx.removeStorageSync(key) };
  vm.runInContext(bundle, context);
  return { core: context.window.LedgerCore, data };
}
const payload = (core, patch = {}) => ({ type: 'expense', amount: 2550,
  categoryId: 'exp_food', account: 'wechat', date: core.format.currentDate(), note: '午饭', ...patch });

test('original stores: create -> reload storage -> edit -> delete', async () => {
  const first = load();
  assert.equal(first.core.categories.ensureSeed().error, null);
  const created = await first.core.records.create(payload(first.core));
  assert.equal(created.error, null);
  const second = load(first.data);
  const reread = await second.core.records.list();
  assert.equal(reread.data.length, 1);
  assert.equal(reread.data[0].amount, 2550);
  const updated = await second.core.records.update(created.data.id, payload(second.core, { amount: 3000, note: '修改午饭' }));
  assert.equal(updated.error, null);
  assert.equal(updated.data.amount, 3000);
  assert.equal(updated.data.id, created.data.id);
  assert.equal(updated.data.createdAt, created.data.createdAt);
  assert.equal((await second.core.records.remove(created.data.id)).error, null);
  assert.equal((await second.core.records.list()).data.length, 0);
});

test('integer cents and original monthly summary preserve negative balance', async () => {
  const { core } = load();
  await core.records.create(payload(core, { amount: core.format.toCents('0.10') }));
  await core.records.create(payload(core, { amount: core.format.toCents('0.20') }));
  const summary = core.ledger.monthSummary((await core.records.list()).data);
  assert.equal(summary.expense, 30);
  assert.equal(summary.balance, -30);
  assert.equal(core.format.formatAmount(summary.expense), '0.30');
});

test('zero, excessive amount and impossible date do not write records', async () => {
  const { core } = load();
  for (const patch of [{ amount: 0 }, { amount: -1 }, { amount: 10000000000 }, { date: '2026-02-30' }]) {
    assert.ok((await core.records.create(payload(core, patch))).error);
  }
  assert.equal((await core.records.list()).data.length, 0);
});

test('storage quota failure is returned, never reported as successful save', async () => {
  const { core, data } = load(new Map(), true);
  const result = await core.records.create(payload(core));
  assert.ok(result.error);
  assert.equal(result.data, null);
  assert.equal(data.size, 0);
});

test('malformed existing JSON is reported and is not overwritten by record writes', async () => {
  const data = new Map([['ledger:records:v1', '{broken']]);
  const { core } = load(data);
  assert.ok((await core.records.list()).error);
  assert.ok((await core.records.create(payload(core))).error);
  assert.equal(data.get('ledger:records:v1'), '{broken');
});

test('income and expense use separate original category lists; month shift crosses years', async () => {
  const { core } = load();
  core.categories.ensureSeed();
  const expenses = (await core.categories.list({ type: 'expense' })).data;
  const income = (await core.categories.list({ type: 'income' })).data;
  assert.ok(expenses.some(item => item.id === 'exp_food'));
  assert.ok(income.some(item => item.id === 'inc_salary'));
  assert.ok(income.every(item => item.type === 'income'));
  assert.equal(core.format.shiftMonth('2026-12', 1), '2027-01');
  assert.equal(core.format.shiftMonth('2027-01', -1), '2026-12');
});

test('native storage is used across fresh contexts without browser storage', async () => {
  const durableData = new Map();
  const native = {getItem:key=>durableData.get(key) ?? null,
    setItem:(key,value)=>{durableData.set(key,value);return true;},
    removeItem:key=>{durableData.delete(key);return true;}};
  const first = load(new Map(), true, native);
  assert.equal((await first.core.records.create(payload(first.core))).error, null);
  assert.equal(first.data.size, 0);
  const second = load(new Map(), true, native);
  const result = await second.core.records.list();
  assert.equal(result.error, null);
  assert.equal(result.data.length, 1);
  assert.equal(result.data[0].amount, 2550);
});

test('native disk commit failure is returned as a failed save', async () => {
  const native = {getItem:()=>null,setItem:()=>false,removeItem:()=>false};
  const {core,data} = load(new Map(), false, native);
  const result = await core.records.create(payload(core));
  assert.ok(result.error);
  assert.equal(result.data, null);
  assert.equal(data.size, 0);
});
