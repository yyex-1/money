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
  const context = vm.createContext({ TextEncoder, window: { localStorage: storage, LedgerNativeStorage: nativeStorage } });
  context.wx = { getStorageSync: key => context.window.wx.getStorageSync(key),
    setStorageSync: (key, value) => context.window.wx.setStorageSync(key, value),
    removeStorageSync: key => context.window.wx.removeStorageSync(key),
    applyStorageBatch: values => context.window.wx.applyStorageBatch(values) };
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

test('wallet calibration preserves records; invalid precision and bounds never write',async()=>{
  const {core,data}=load();
  await core.records.create(payload(core));
  const before=data.get('ledger:records:v1');
  core.wallet.calibrate('wechat','-20.50');
  assert.equal(core.wallet.read().wechat.amount,-2050);
  assert.equal(data.get('ledger:records:v1'),before);
  const baseline=data.get('ledger:account-baseline:v1');
  for(const text of ['1.234','','100000000.00','1e3','--1']) assert.throws(()=>core.wallet.calibrate('wechat',text));
  assert.equal(data.get('ledger:account-baseline:v1'),baseline);
});

test('account balances count only new entries after calibration and honor signed amounts',()=>{
  const {core}=load();
  const rows=[{type:'expense',account:'wechat',amount:500,createdAt:100},
    {type:'expense',account:'wechat',amount:2550,createdAt:201},
    {type:'income',account:'wechat',amount:10000,createdAt:202},
    {type:'transfer',accountFrom:'wechat',accountTo:'cash',amount:1000,createdAt:203}];
  const balances=core.ledger.accountBalances(rows,{wechat:{amount:100000,at:200}});
  assert.equal(balances.find(x=>x.id==='wechat').balance,106450);
  assert.equal(balances.find(x=>x.id==='cash').balance,1000);
});

test('budget persists and uses expense only; overspend is distinct from income',async()=>{
  const {core,data}=load();
  await core.budget.save({total:2000});
  await core.records.create(payload(core));
  await core.records.create(payload(core,{type:'income',amount:10000,categoryId:'inc_salary'}));
  const next=load(data).core;
  const budget=(await next.budget.get()).data;
  const summary=next.ledger.monthSummary((await next.records.list()).data);
  const progress=next.ledger.budgetProgress(summary.expense,budget.total);
  assert.equal(progress.remainNegative,true);
  assert.equal(progress.tipText,'超支 ¥5.50');
  assert.equal(progress.barWidth,'100%');
});

test('backup round trip restores records, budget and baseline and keeps undo snapshot',async()=>{
  const {core,data}=load();core.categories.ensureSeed();
  core.wallet.calibrate('wechat','1000');await core.budget.save({total:2000});
  await core.records.create(payload(core));
  const saved=core.backup.parse(JSON.stringify(core.backup.create()));
  const id=(await core.records.list()).data[0].id;
  await core.records.remove(id);await core.budget.save({total:999});
  assert.equal(core.backup.restore(saved),1);
  const fresh=load(data).core;
  assert.equal((await fresh.records.list()).data.length,1);
  assert.equal((await fresh.budget.get()).data.total,2000);
  assert.equal(fresh.wallet.read().wechat.amount,100000);
  const previous=fresh.backup.previous();
  assert.equal(previous.data['ledger:records:v1'].length,0);
  fresh.backup.restore(previous);
  assert.equal((await fresh.records.list()).data.length,0);
  assert.equal((await fresh.budget.get()).data.total,999);
});

test('legacy six-key backup clears missing new fields rather than retaining stale baselines',()=>{
  const {core}=load();const snapshot=core.backup.create();
  delete snapshot.data['ledger:account-baseline:v1'];delete snapshot.data['ledger:account-last:v1'];
  core.wallet.calibrate('wechat','500');core.backup.restore(snapshot);
  assert.equal(Object.keys(core.wallet.read()).length,0);
});

test('invalid backup versions, IDs, money and dates are rejected before writes',async()=>{
  const {core,data}=load();await core.records.create(payload(core));
  const saved=JSON.stringify(core.backup.create());const before=JSON.stringify([...data]);
  const changes=[s=>{s.version=2;},s=>{s.data['ledger:records:v1'][0].amount=-1;},
    s=>{s.data['ledger:records:v1'][0].date='2026-02-30';},s=>{s.data['ledger:records:v1'].push(s.data['ledger:records:v1'][0]);},
    s=>{s.data['ledger:budget:v1']={total:1.5};},s=>{s.data['ledger:account-baseline:v1']={wechat:{amount:'100',at:1}};},s=>{s.data['ledger:records:v1'][0].categoryId='__proto__';}];
  for(const change of changes) {const snapshot=JSON.parse(saved);change(snapshot);assert.throws(()=>core.backup.restore(snapshot));}
  assert.throws(()=>core.backup.parse('{broken'));
  assert.throws(()=>core.backup.parse(saved.replace('"data":{','"data":{"__proto__":{},')));
  assert.equal(JSON.stringify([...data]),before);
});

test('unreadable original data cannot be silently exported as an empty backup',()=>{
  const {core}=load(new Map([['ledger:records:v1','{broken']]));
  assert.throws(()=>core.backup.create());
});

test('browser import rolls back preceding keys if a later quota write fails',()=>{
  const adapter=require('../mobile-web/storage-adapter.cjs');
  const values=new Map([['ledger:a','"original"'],['ledger:b','"before"']]);
  let calls=0;
  const wxAdapter=adapter({getItem:key=>values.get(key)??null,setItem:(key,value)=>{if(++calls===2)throw new Error('quota');values.set(key,value);},removeItem:key=>values.delete(key)});
  assert.throws(()=>wxAdapter.applyStorageBatch({'ledger:a':'new','ledger:b':'bad'}),/已回滚/);
  assert.equal(values.get('ledger:a'),'"original"');assert.equal(values.get('ledger:b'),'"before"');
});

test('native restore uses one commit; failed batch never reports success',()=>{
  const saved=new Map();let reject=false;let batches=0;
  const native={getItem:key=>saved.get(key)??'null',setItem:(key,value)=>{saved.set(key,value);return true;},removeItem:key=>{saved.delete(key);return true;},
    applyBatch:json=>{batches++;if(reject)return false;for(const [key,value]of Object.entries(JSON.parse(json))){if(value===null)saved.delete(key);else saved.set(key,value);}return true;}};
  const {core}=load(new Map(),true,native);const snapshot=core.backup.create();
  core.backup.restore(snapshot);assert.equal(batches,1);
  const before=JSON.stringify([...saved]);reject=true;
  assert.throws(()=>core.backup.restore(snapshot),/批量保存失败/);
  assert.equal(JSON.stringify([...saved]),before);
});
