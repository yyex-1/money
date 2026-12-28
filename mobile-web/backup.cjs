// Same eight keys/version as the original mini-program; stricter import checks.
const {BACKUP_KEYS} = require('../简记记账小程序_交付整理_20261227/ledger-mp/utils/backup.js');
const {STORAGE_KEYS:K,ACCOUNT_IDS,AMOUNT_MAX_CENTS:MAX} = require('../简记记账小程序_交付整理_20261227/ledger-mp/utils/constants.js');
const {parseDateParts} = require('../简记记账小程序_交付整理_20261227/ledger-mp/utils/format.js');
const UNDO_KEY = 'ledger:backup:before-restore:v1';
const MAX_BYTES = 2*1024*1024;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const integer = (value,min=0,max=MAX) => Number.isSafeInteger(value) && value>=min && value<=max;
function requireValue(ok,message) { if (!ok) throw new Error(message); }
function safeTree(value,depth=0) {
  requireValue(depth<=30,'备份层级过深');
  if (!value || typeof value !== 'object') return;
  for (const [key,child] of Object.entries(value)) {
    requireValue(!['__proto__','constructor','prototype'].includes(key),'备份含不支持的字段');
    safeTree(child,depth+1);
  }
}
function validate(snapshot) {
  requireValue(object(snapshot) && snapshot.app==='ledger-mp' && snapshot.version===1 && object(snapshot.data),'不是支持的简记备份（版本 1）');
  safeTree(snapshot);
  const data = snapshot.data;
  requireValue(Object.keys(data).every(key=>BACKUP_KEYS.includes(key)),'备份含未知数据项');
  requireValue(Array.isArray(data[K.RECORDS]) && data[K.RECORDS].length<=20000,'账单必须是数组，最多 20000 笔');
  const ids = new Set();
  for (const row of data[K.RECORDS]) {
    const parts = typeof row?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.date) && parseDateParts(row.date);
    requireValue(object(row) && typeof row.id==='string' && row.id.length>0 && row.id.length<=100 && !ids.has(row.id),'账单编号缺失或重复'); ids.add(row.id);
    requireValue(['expense','income','transfer'].includes(row.type) && integer(row.amount,1),'账单类型或金额无效');
    requireValue(parts && parts.year>=1900 && parts.month>=1 && parts.month<=12 && parts.day>=1 && parts.day<=new Date(parts.year,parts.month,0).getDate(),'账单日期无效');
    requireValue(row.note == null || (typeof row.note==='string' && row.note.length<=40),'账单备注无效');
    for (const field of ['createdAt','updatedAt']) requireValue(row[field] == null || integer(row[field],0,Number.MAX_SAFE_INTEGER),'账单时间戳无效');
    if (row.type==='transfer') requireValue(ACCOUNT_IDS.includes(row.accountFrom) && ACCOUNT_IDS.includes(row.accountTo) && row.accountFrom!==row.accountTo,'转账账户无效');
    else {
      requireValue(typeof row.categoryId==='string' && /^[\w:-]{1,100}$/.test(row.categoryId) && !['__proto__','constructor','prototype'].includes(row.categoryId),'账单分类无效');
      requireValue(!row.account || ACCOUNT_IDS.includes(row.account),'账单账户无效');
    }
  }
  if (data[K.CATEGORIES] != null) {
    requireValue(Array.isArray(data[K.CATEGORIES]) && data[K.CATEGORIES].length<=500,'分类数据无效');
    const categoryIds = new Set();
    for (const item of data[K.CATEGORIES]) {
      requireValue(object(item) && typeof item.id==='string' && /^[\w:-]{1,100}$/.test(item.id) && !['__proto__','constructor','prototype'].includes(item.id) && !categoryIds.has(item.id),'分类编号无效或重复'); categoryIds.add(item.id);
      requireValue(['expense','income'].includes(item.type) && typeof item.name==='string' && item.name.length>0 && item.name.length<=40,'分类名称或类型无效');
    }
  }
  if (data[K.BUDGET] != null) {
    const budget = data[K.BUDGET];
    requireValue(object(budget) && integer(budget.total) && (budget.categoryLimits == null || object(budget.categoryLimits)),'预算无效');
    requireValue(Object.values(budget.categoryLimits || {}).every(value=>integer(value)),'分类预算无效');
  }
  if (data[K.ACCOUNT_BASELINE] != null) {
    requireValue(object(data[K.ACCOUNT_BASELINE]),'账户基准无效');
    for (const [id,base] of Object.entries(data[K.ACCOUNT_BASELINE])) requireValue(ACCOUNT_IDS.includes(id) && object(base) && integer(base.amount,-MAX) && integer(base.at,0,Number.MAX_SAFE_INTEGER),'账户基准无效');
  }
  for (const key of [K.RECURRING,K.GOALS]) requireValue(data[key] == null || (Array.isArray(data[key]) && data[key].length<=20000),'目标或周期数据无效');
  requireValue(data[K.DRAFT] == null || object(data[K.DRAFT]),'草稿无效');
  requireValue(data[K.ACCOUNT_LAST] == null || ACCOUNT_IDS.includes(data[K.ACCOUNT_LAST]),'上次账户无效');
  return snapshot;
}
function create() {
  const data = Object.fromEntries(BACKUP_KEYS.map(key => {
    const value = wx.getStorageSync(key);
    return [key,value === '' || value == null ? null : value];
  }));
  if (data[K.RECORDS] === null) data[K.RECORDS] = [];
  const snapshot = {version:1,app:'ledger-mp',exportedAt:Date.now(),count:data[K.RECORDS].length,data};
  validate(snapshot);
  const text = JSON.stringify(snapshot,null,2);
  requireValue(new TextEncoder().encode(text).length<=MAX_BYTES,'备份超过 2 MB，请减少数据后重试');
  return snapshot;
}
function parse(text) {
  requireValue(typeof text==='string' && new TextEncoder().encode(text).length<=MAX_BYTES,'备份文件超过 2 MB');
  let value;
  try { value = JSON.parse(text.replace(/^\uFEFF/,'')); } catch { throw new Error('备份不是有效的 JSON 文件'); }
  return validate(value);
}
function restore(snapshot) {
  validate(snapshot);
  const previous = create();
  const values = Object.fromEntries(BACKUP_KEYS.map(key=>[key,snapshot.data[key] ?? null]));
  values[UNDO_KEY] = previous;
  wx.applyStorageBatch(values);
  return snapshot.data[K.RECORDS].length;
}
function previous() { const value = wx.getStorageSync(UNDO_KEY); return value ? validate(value) : null; }
module.exports = {create,parse,restore,previous,validate,MAX_BYTES,UNDO_KEY};
