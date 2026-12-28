const {ACCOUNTS, ACCOUNT_IDS, STORAGE_KEYS, AMOUNT_MAX_CENTS} = require('../简记记账小程序_交付整理_20261227/ledger-mp/utils/constants.js');
const baseline = require('../简记记账小程序_交付整理_20261227/ledger-mp/utils/account-baseline.js');
const format = require('../简记记账小程序_交付整理_20261227/ledger-mp/utils/format.js');
function parseMoney(text, signed=false) {
  const raw = String(text).trim();
  if (!(signed ? /^-?\d+(\.\d{1,2})?$/ : /^\d+(\.\d{1,2})?$/).test(raw)) throw new Error('金额最多两位小数');
  const cents = format.toCents(raw.replace(/^-/,'')) * (raw.startsWith('-') ? -1 : 1);
  if (!Number.isSafeInteger(cents) || Math.abs(cents)>AMOUNT_MAX_CENTS) throw new Error('金额超出上限');
  return cents;
}
function read() {
  // Read once without the original helper's silent fallback on storage errors.
  const value = wx.getStorageSync(STORAGE_KEYS.ACCOUNT_BASELINE);
  if (value && (typeof value !== 'object' || Array.isArray(value))) throw new Error('账户余额数据损坏');
  return baseline.readBaselines();
}
function calibrate(id,text) {
  if (!ACCOUNT_IDS.includes(id)) throw new Error('请选择有效账户');
  const map = read();
  map[id] = {amount:parseMoney(text,true),at:Date.now()};
  const result = baseline.writeBaselines(map);
  if (!result.ok) throw new Error(result.message || '账户余额保存失败');
  return map;
}
module.exports = {read,calibrate,parseMoney,ACCOUNTS};
