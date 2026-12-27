const createStorageAdapter = require('./storage-adapter.cjs');
window.wx = createStorageAdapter(window.localStorage);
window.LedgerCore = {
  records: require('../简记记账小程序_交付整理_20261227/ledger-mp/utils/record-store.js'),
  categories: require('../简记记账小程序_交付整理_20261227/ledger-mp/utils/category-store.js'),
  ledger: require('../简记记账小程序_交付整理_20261227/ledger-mp/utils/ledger.js'),
  format: require('../简记记账小程序_交付整理_20261227/ledger-mp/utils/format.js'),
  constants: require('../简记记账小程序_交付整理_20261227/ledger-mp/utils/constants.js'),
};
