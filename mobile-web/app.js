/* Mobile UI. Calculation, validation and CRUD use the original stores. */
(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const $$ = selector => Array.from(document.querySelectorAll(selector));
  const { records: store, categories: categoryStore, ledger, format, constants } = window.LedgerCore;
  let activePage = 'home';
  let selectedType = 'expense';
  let selectedMonth = format.currentMonth();
  let records = [];
  let categories = [];
  let editingId = '';
  let detailId = '';
  let busy = false;
  let statusTimer;
  let refreshGeneration = 0;
  const money = cents => (cents < 0 ? '-¥' : '¥') + format.formatAmount(cents);
  const escapeHtml = value => String(value).replace(/[&<>'"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[char]));
  const categoryName = id => categories.find(item => item.id === id)?.name || '未分类';

  function notify(message) {
    clearTimeout(statusTimer);
    $('#status-message').textContent = message;
    $('#status-message').hidden = false;
    statusTimer = setTimeout(() => { $('#status-message').hidden = true; }, 4000);
  }

  async function refresh() {
    const generation = ++refreshGeneration;
    const [recordResult, categoryResult] = await Promise.all([store.list(), categoryStore.list({ includeHidden: true })]);
    if (generation !== refreshGeneration) return false;
    if (recordResult.error || categoryResult.error) {
      window.LedgerReadError = {records:recordResult.error,categories:categoryResult.error};
      console.error('Ledger read failed', JSON.stringify(window.LedgerReadError));
      notify('账单读取失败，请检查本机存储后重试');
      return false;
    }
    records = recordResult.data;
    categories = categoryResult.data;
    render();
    return true;
  }

  function render() {
    const monthRecords = records.filter(item => item.date.slice(0, 7) === selectedMonth);
    const summary = ledger.monthSummary(monthRecords);
    $('#month-label').textContent = format.monthLabel(selectedMonth);
    $('#next-month').disabled = selectedMonth >= format.currentMonth();
    $('#expense-total').textContent = money(summary.expense);
    $('#income-total').textContent = money(summary.income);
    $('#balance-total').textContent = money(summary.balance);
    $('#record-count').textContent = String(monthRecords.length);
    $('#all-count').textContent = String(records.length);
    $('#stats-balance').textContent = money(summary.balance);
    $('#stats-month').textContent = format.monthLabel(selectedMonth);
    const accountName = id => constants.ACCOUNTS.find(item => item.id === id)?.name || '';
    $('#record-list').innerHTML = monthRecords.map(item => {
      const isTransfer = item.type === 'transfer';
      const name = isTransfer ? `${accountName(item.accountFrom)} → ${accountName(item.accountTo)}` : categoryName(item.categoryId);
      const prefix = item.type === 'income' ? '+' : isTransfer ? '' : '-';
      return `<button class="record-row" data-record-id="${escapeHtml(item.id)}" aria-label="查看账单：${escapeHtml(item.note || name)} ${prefix}${money(item.amount)}"><span class="record-icon">${isTransfer ? '转' : item.type === 'income' ? '入' : '出'}</span><span class="record-main"><strong>${escapeHtml(item.note || name)}</strong><span>${escapeHtml(name)} · ${escapeHtml(item.date)}</span></span><strong class="record-amount ${item.type}">${prefix}${money(item.amount)}</strong></button>`;
    }).join('');
    $('#empty-state').hidden = monthRecords.length > 0;
    const totals = Object.values(monthRecords.filter(item => item.type === 'expense').reduce((map, item) => {
      const key = item.categoryId;
      if (!map[key]) map[key] = { name: categoryName(key), amount: 0 };
      map[key].amount += item.amount;
      return map;
    }, {})).sort((a, b) => b.amount - a.amount);
    const max = totals[0]?.amount || 1;
    $('#category-chart').innerHTML = totals.slice(0, 6).map(item => `<div class="bar" style="height:${Math.max(4, Math.round(item.amount / max * 100))}%"><span>${escapeHtml(item.name)}</span></div>`).join('');
    $('#category-chart').hidden = totals.length === 0;
    $('#category-list').innerHTML = totals.length ? totals.map(item => `<div class="category-item"><span>${escapeHtml(item.name)} · ${(item.amount / (summary.expense || 1) * 100).toFixed(1)}%</span><strong>${money(item.amount)}</strong></div>`).join('') : '<div class="empty-state">所选月份还没有支出</div>';
  }

  function showPage(page) {
    activePage = page;
    $$('.page').forEach(item => item.classList.toggle('page-active', item.dataset.page === page));
    $$('.tabbar button').forEach(item => {
      item.classList.toggle('active', item.dataset.nav === page);
      if (item.dataset.nav === page) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    });
    $('#page-title').textContent = page === 'home' ? '明细' : page === 'stats' ? '统计' : page === 'mine' ? '我的' : editingId ? '编辑账单' : '记一笔';
    $('#quick-add').hidden = page === 'add';
    window.scrollTo(0, 0);
  }

  function renderFormCategories(selectedId) {
    const filtered = categories.filter(item => item.type === selectedType && (!item.hidden || item.id === selectedId));
    $('#category').innerHTML = filtered.map(item => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}</option>`).join('');
    if (selectedId && filtered.some(item => item.id === selectedId)) $('#category').value = selectedId;
    $$('#type-switch button').forEach(item => {
      item.classList.toggle('selected', item.dataset.type === selectedType);
      item.setAttribute('aria-pressed', String(item.dataset.type === selectedType));
    });
  }

  function openForm(record) {
    editingId = record?.id || '';
    selectedType = record?.type === 'income' ? 'income' : 'expense';
    $('#amount').value = record ? format.formatAmountPlain(record.amount) : '';
    $('#date').value = record?.date || format.currentDate();
    $('#date').max = format.currentDate();
    $('#note').value = record?.note || '';
    $('#form-error').textContent = '';
    $('#save-record').textContent = editingId ? '保存修改' : '保存这笔';
    renderFormCategories(record?.categoryId);
    $('#account').innerHTML = constants.ACCOUNTS.map(item => `<option value="${item.id}">${item.name}</option>`).join('');
    $('#account').value = record?.account || 'wechat';
    showPage('add');
  }

  async function saveRecord() {
    if (busy) return;
    const raw = $('#amount').value.trim();
    if (!/^\d+(\.\d{1,2})?$/.test(raw)) {
      $('#form-error').textContent = '请输入大于 0 且最多两位小数的金额';
      return;
    }
    const date = $('#date').value;
    if (!date || date > format.currentDate()) {
      $('#form-error').textContent = '请选择有效日期，不能记未来的账';
      return;
    }
    const payload = { type: selectedType, amount: format.toCents(raw), categoryId: $('#category').value,
      account: $('#account').value, note: $('#note').value.trim(), date };
    busy = true;
    $('#save-record').disabled = true;
    try {
      const result = editingId ? await store.update(editingId, payload) : await store.create(payload);
      if (result.error) { $('#form-error').textContent = result.error.message; return; }
      selectedMonth = date.slice(0, 7);
      editingId = '';
      await refresh();
      showPage('home');
      notify('账单已保存');
    } catch {
      $('#form-error').textContent = '保存失败，账单尚未写入，请重试';
    } finally {
      busy = false;
      $('#save-record').disabled = false;
    }
  }

  function openDetail(id) {
    const record = records.find(item => item.id === id);
    if (!record) return;
    detailId = id;
    $('#record-detail').textContent = `${record.date} · ${record.note || categoryName(record.categoryId)} · ${record.type === 'income' ? '+' : record.type === 'transfer' ? '' : '-'}${money(record.amount)}`;
    $('#edit-record').hidden = record.type === 'transfer';
    $('#action-error').textContent = '';
    $('#record-actions').showModal();
  }

  $$('.tabbar button').forEach(button => button.addEventListener('click', () => { showPage(button.dataset.nav); refresh(); }));
  $('#quick-add').addEventListener('click', () => openForm());
  $('#save-record').addEventListener('click', saveRecord);
  $('#cancel-edit').addEventListener('click', () => showPage('home'));
  $('#type-switch').addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    selectedType = button.dataset.type;
    renderFormCategories();
    $('#form-error').textContent = '';
  });
  $('#prev-month').addEventListener('click', () => { selectedMonth = format.shiftMonth(selectedMonth, -1); render(); });
  $('#next-month').addEventListener('click', () => {
    if (selectedMonth < format.currentMonth()) selectedMonth = format.shiftMonth(selectedMonth, 1);
    render();
  });
  $('#record-list').addEventListener('click', event => {
    const row = event.target.closest('[data-record-id]');
    if (row) openDetail(row.dataset.recordId);
  });
  $('#close-actions').addEventListener('click', () => $('#record-actions').close());
  $('#edit-record').addEventListener('click', () => {
    const record = records.find(item => item.id === detailId);
    $('#record-actions').close();
    if (record) openForm(record);
  });
  $('#delete-record').addEventListener('click', () => { $('#record-actions').close(); $('#confirm-delete').showModal(); });
  $('#cancel-delete').addEventListener('click', () => $('#confirm-delete').close());
  $('#confirm-delete-button').addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    try {
      const result = await store.remove(detailId);
      $('#confirm-delete').close();
      if (result.error) { notify(result.error.message); return; }
      detailId = '';
      await refresh();
      notify('账单已删除');
    } finally { busy = false; }
  });
  function onBack() {
    if ($('#confirm-delete').open) { $('#confirm-delete').close(); return; }
    if ($('#record-actions').open) { $('#record-actions').close(); return; }
    if (activePage !== 'home') { showPage('home'); return; }
    if (nativeApp) nativeApp.minimizeApp().catch(() => {});
  }
  const nativeApp = window.Capacitor?.isNativePlatform() ? window.Capacitor.registerPlugin('App') : null;
  if (nativeApp) nativeApp.addListener('backButton', onBack).catch(() => notify('系统返回键初始化失败，可使用页面导航'));
  const seeded = categoryStore.ensureSeed();
  if (seeded.error) notify('本机存储不可用，账单保存功能暂不可用');
  refresh();
})();
