/* Exercise our own debuggable APK through its Android WebView. Node 24, adb. */
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const out = path.resolve('artifacts/android-smoke');
fs.mkdirSync(out, {recursive:true});
const checks = [];
const errors = [];
const environmentEvents = [];
const adb = (...args) => execFileSync('adb', args, {encoding:'utf8', timeout:30000}).trim();
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
let socket;
let nextId = 0;
const pending = new Map();
function cdp(method, params={}) {
  const id = ++nextId;
  return new Promise((resolve,reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('CDP timeout: '+method)); }, 20000);
    pending.set(id, {resolve:value=>{clearTimeout(timer);resolve(value);}, reject:error=>{clearTimeout(timer);reject(error);}});
    socket.send(JSON.stringify({id,method,params}));
  });
}
async function evaluate(expression) {
  const result = await cdp('Runtime.evaluate', {expression,awaitPromise:true,returnByValue:true,userGesture:true});
  if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
  return result.result.value;
}
async function connect() {
  for (let attempt=0;attempt<30;attempt++) {
    try {
      const pid = adb('shell','pidof','com.yyex.jianji').split(/\s/)[0];
      if (!pid) throw new Error('No app process');
      adb('forward','tcp:9222','localabstract:webview_devtools_remote_'+pid);
      const tabs = await (await fetch('http://127.0.0.1:9222/json/list')).json();
      const tab = tabs.find(item => item.webSocketDebuggerUrl && item.url.startsWith('https://localhost'));
      if (!tab) throw new Error('WebView not ready');
      socket = new WebSocket(tab.webSocketDebuggerUrl);
      await new Promise((resolve,reject) => { socket.onopen=resolve;socket.onerror=reject; });
      socket.onmessage = event => {
        const message = JSON.parse(event.data);
        const waiter = pending.get(message.id);
        if (waiter) { pending.delete(message.id);message.error?waiter.reject(new Error(JSON.stringify(message.error))):waiter.resolve(message.result); }
        if (message.method==='Runtime.exceptionThrown') errors.push(message.params.exceptionDetails);
      };
      await cdp('Runtime.enable');
      await until("document.querySelector('#month-label')?.textContent.length>0");
      return;
    } catch (error) {
      const pageLoaded = socket?.readyState===WebSocket.OPEN;
      if (socket && !pageLoaded) socket.close();
      // A loaded but broken page should fail immediately with evidence.
      if (pageLoaded || attempt===29) throw error;
      await pause(1000);
    }
  }
}
async function until(expression) {
  for(let i=0;i<50;i++) { if(await evaluate(expression)) return; await pause(200); }
  throw new Error('Condition failed: '+expression);
}
const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
const fill = (selector,value) => evaluate(`document.querySelector(${JSON.stringify(selector)}).value=${JSON.stringify(value)}`);
async function check(name,expression) {
  if(!await evaluate(expression)) throw new Error(name);
  checks.push({name,passed:true});console.log('PASS '+name);
}
async function screenshot(name) {
  // DOM assertions can finish before WebView's compositor presents the frame.
  // Allow the native surface to catch up before taking an adb screenshot.
  await pause(1000);
  fs.writeFileSync(path.join(out,name+'.png'),execFileSync('adb',['exec-out','screencap','-p'],{timeout:30000}));
}
function launch() { adb('shell','am','start','-n','com.yyex.jianji/.MainActivity'); }
async function tapDocumentNode(predicate,label) {
  for(let attempt=0;attempt<12;attempt++) {
    try {
      adb('shell','uiautomator','dump','/sdcard/jianji-window.xml');
      const xml=adb('shell','cat','/sdcard/jianji-window.xml');
      fs.writeFileSync(path.join(out,'document-picker.xml'),xml);
      const nodes=[...xml.matchAll(/<node\b[^>]*>/g)].map(match=>Object.fromEntries([...match[0].matchAll(/([\w-]+)="([^"]*)"/g)].map(x=>[x[1],x[2]])));
      const node=nodes.find(item=>predicate(item) && item.enabled==='true');
      const box=node?.bounds?.match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/);
      if(box) {adb('shell','input','tap',String(Math.round((+box[1]+ +box[3])/2)),String(Math.round((+box[2]+ +box[4])/2)));return;}
    } catch(error) {if(attempt===11)throw error;}
    await pause(500);
  }
  throw new Error('Document picker node missing: '+label);
}
async function round2() {
  const go=async name=>{await click('[data-nav=mine]');await click('#open-'+name);};
  await go('wallet');await fill('#baseline-amount','1000');await click('#save-baseline');
  await until("document.querySelector('[data-account-id=wechat] strong').textContent==='¥1,000.00'");
  await check('round2 calibration excludes old income without changing records',"window.wx.getStorageSync('ledger:records:v1').length===1 && document.querySelector('#income-total').textContent==='¥100.00'");
  await click('[data-nav=home]');await click('#quick-add');await fill('#amount','25.50');await fill('#note','Round 2 expense');await click('#save-record');
  await until("document.querySelector('#record-count').textContent==='2'");
  await go('wallet');await check('round2 calibrated balance changes with new expense',"document.querySelector('[data-account-id=wechat] strong').textContent==='¥974.50'");
  await screenshot('06-wallet');
  await go('budget');await fill('#budget-amount','20');await click('#save-budget');
  await until("document.querySelector('#budget-remaining').textContent==='超支 ¥5.50'");
  await check('round2 budget overspend and capped progress',"document.querySelector('#budget-percent').textContent==='127.5%' && document.querySelector('#budget-bar').style.width==='100%'");
  await screenshot('07-budget');
  await go('backup');
  await check('round2 native document plugin registered',"window.Capacitor.isPluginAvailable('LedgerFiles')");
  await click('#export-backup');await pause(1000);await screenshot('08-document-picker');
  await tapDocumentNode(node=>/^(save|保存)$/i.test(node.text),'Save');
  await until("document.querySelector('#status-message').textContent==='备份文件已保存'");
  const files=adb('shell','find','/sdcard/Download','-maxdepth','1','-type','f','-name','*.json').split('\n').filter(Boolean);
  if(files.length!==1)throw new Error('Expected exactly one exported JSON in Downloads: '+JSON.stringify(files));
  const exportedText=adb('shell','cat',files[0]);
  const exported=JSON.parse(exportedText);
  if(exported.data['ledger:records:v1'].length!==2 || exported.data['ledger:budget:v1'].total!==2000)throw new Error('Native exported file content mismatch');
  fs.writeFileSync(path.join(out,'exported-backup.json'),exportedText);
  checks.push({name:'round2 Android document picker writes real backup file',passed:true});
  await go('budget');await fill('#budget-amount','200');await click('#save-budget');
  await until("document.querySelector('#budget-remaining').textContent==='还剩 ¥174.50'");
  await go('backup');await click('#pick-backup');
  const filename=files[0].split('/').pop();
  await tapDocumentNode(node=>node.text===filename,'exported backup filename');
  await until("document.querySelector('#backup-source').textContent.includes('已读取')");
  await check('round2 Android document picker reads saved JSON',"JSON.parse(document.querySelector('#backup-text').value).data['ledger:budget:v1'].total===2000");
  await click('#review-backup');await screenshot('09-restore-preview');await click('#cancel-restore');
  await check('round2 cancel restore preserves current budget',"window.wx.getStorageSync('ledger:budget:v1').total===20000");
  await click('#review-backup');await click('#confirm-restore');
  await until("window.wx.getStorageSync('ledger:budget:v1').total===2000");
  await check('round2 native batch restore keeps count and baseline',"window.wx.getStorageSync('ledger:records:v1').length===2 && window.wx.getStorageSync('ledger:account-baseline:v1').wechat.amount===100000");
  await click('#undo-restore');await click('#confirm-restore');
  await until("window.wx.getStorageSync('ledger:budget:v1').total===20000");
  await check('round2 undo restores pre-import snapshot',"window.wx.getStorageSync('ledger:records:v1').length===2");
  await fill('#backup-text','{broken');await click('#review-backup');
  await check('round2 invalid JSON leaves records unchanged',"document.querySelector('#backup-error').textContent.includes('JSON') && window.wx.getStorageSync('ledger:records:v1').length===2");
  await click('#pick-backup');await pause(1500);adb('shell','input','keyevent','4');
  await until("document.querySelector('#status-message').textContent==='已取消选择文件'");
  checks.push({name:'round2 native file selection cancellation',passed:true});
  socket.close();adb('shell','am','force-stop','com.yyex.jianji');launch();await connect();
  await check('round2 native restore and calibration survive force-stop',"window.wx.getStorageSync('ledger:budget:v1').total===20000 && window.wx.getStorageSync('ledger:account-baseline:v1').wechat.amount===100000 && document.querySelector('#record-count').textContent==='2'");
  await go('wallet');await screenshot('10-round2-relaunched');
}
async function verifyUpgrade() {
  console.log(adb('install','-r','artifacts/jianji-upgrade-probe.apk'));
  launch();await connect();
  const before=await evaluate(`(async()=>{
    const c=window.LedgerCore;c.wallet.calibrate('wechat','500');
    await c.budget.save({total:20000});
    const r=await c.records.create({type:'expense',amount:1234,categoryId:'exp_food',account:'wechat',note:'Upgrade retained',date:c.format.currentDate()});
    if(r.error)throw new Error(r.error.message);
    return JSON.stringify(c.backup.create().data);
  })()`);
  const oldVersion=adb('shell','dumpsys','package','com.yyex.jianji').match(/versionCode=(\d+)/)?.[1];
  if(oldVersion!=='2')throw new Error('Upgrade fixture versionCode must be 2');
  socket.close();adb('shell','am','force-stop','com.yyex.jianji');
  console.log(adb('install','-r','artifacts/jianji-round3.apk'));
  const newVersion=adb('shell','dumpsys','package','com.yyex.jianji').match(/versionCode=(\d+)/)?.[1];
  if(newVersion!=='3')throw new Error('Final APK versionCode must be 3');
  checks.push({name:'round3 same-key upgrade from fixture code 2 to final code 3 accepted',passed:true});
  launch();await connect();
  const after=await evaluate('JSON.stringify(window.LedgerCore.backup.create().data)');
  if(before!==after)throw new Error('Ledger data changed across same-signature update');
  checks.push({name:'round3 upgrade preserves all eight ledger keys',passed:true});
  await check('round3 upgraded APK shows saved transaction',"document.querySelector('#record-count').textContent==='1' && document.querySelector('#expense-total').textContent==='¥12.34'");
  await screenshot('11-upgrade-preserved');
  fs.writeFileSync(path.join(out,'upgrade-report.json'),JSON.stringify({fixture:'same third-round source, new stable key, lower versionCode; NOT old round2 APK',fromVersionCode:2,toVersionCode:3,equalAllEightKeys:true,data:JSON.parse(after)},null,2));
  socket.close();
  // This is a fresh dedicated CI emulator, containing only synthetic test input.
  if(adb('shell','pm','clear','com.yyex.jianji')!=='Success')throw new Error('Cannot reset isolated CI app data');
}
async function round3() {
  await click('[data-nav=home]');await click('#quick-add');
  // Focus the actual Android editor and send keyboard events through adb.
  await evaluate("document.querySelector('#amount').focus()");
  adb('shell','input','text','38.50');
  await until("document.querySelector('#amount').value==='38.50'");
  await check('round3 Android input events enter decimal amount',"document.activeElement.id==='amount'");
  await fill('#note','Round 3 unsaved');await click('[data-nav=stats]');
  await check('round3 navigation prompts for unsaved transaction',"document.querySelector('#discard-dialog').open && window.wx.getStorageSync('ledger:records:v1').length===2");
  await screenshot('12-unsaved-confirm');await click('#keep-editing');
  await check('round3 continuing edit retains input',"document.querySelector('#amount').value==='38.50' && document.querySelector('#note').value==='Round 3 unsaved'");
  adb('shell','input','keyevent','4');
  await until("document.querySelector('#discard-dialog').open");
  checks.push({name:'round3 Android back prompts before discarding input',passed:true});
  adb('shell','input','keyevent','4');
  await until("!document.querySelector('#discard-dialog').open");
  await check('round3 Android back from confirmation retains editing',"document.querySelector('[data-page=add]').classList.contains('page-active') && document.querySelector('#amount').value==='38.50'");
  await click('[data-nav=mine]');await click('#discard-changes');await click('#quick-add');
  await check('round3 discard does not save and next form is empty',"document.querySelector('#amount').value==='' && window.wx.getStorageSync('ledger:records:v1').length===2");
  await click('#cancel-edit');await click('[data-nav=mine]');await click('#open-backup');
  await click('#generate-backup');
  const huge=path.join(out,'oversize-input.json');fs.writeFileSync(huge,' '.repeat(2097153));
  adb('push',huge,'/sdcard/Download/too-large-round3.json');
  await click('#pick-backup');
  await tapDocumentNode(node=>node.text==='too-large-round3.json','round3 oversized file');
  await until("document.querySelector('#backup-error').textContent.includes('2 MB')");
  await check('round3 actual native oversize failure clears old candidate',"document.querySelector('#backup-text').value==='' && window.wx.getStorageSync('ledger:records:v1').length===2");
  await screenshot('13-native-file-error');await click('#review-backup');
  await check('round3 failed file cannot restore stale content',"!document.querySelector('#restore-dialog').open");
  await click('#generate-backup');await click('#pick-backup');await pause(1200);adb('shell','input','keyevent','4');
  await until("document.querySelector('#status-message').textContent==='已取消选择文件'");
  await check('round3 native cancellation also clears candidate',"document.querySelector('#backup-text').value===''");
  socket.close();adb('shell','am','force-stop','com.yyex.jianji');launch();await connect();
  await check('round3 ledger intact after failure and relaunch',"document.querySelector('#record-count').textContent==='2' && window.wx.getStorageSync('ledger:budget:v1').total===20000 && window.wx.getStorageSync('ledger:account-baseline:v1').wechat.amount===100000");
  await click('[data-nav=mine]');await screenshot('14-final-version');
}
(async()=>{
  await verifyUpgrade();
  launch();await connect();
  await check('native Android platform and durable storage', "window.Capacitor.isNativePlatform() && window.Capacitor.getPlatform()==='android' && window.LedgerStorageKind==='android-preferences'");
  await check('fresh install has no demonstration records', "document.querySelector('#record-count').textContent==='0'");
  await screenshot('01-installed');
  await click('#quick-add');await click('#save-record');
  await check('empty amount rejected', "document.querySelector('#form-error').textContent.includes('金额')");
  await screenshot('02-validation');
  await fill('#amount','25.50');await fill('#note','Android smoke expense');await click('#save-record');
  await until("document.querySelector('#record-count').textContent==='1'");
  await check('expense and integer cents', "window.wx.getStorageSync('ledger:records:v1')[0].amount===2550 && document.querySelector('#balance-total').textContent==='-¥25.50'");
  await screenshot('03-expense');
  await click('#quick-add');await click('[data-type="income"]');await fill('#amount','100');await fill('#note','Android smoke income');await click('#save-record');
  await until("document.querySelector('#record-count').textContent==='2'");
  await check('income summary', "document.querySelector('#balance-total').textContent==='¥74.50'");
  await click('[data-nav="stats"]');
  await check('statistics from saved records', "document.querySelector('#category-list').textContent.includes('¥25.50')");
  await screenshot('04-statistics');
  adb('shell','input','keyevent','4');
  try { await until("document.querySelector('[data-page=home]').classList.contains('page-active')"); }
  catch(error) {
    adb('shell','uiautomator','dump','/sdcard/jianji-window.xml');
    const xml=adb('shell','cat','/sdcard/jianji-window.xml');
    // The hosted emulator's launcher can ANR after boot and cover our app.
    // Recover only this named system component; an app ANR remains a failure.
    if(!xml.includes('Quickstep') || !xml.includes('responding')) throw error;
    await screenshot('system-launcher-anr');
    fs.writeFileSync(path.join(out,'system-launcher-anr.xml'),xml);
    environmentEvents.push({component:'Quickstep system launcher',event:'ANR dialog covered app; closed launcher, relaunched app and repeated back-key assertion'});
    await tapDocumentNode(node=>node.text==='Close app','close Quickstep ANR');
    launch();await pause(1000);adb('shell','input','keyevent','4');
    await until("document.querySelector('[data-page=home]').classList.contains('page-active')");
  }
  checks.push({name:'Android back key returns to home',passed:true});
  await click('.record-row:has(.expense)');await click('#edit-record');await fill('#amount','30');await click('#save-record');
  await until("document.querySelector('#expense-total').textContent==='¥30.00'");
  await check('edit preserves record count',"document.querySelector('#record-count').textContent==='2'");
  await click('.record-row:has(.expense)');await click('#delete-record');await click('#cancel-delete');
  await check('delete cancellation',"document.querySelector('#record-count').textContent==='2'");
  await click('.record-row:has(.expense)');await click('#delete-record');await click('#confirm-delete-button');
  await until("document.querySelector('#record-count').textContent==='1'");
  await check('delete updates total',"document.querySelector('#expense-total').textContent==='¥0.00'");
  socket.close();adb('shell','am','force-stop','com.yyex.jianji');launch();await connect();
  await until("document.querySelector('#record-count').textContent==='1' && document.querySelector('#income-total').textContent==='¥100.00'");
  await check('force-stop and relaunch preserve data',"document.querySelector('#record-count').textContent==='1' && document.querySelector('#income-total').textContent==='¥100.00'");
  await check('no horizontal overflow',"document.documentElement.scrollWidth<=innerWidth");
  await screenshot('05-relaunched');
  await round2();
  await round3();
  if(errors.length) throw new Error('Android WebView runtime exceptions: '+JSON.stringify(errors));
  console.log('Android APK smoke test passed');
})().catch(async error=>{
  errors.push({message:error.message});console.error(error);
  try {
    const state = await evaluate(`({readyState:document.readyState,storageKind:window.LedgerStorageKind,startupError:window.LedgerStartupError,readError:window.LedgerReadError,core:typeof window.LedgerCore,nativeStorage:typeof window.LedgerNativeStorage,status:document.querySelector('#status-message')?.textContent})`);
    fs.writeFileSync(path.join(out,'startup-state.json'),JSON.stringify(state,null,2));
  } catch(e) { errors.push({diagnostics:e.message}); }
  try{fs.writeFileSync(path.join(out,'failure-state.json'),JSON.stringify(await evaluate("({readyState:document.readyState,month:document.querySelector('#month-label')?.textContent,count:document.querySelector('#record-count')?.textContent,income:document.querySelector('#income-total')?.textContent,storageKind:window.LedgerStorageKind,records:window.wx?.getStorageSync('ledger:records:v1')})"),null,2));}catch{}
  try{await screenshot('failure');}catch{}
  process.exitCode=1;
}).finally(()=>{
  try{fs.writeFileSync(path.join(out,'logcat.txt'),adb('logcat','-d','-s','Capacitor:V','Capacitor/Console:V','chromium:V','AndroidRuntime:V'));}catch{}
  fs.writeFileSync(path.join(out,'report.json'),JSON.stringify({date:new Date().toISOString(),round:3,run_id:process.env.GITHUB_RUN_ID,source_commit:process.env.GITHUB_SHA,platform:'Android emulator API 35 x86_64',checks,errors,environmentEvents},null,2));
  if(socket) socket.close();
});
