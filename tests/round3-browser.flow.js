async (page) => {
 const context=await page.context().browser().newContext({viewport:{width:390,height:844},acceptDownloads:true});
 const p=await context.newPage();const root='C:/Users/yyex1/Desktop/记账apk/';const results=[],errors=[];
 p.on('pageerror',e=>errors.push(e.message));
 const check=(name,ok)=>{if(!ok)throw new Error(name);results.push({name,passed:true});};
 const click=s=>p.locator(s).click();const text=s=>p.locator(s).innerText();
 const snap=n=>p.screenshot({path:root+'作业材料/截图/第三轮/'+n,fullPage:true});
 try {
  await p.goto('http://127.0.0.1:4174');await p.waitForSelector('#month-label:not(:empty)');
  check('round3 version shown',(await p.locator('[data-page=mine]').textContent()).includes('第三轮 · 0.3.0'));
  await click('#quick-add');await click('#amount');await p.keyboard.type('38.50');await p.locator('#note').fill('未保存的午饭');
  check('amount accepts keyboard input',await p.locator('#amount').inputValue()==='38.50');
  await click('[data-nav=stats]');check('tab navigation prompts before losing input',await p.locator('#discard-dialog').isVisible());
  check('continue editing is initial dialog focus',await p.locator('#keep-editing').evaluate(e=>e===document.activeElement));await snap('01-unsaved-confirm.png');
  await click('#keep-editing');check('continue keeps amount and note',await p.locator('#amount').inputValue()==='38.50' && await p.locator('#note').inputValue()==='未保存的午饭');
  await click('#cancel-edit');await p.keyboard.press('Escape');check('Escape cancels leaving without data loss',await p.locator('#discard-dialog').isHidden() && await p.locator('#amount').inputValue()==='38.50');
  await click('[data-nav=mine]');await click('#discard-changes');check('discard follows requested destination',await p.locator('[data-page=mine]').evaluate(e=>e.classList.contains('page-active')));
  check('discard does not create a transaction',await p.evaluate(()=>!window.wx.getStorageSync('ledger:records:v1')?.length));
  await click('#quick-add');check('discarded form starts empty',await p.locator('#amount').inputValue()==='');await click('#cancel-edit');
  check('untouched form leaves directly',await p.locator('#discard-dialog').isHidden() && await p.locator('[data-page=home]').evaluate(e=>e.classList.contains('page-active')));
  await click('#quick-add');await p.locator('#amount').fill('1.234');await click('#save-record');check('precision error remains in form',(await text('#form-error')).includes('两位'));
  await p.locator('#amount').fill('38.50');await p.locator('#note').fill('<img src=x onerror=alert(1)>');
  await p.evaluate(()=>{document.querySelector('#save-record').click();document.querySelector('#save-record').click();});
  await p.waitForFunction(()=>document.querySelector('#record-count').textContent==='1');
  check('rapid double save writes one transaction',await p.evaluate(()=>window.wx.getStorageSync('ledger:records:v1').length===1));
  check('notes displayed as text',await p.locator('#record-list img').count()===0 && (await text('#record-list')).includes('<img'));
  await click('.record-row');await click('#edit-record');await click('[data-nav=stats]');
  check('unchanged existing record needs no discard prompt',await p.locator('#discard-dialog').isHidden() && await p.locator('[data-page=stats]').evaluate(e=>e.classList.contains('page-active')));
  await click('[data-nav=home]');await click('.record-row');await click('#edit-record');await p.locator('#amount').fill('40');await click('#cancel-edit');await click('#discard-changes');
  check('discarding edit preserves stored amount',await p.evaluate(()=>window.wx.getStorageSync('ledger:records:v1')[0].amount===3850));
  await click('[data-nav=mine]');await click('#open-backup');await click('summary');await click('#generate-backup');
  await p.locator('#backup-file').setInputFiles({name:'too-large.json',mimeType:'application/json',buffer:Buffer.alloc(2097153,32)});
  await p.waitForFunction(()=>document.querySelector('#backup-error').textContent.includes('2 MB'));
  check('oversize file clears old restore candidate',await p.locator('#backup-text').inputValue()==='');await snap('02-oversize-rejected.png');
  await click('#review-backup');check('empty candidate cannot open restore dialog',await p.locator('#restore-dialog').isHidden());
  check('failed import preserves original transaction',await p.evaluate(()=>window.wx.getStorageSync('ledger:records:v1')[0].amount===3850));
  await click('#generate-backup');await click('#review-backup');await p.keyboard.press('Escape');check('Escape cancels backup replacement',await p.locator('#restore-dialog').isHidden());
  await p.reload();await p.waitForSelector('#month-label:not(:empty)');check('saved record survives reload',await text('#expense-total')==='¥38.50');
  for(const width of [320,390]){await p.setViewportSize({width,height:640});await click('#quick-add');await p.locator('#amount').fill('10');await click('[data-nav=mine]');check(width+'px discard dialog fits viewport',await p.locator('#discard-dialog').evaluate(e=>{const r=e.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight;}));await click('#discard-changes');}
  await p.setViewportSize({width:390,height:844});await snap('03-final-mine.png');
  // Mock only file-plugin rejection/cancellation; these are browser error-path checks.
  const mock=await context.newPage();mock.on('pageerror',e=>errors.push(e.message));
  await mock.route('**/capacitor.js',route=>route.fulfill({contentType:'text/javascript',body:`window.Capacitor={isNativePlatform:()=>true,registerPlugin:n=>n==='App'?{addListener:()=>Promise.resolve(),minimizeApp:()=>Promise.resolve()}:{open:()=>window.fileCancel?Promise.resolve({cancelled:true}):Promise.reject(new Error('模拟文件读取失败'))}};`}));
  await mock.goto('http://127.0.0.1:4174');await mock.waitForSelector('#month-label:not(:empty)');await mock.locator('[data-nav=mine]').click();await mock.locator('#open-backup').click();await mock.locator('summary').click();await mock.locator('#generate-backup').click();await mock.locator('#pick-backup').click();
  await mock.waitForFunction(()=>document.querySelector('#backup-error').textContent.includes('模拟文件读取失败'));
  check('mock native read failure clears previous candidate',await mock.locator('#backup-text').inputValue()==='');
  await mock.locator('#generate-backup').click();await mock.evaluate(()=>window.fileCancel=true);await mock.locator('#pick-backup').click();
  check('mock native cancellation leaves no stale candidate',await mock.locator('#backup-text').inputValue()==='');await mock.close();
  check('no uncaught browser error',errors.length===0);
  return {date:new Date().toISOString(),round:3,type:'isolated browser; native failure branches explicitly mocked',results,errors};
 }finally{await context.close();}
}
