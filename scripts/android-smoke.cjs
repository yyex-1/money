/* Exercise our own debuggable APK through its Android WebView. Node 24, adb. */
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const out = path.resolve('artifacts/android-smoke');
fs.mkdirSync(out, {recursive:true});
const checks = [];
const errors = [];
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
(async()=>{
  console.log(adb('install','-r','artifacts/jianji-round1.apk'));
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
  await until("document.querySelector('[data-page=home]').classList.contains('page-active')");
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
  fs.writeFileSync(path.join(out,'report.json'),JSON.stringify({date:new Date().toISOString(),platform:'Android emulator API 35 x86_64',checks,errors},null,2));
  if(socket) socket.close();
});
