async (page) => {
  const context=await page.context().browser().newContext({viewport:{width:390,height:844},acceptDownloads:true});
  const p=await context.newPage();
  const root='C:/Users/yyex1/Desktop/记账apk';
  const screens=root+'/作业材料/截图/第三轮/回归/';
  const results=[];const errors=[];
  p.on('pageerror',error=>errors.push(error.message));
  const check=(name,value)=>{if(!value)throw new Error(name);results.push({name,passed:true});};
  const click=selector=>p.locator(selector).click();
  const text=selector=>p.locator(selector).innerText();
  const go=async name=>{await click('[data-nav=mine]');await click('#open-'+name);};
  const screenshot=filename=>p.screenshot({path:screens+filename,fullPage:true});
  async function add(type,amount,note){await click('[data-nav=home]');await click('#quick-add');await click('[data-type='+type+']');await p.locator('#amount').fill(amount);await p.locator('#note').fill(note);await click('#save-record');await p.waitForSelector('[data-page=home].page-active');}
  try {
    await p.goto('http://127.0.0.1:4174');await p.waitForSelector('#month-label:not(:empty)');
    check('fresh ledger has no demo data',await text('#record-count')==='0');
    await go('wallet');check('four accounts initially zero',await p.locator('.account-card').count()===4 && await text('#wallet-total')==='¥0.00');
    await p.locator('#baseline-amount').fill('1000');await click('#save-baseline');
    await p.waitForFunction(()=>document.querySelector('[data-account-id=wechat] strong').textContent==='¥1,000.00');
    check('calibration does not create fictitious income',await p.evaluate(()=>!window.wx.getStorageSync('ledger:records:v1')?.length));
    await p.locator('#baseline-amount').fill('1.234');await click('#save-baseline');
    check('three-decimal calibration rejected',(await text('#baseline-error')).includes('两位'));
    await add('expense','25.50','午饭');
    await go('wallet');check('new expense reduces calibrated wallet',await text('[data-account-id=wechat] strong')==='¥974.50');
    await p.locator('#baseline-account').selectOption('cash');await p.locator('#baseline-amount').fill('-20');await click('#save-baseline');
    await p.waitForFunction(()=>document.querySelector('#wallet-total').textContent==='¥954.50');
    check('negative account and total balance',await text('[data-account-id=cash] strong')==='-¥20.00');await screenshot('01-wallet.png');
    await go('budget');await p.locator('#budget-amount').fill('20');await click('#save-budget');
    await p.waitForFunction(()=>document.querySelector('#budget-remaining').textContent==='超支 ¥5.50');
    check('budget expense overspend and capped progress',await p.locator('#budget-detail').getAttribute('class').then(x=>x.includes('over')) && await text('#budget-percent')==='127.5%');
    await screenshot('02-budget-over.png');
    await click('[data-nav=home]');check('home shows current budget',(await text('#home-budget-tip')).includes('超支'));
    await click('#prev-month');check('historical month hides current budget',await p.locator('#home-budget').isHidden());
    await click('#next-month');check('return to current month shows budget',await p.locator('#home-budget').isVisible());
    await go('backup');const downloadWait=p.waitForEvent('download');await click('#export-backup');const download=await downloadWait;
    const backupPath=root+'/作业材料/测试记录/第三轮/browser-export.json';await download.saveAs(backupPath);
    const saved=await p.locator('#backup-text').inputValue();const snapshot=JSON.parse(saved);
    check('backup includes all eight original keys',Object.keys(snapshot.data).length===8 && snapshot.data['ledger:records:v1'].length===1 && snapshot.data['ledger:budget:v1'].total===2000);
    check('export provides actual JSON download',download.suggestedFilename().endsWith('.json'));
    await add('income','100','兼职收入');check('income does not consume budget',(await text('#home-budget-tip'))==='超支 ¥5.50');
    await go('backup');await p.locator('#backup-file').setInputFiles(backupPath);
    await p.waitForFunction(()=>document.querySelector('#backup-source').textContent.includes('已读取'));
    check('file input reads exported backup',(await text('#backup-source')).includes('browser-export.json'));
    await click('#review-backup');check('restore preview shows incoming and current counts',(await text('#restore-preview')).includes('恢复 1 笔') && (await text('#restore-preview')).includes('有 2 笔'));
    await screenshot('03-restore-preview.png');await click('#cancel-restore');
    check('cancel restore preserves records',await p.evaluate(()=>window.wx.getStorageSync('ledger:records:v1').length===2));
    await click('#review-backup');await click('#confirm-restore');await p.waitForFunction(()=>window.wx.getStorageSync('ledger:records:v1').length===1);
    check('confirmed restore replaces rather than duplicates',await p.evaluate(()=>window.wx.getStorageSync('ledger:records:v1')[0].note==='午饭'));
    await click('#undo-restore');await click('#confirm-restore');await p.waitForFunction(()=>window.wx.getStorageSync('ledger:records:v1').length===2);
    check('automatic pre-restore snapshot can be restored',await p.evaluate(()=>window.wx.getStorageSync('ledger:records:v1').some(x=>x.type==='income')));
    await p.locator('#backup-file').setInputFiles(root+'/tests/fixtures/invalid-backup.json');
    await p.waitForFunction(()=>document.querySelector('#backup-error').textContent.includes('JSON'));
    check('invalid selected file clears the previous restore candidate',await p.locator('#backup-text').inputValue()==='');
    await p.locator('summary').click();await p.locator('#backup-text').fill('{broken');await click('#review-backup');
    check('malformed backup rejected without changes',(await text('#backup-error')).includes('JSON') && await p.evaluate(()=>window.wx.getStorageSync('ledger:records:v1').length===2));
    await screenshot('04-backup-error.png');
    await p.reload();await p.waitForSelector('#month-label:not(:empty)');await go('wallet');
    check('calibration and transactions survive browser reload',await text('[data-account-id=wechat] strong')==='¥1,074.50');
    await go('budget');check('budget survives reload',await p.locator('#budget-amount').inputValue()==='20.00');
    await context.setOffline(true);await p.locator('#budget-amount').fill('200');await click('#save-budget');
    await p.waitForFunction(()=>document.querySelector('#budget-remaining').textContent==='还剩 ¥174.50');
    check('budget edits work offline',await text('#budget-percent')==='12.8%');await context.setOffline(false);
    await click('#clear-budget');await p.waitForFunction(()=>document.querySelector('#budget-remaining').textContent==='尚未设置预算');
    check('cancel budget keeps expense history',await p.evaluate(()=>window.wx.getStorageSync('ledger:records:v1').length===2));
    for (const width of [390,320]) {
      await p.setViewportSize({width,height:844});
      for (const name of ['wallet','budget','backup']) {await go(name);check(width+'px '+name+' no horizontal overflow',await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));}
    }
    await p.setViewportSize({width:390,height:844});await click('[data-nav=mine]');await screenshot('05-mine.png');
    check('no uncaught browser errors',errors.length===0);
    return {date:new Date().toISOString(),type:'round2 browser, isolated context; not Android device',results,errors,download:backupPath};
  } finally {await context.close();}
}
