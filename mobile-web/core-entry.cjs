const createStorageAdapter = require('./storage-adapter.cjs');
const nativeStorage = window.LedgerNativeStorage;
const storage = nativeStorage ? {
  getItem: key => nativeStorage.getItem(key),
  setItem(key, value) {
    if (!nativeStorage.setItem(key, value)) throw new Error('本机账单写入失败');
  },
  removeItem(key) {
    if (!nativeStorage.removeItem(key)) throw new Error('本机账单删除失败');
  },
  applyBatch(values) {
    if (!nativeStorage.applyBatch(JSON.stringify(values))) throw new Error('本机批量保存失败');
  },
} : window.localStorage;
window.LedgerStorageKind = nativeStorage ? 'android-preferences' : 'browser-localStorage';
window.wx = createStorageAdapter(storage);
window.LedgerCore = {
  records: require('../简记记账小程序_交付整理_20261227/ledger-mp/utils/record-store.js'),
  categories: require('../简记记账小程序_交付整理_20261227/ledger-mp/utils/category-store.js'),
  ledger: require('../简记记账小程序_交付整理_20261227/ledger-mp/utils/ledger.js'),
  format: require('../简记记账小程序_交付整理_20261227/ledger-mp/utils/format.js'),
  constants: require('../简记记账小程序_交付整理_20261227/ledger-mp/utils/constants.js'),
  budget: require('../简记记账小程序_交付整理_20261227/ledger-mp/utils/budget-store.js'),
  wallet: require('./wallet.cjs'),
  backup: require('./backup.cjs'),
};
