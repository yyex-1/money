/* Mobile UI. Calculation, validation and CRUD use the original stores. */
(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const $$ = selector => Array.from(document.querySelectorAll(selector));
  const { records: store, categories: categoryStore, ledger, format, constants, budget:budgetStore, wallet, backup } = window.LedgerCore;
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
  let budget = {total:0};
  let baselines = {};
  let pendingRestore = null;
  let initialForm = '';
  let pendingLeave = null;
  function formState() {
    return JSON.stringify([selectedType,...['amount','category','account','date','note'].map(id=>$('#'+id).value)]);
  }
  function hasUnsavedRecord() { return activePage==='add' && initialForm!==formState(); }
  function requestLeave(action) {
    if (!hasUnsavedRecord()) { action();return; }
    if ($('#discard-dialog').open) return;
    pendingLeave=action;
    document.activeElement?.blur();
    $('#discard-dialog').showModal();
  }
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
    const [recordResult, categoryResult, budgetResult] = await Promise.all([store.list(), categoryStore.list({ includeHidden: true }),budgetStore.get()]);
    if (generation !== refreshGeneration) return false;
    if (recordResult.error || categoryResult.error || budgetResult.error) {
      window.LedgerReadError = {records:recordResult.error,categories:categoryResult.error,budget:budgetResult.error};
      console.error('Ledger read failed', JSON.stringify(window.LedgerReadError));
      notify('账单读取失败，请检查本机存储后重试');
      return false;
    }
    records = recordResult.data;
    categories = categoryResult.data;
    budget = budgetResult.data;
    try { baselines = wallet.read(); }
    catch(error) { notify(error.message); return false; }
    try { $('#undo-restore').hidden = !backup.previous(); }
    catch { $('#undo-restore').hidden = true; }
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
    const currentExpense = ledger.monthSummary(records.filter(item=>item.date.slice(0,7)===format.currentMonth())).expense;
    const progress = ledger.budgetProgress(currentExpense,budget.total);
    $('#home-budget').hidden = selectedMonth !== format.currentMonth();
    $('#home-budget-label').textContent = progress.hasBudget ? progress.percentText : '去设置';
    $('#home-budget-tip').textContent = progress.hasBudget ? progress.tipText : '设置预算，让每一笔更有数';
    $('#budget-percent').textContent = progress.hasBudget ? progress.percentText : '未设置';
    $('#budget-remaining').textContent = progress.hasBudget ? progress.tipText : '尚未设置预算';
    $('#budget-used').textContent = `本月已支出 ${money(currentExpense)}${progress.hasBudget ? ' / 预算 '+money(budget.total) : ''}`;
    for (const id of ['home-budget','budget-detail']) $('#'+id).classList.toggle('over',progress.remainNegative);
    for (const id of ['home-budget-bar','budget-bar']) $('#'+id).style.width = progress.barWidth;
    const balances = ledger.accountBalances(records,baselines);
    $('#wallet-total').textContent = money(balances.reduce((sum,item)=>sum+item.balance,0));
    $('#wallet-list').innerHTML = balances.map(item=>`<div class="account-card" data-account-id="${item.id}"><span>${item.name}</span><strong class="${item.negative?'expense':''}">${money(item.balance)}</strong><small>${item.hasBaseline ? '已校准 · 仅累计校准后新记的账单' : '未校准 · 从 0 累计全部账单'}</small></div>`).join('');
  }

  function showPage(page) {
    activePage = page;
    $$('.page').forEach(item => item.classList.toggle('page-active', item.dataset.page === page));
    $$('.tabbar button').forEach(item => {
      const tab = ['wallet','budget','backup'].includes(page) ? 'mine' : page;
      item.classList.toggle('active', item.dataset.nav === tab);
      if (item.dataset.nav === tab) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    });
    $('#page-title').textContent = ({home:'明细',stats:'统计',mine:'我的',wallet:'账户余额',budget:'当月预算',backup:'备份与恢复'})[page] || (editingId ? '编辑账单' : '记一笔');
    $('#quick-add').hidden = !['home','stats','mine'].includes(page);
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
    initialForm = formState();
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

  $$('.tabbar button').forEach(button => button.addEventListener('click', () => requestLeave(() => { showPage(button.dataset.nav); refresh(); })));
  $('#quick-add').addEventListener('click', () => openForm());
  $('#save-record').addEventListener('click', saveRecord);
  $('#cancel-edit').addEventListener('click', () => requestLeave(() => showPage('home')));
  $('#keep-editing').addEventListener('click',()=>{ pendingLeave=null;$('#discard-dialog').close(); });
  $('#discard-changes').addEventListener('click',()=>{
    const action=pendingLeave;pendingLeave=null;$('#discard-dialog').close();editingId='';
    if(action) action();
  });
  $('#discard-dialog').addEventListener('cancel',()=>{pendingLeave=null;});
  window.addEventListener('beforeunload',event=>{if(hasUnsavedRecord()){event.preventDefault();event.returnValue='';}});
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
    if ($('#discard-dialog').open) { pendingLeave=null;$('#discard-dialog').close();return; }
    if ($('#restore-dialog').open) { $('#restore-dialog').close(); pendingRestore=null; return; }
    if ($('#confirm-delete').open) { $('#confirm-delete').close(); return; }
    if ($('#record-actions').open) { $('#record-actions').close(); return; }
    if (['wallet','budget','backup'].includes(activePage)) { showPage('mine'); return; }
    if (activePage !== 'home') { requestLeave(()=>showPage('home')); return; }
    if (nativeApp) nativeApp.minimizeApp().catch(() => {});
  }
  const nativeApp = window.Capacitor?.isNativePlatform() ? window.Capacitor.registerPlugin('App') : null;
  const nativeFiles = window.Capacitor?.isNativePlatform() ? window.Capacitor.registerPlugin('LedgerFiles') : null;
  $('#baseline-account').innerHTML = constants.ACCOUNTS.map(item=>`<option value="${item.id}">${item.name}</option>`).join('');
  $('#baseline-account').value = 'wechat';
  function openBudget() {
    $('#budget-amount').value = budget.total ? format.formatAmountPlain(budget.total) : '';
    $('#budget-error').textContent = '';
    showPage('budget');
  }
  $('#open-wallet').addEventListener('click',()=>{ showPage('wallet');refresh(); });
  $('#open-budget').addEventListener('click',openBudget);
  $('#home-budget').addEventListener('click',openBudget);
  $('#open-backup').addEventListener('click',()=>{ showPage('backup');refresh(); });
  $('#save-baseline').addEventListener('click',async()=>{
    if (busy) return;
    busy=true;
    try {
      wallet.calibrate($('#baseline-account').value,$('#baseline-amount').value);
      $('#baseline-error').textContent='';$('#baseline-amount').value='';
      await refresh();notify('当前余额已校准，历史账单保持原样');
    } catch(error) { $('#baseline-error').textContent=error.message; }
    finally { busy=false; }
  });
  async function saveBudget(clear=false) {
    if(busy) return;busy=true;
    try {
      const total=clear ? 0 : wallet.parseMoney($('#budget-amount').value);
      const result=await budgetStore.save({total});
      if(result.error) throw new Error(result.error.message);
      $('#budget-error').textContent='';$('#budget-amount').value=total ? format.formatAmountPlain(total):'';
      await refresh();notify(total ? '当月预算已保存' : '预算已取消');
    } catch(error) { $('#budget-error').textContent=error.message; }
    finally { busy=false; }
  }
  $('#save-budget').addEventListener('click',()=>saveBudget());
  $('#clear-budget').addEventListener('click',()=>saveBudget(true));
  const backupError=error=>{ $('#backup-error').textContent=error.message || '备份操作失败'; };
  function generateBackup() {
    const text=JSON.stringify(backup.create(),null,2);
    $('#backup-text').value=text;$('#backup-error').textContent='';
    $('#backup-source').textContent='已生成当前账本备份，可保存为文件。';
    return text;
  }
  $('#generate-backup').addEventListener('click',()=>{ try { generateBackup(); } catch(error) { backupError(error); } });
  $('#export-backup').addEventListener('click',async()=>{
    try {
      const text=generateBackup();
      if(nativeFiles) {
        const result=await nativeFiles.save({content:text});
        notify(result.cancelled ? '已取消导出' : '备份文件已保存');
      } else {
        const url=URL.createObjectURL(new Blob([text],{type:'application/json;charset=utf-8'}));
        const link=document.createElement('a');link.href=url;link.download=`简记备份-${format.currentDate()}.json`;link.click();
        setTimeout(()=>URL.revokeObjectURL(url),1000);notify('已开始下载备份文件');
      }
    } catch(error) { backupError(error); }
  });
  function acceptBackupText(text,name) {
    $('#backup-text').value='';
    $('#backup-source').textContent='正在检查所选备份文件';
    backup.parse(text);
    $('#backup-text').value=text;$('#backup-error').textContent='';
    $('#backup-source').textContent=`已读取 ${name}，请检查并预览恢复。`;
  }
  function clearBackupCandidate() {
    $('#backup-text').value='';pendingRestore=null;
    $('#backup-source').textContent='请选择备份文件，或粘贴备份内容。';
    $('#backup-error').textContent='';
  }
  $('#pick-backup').addEventListener('click',async()=>{
    clearBackupCandidate();
    try {
      if(nativeFiles) {
        const result=await nativeFiles.open();
        if(result.cancelled) { notify('已取消选择文件');return; }
        acceptBackupText(result.content,'备份文件');
      } else { $('#backup-file').value='';$('#backup-file').click(); }
    } catch(error) { backupError(error); }
  });
  $('#backup-file').addEventListener('change',async()=>{
    clearBackupCandidate();
    try {
      const file=$('#backup-file').files[0];if(!file) return;
      if(file.size>backup.MAX_BYTES) throw new Error('备份文件超过 2 MB');
      acceptBackupText(await file.text(),file.name);
    } catch(error) { backupError(error); }
  });
  function review(snapshot) {
    pendingRestore=backup.parse(JSON.stringify(snapshot));
    const count=pendingRestore.data[constants.STORAGE_KEYS.RECORDS].length;
    $('#restore-preview').textContent=`将恢复 ${count} 笔账单，同时替换分类、预算、账户校准等数据。当前账本有 ${records.length} 笔账单。旧版备份中缺失的数据项会被清空。`;
    $('#backup-error').textContent='';$('#restore-dialog').showModal();
  }
  $('#review-backup').addEventListener('click',()=>{ try { review(backup.parse($('#backup-text').value)); } catch(error) { backupError(error); } });
  $('#undo-restore').addEventListener('click',()=>{ try { const previous=backup.previous();if(!previous) throw new Error('没有恢复前快照');review(previous); } catch(error) { backupError(error); } });
  $('#cancel-restore').addEventListener('click',()=>{ pendingRestore=null;$('#restore-dialog').close(); });
  $('#confirm-restore').addEventListener('click',async()=>{
    if(busy || !pendingRestore) return;busy=true;
    try {
      const count=backup.restore(pendingRestore);pendingRestore=null;
      $('#restore-dialog').close();$('#backup-error').textContent='';
      const result=categoryStore.ensureSeed();if(result.error) throw new Error(result.error.message);
      await refresh();notify(`已恢复 ${count} 笔账单，已保留恢复前快照`);
    } catch(error) { $('#restore-dialog').close();backupError(error); }
    finally {busy=false;}
  });
  if (nativeApp) nativeApp.addListener('backButton', onBack).catch(() => notify('系统返回键初始化失败，可使用页面导航'));
  const seeded = categoryStore.ensureSeed();
  if (seeded.error) notify('本机存储不可用，账单保存功能暂不可用');
  refresh();
})();
