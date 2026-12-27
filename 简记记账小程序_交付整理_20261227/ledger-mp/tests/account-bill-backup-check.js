// 三大新功能专项测试：轻量账户 + 转账 / 微信支付宝账单导入 / 备份恢复。
// mock wx → 内存 storage，直接驱动数据层与新工具模块，不依赖页面。
const path = require('path');

const root = path.join(__dirname, '..');

/* ---------- mock wx：内存版 storage（wx.cloud 缺席，验证优雅降级） ---------- */
const mem = {};
global.wx = {
    getStorageSync: key => mem[key],
    setStorageSync: (key, value) => { mem[key] = value; },
    removeStorageSync: key => { delete mem[key]; },
    env: { USER_DATA_PATH: '/tmp/ledger-test' },
    getFileSystemManager: () => ({
        writeFileSync: () => { throw new Error('no fs'); },
    }),
};

const recordStore = require(path.join(root, 'utils/record-store'));
const categoryStore = require(path.join(root, 'utils/category-store'));
const backup = require(path.join(root, 'utils/backup'));
const importBill = require(path.join(root, 'utils/import-bill'));
const genericCsv = require(path.join(root, 'utils/import-csv'));
const ledger = require(path.join(root, 'utils/ledger'));
const { STORAGE_KEYS, ACCOUNT_IDS } = require(path.join(root, 'utils/constants'));

let passed = 0;
let failed = 0;
function check(name, actual, expected) {
    const ok = actual === expected;
    if (ok) {
        passed += 1;
    } else {
        failed += 1;
        console.log('FAIL ' + name + '：期望 ' + JSON.stringify(expected) + '，实际 ' + JSON.stringify(actual));
    }
}
function tally(condition, name, detail) {
    if (condition) {
        passed += 1;
    } else {
        failed += 1;
        console.log('FAIL ' + name + '：' + String(detail));
    }
}

const WECHAT_CSV = '微信支付账单明细,,,,,,,,,,\n'
    + '交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号,商户单号,备注\n'
    + '2026-11-01 12:30:00,商户消费,肯德基,肯德基宅急送,支出,45.00,零钱,支付成功,10001,20001,"/"\n'
    + '2026-11-02 09:00:00,微信红包收款,张三,现金红包,收入,88.00,零钱,已存入零钱,10002,20002,"/"\n'
    + '2026-11-03 18:00:00,转账-扫码,地铁,乘车码,支出,4.00,招商银行储蓄卡(1234),支付成功,10003,20003,"/"\n'
    + '2026-11-04 10:00:00,转账,李四,转账,支出,500.00,零钱,对方已收钱,10004,20004,"/"\n'
    + '2026-11-05 10:00:00,商户消费,某店,某商品,支出,99.00,零钱,交易关闭,10005,20005,"/"\n'
    + '2026-11-06 10:00:00,零钱充值,财付通,零钱充值,不计收支,100.00,招商银行储蓄卡(1234),充值成功,10006,20006,"/"\n'
    + '2026-11-07 10:00:00,商户消费,视频网站,季度会员,支出,90.00,零钱,支付成功,10007,20007,"/"\n';

const ALIPAY_CSV = '支付宝交易记录明细查询\n'
    + '账号:xxx@alipay.com\n'
    + '起始日期:2026-11-01 终止日期:2026-11-30\n'
    + '----------------------------------------\n'
    + '交易号,商家订单号,交易创建时间,付款时间,最近修改时间,交易来源,类型,交易对方,商品名称,金额（元）,收/支,交易状态\n'
    + 'T001,P001,2026-11-08 08:10:00,2026-11-08 08:10:05,2026-11-08 08:10:06,手机,交易,美团外卖,肯德基外送,32.50,支出,交易成功\n'
    + 'T002,P002,2026-11-09 20:00:00,2026-11-09 20:00:01,2026-11-09 20:00:02,手机,交易,某某理财,基金买入,1000.00,不计收支,交易成功\n'
    + 'T003,P003,2026-11-10 12:00:00,2026-11-10 12:00:01,2026-11-10 12:00:02,手机,交易,工资发放,11月工资,8000.00,收入,交易成功\n'
    + 'T004,P004,2026-11-11 12:00:00,2026-11-11 12:00:01,2026-11-11 12:00:02,手机,交易,淘宝店铺,卫衣,129.00,支出,交易关闭\n'
    + '----------------------------------------\n'
    + '共 4 笔\n';

async function main() {
    /* ---------- 0. 种子分类写入（绕开页面里的首次播种） ---------- */
    const { DEFAULT_CATEGORIES } = require(path.join(root, 'utils/constants'));
    mem[STORAGE_KEYS.CATEGORIES] = DEFAULT_CATEGORIES.map(item => Object.assign({ hidden: false }, item));
    const categories = await categoryStore.list({ includeHidden: true });
    check('种子分类可用', categories.error === null && categories.data.length > 0, true);

    const bad1 = await recordStore.create({ type: 'transfer', amount: 10000, categoryId: '', date: '2026-11-01', accountFrom: 'wechat', accountTo: '' });
    tally(bad1.error !== null && bad1.error.message.indexOf('账户') !== -1, '转账缺转入账户被拒绝', JSON.stringify(bad1.error));

    const bad2 = await recordStore.create({ type: 'transfer', amount: 10000, categoryId: '', date: '2026-11-01', accountFrom: 'wechat', accountTo: 'wechat' });
    check('同户互转被拒绝', bad2.error !== null, true);

    const ok1 = await recordStore.create({ type: 'transfer', amount: 20000, categoryId: '', date: '2026-11-01', note: '工资搬家', accountFrom: 'wechat', accountTo: 'bank' });
    check('合法转账可创建', ok1.error === null && ok1.data.type === 'transfer', true);
    check('转账不带分类', ok1.data.categoryId === '', true);

    // 历史记录：带账户 + 不带账户的收支
    await recordStore.create({ type: 'income', amount: 100000, categoryId: 'inc_salary', date: '2026-11-02', account: 'bank' });
    await recordStore.create({ type: 'expense', amount: 4500, categoryId: 'exp_food', date: '2026-11-03', account: 'wechat', note: '午饭' });
    await recordStore.create({ type: 'expense', amount: 10000, categoryId: 'exp_other', date: '2026-11-03' }); // 旧数据无账户

    const list = await recordStore.list({});
    check('转账可被 list 读出', list.data.filter(item => item.type === 'transfer').length === 1, true);

    // 转账不进收支：月汇总只算 expense/income
    const summary = ledger.monthSummary(list.data);
    check('转账不计入支出', summary.expense, 14500);
    check('转账不计入收入', summary.income, 100000);

    // 按日分组：转账行进明细但不进日汇总
    const groups = ledger.groupByDate(list.data, ledger.buildCategoryMap(categories.data));
    const day1 = groups.filter(g => g.date === '2026-11-01')[0];
    tally(day1 && day1.expense === 0 && day1.income === 0, '转账不进日汇总', JSON.stringify(day1));
    const day1Item = day1.items[0];
    tally(day1Item.name === '微信 → 银行卡' && day1Item.icon === '🔁', '转账明细展示转出→转入', JSON.stringify(day1Item));
    tally(day1Item.amountClass === 'amount-transfer', '转账金额中性色', day1Item.amountClass);

    // 预算已用不含转账
    const usedRows = ledger.budgetCategoryRows(list.data, categories.data, { exp_food: 10000 });
    const foodRow = usedRows.filter(row => row.id === 'exp_food')[0];
    tally(foodRow && foodRow.used === 4500, '预算已用只看支出（转账 / 收入不算）', JSON.stringify(foodRow));

    /* ---------- 2. 账户余额 ---------- */
    const balances = ledger.accountBalances(list.data);
    const byId = {};
    balances.forEach(row => { byId[row.id] = row; });
    check('余额行覆盖四个账户', balances.length === 4 && ACCOUNT_IDS.join(',') === 'cash,wechat,alipay,bank', true);
    check('银行卡余额 = 收入10万 + 转入2万', byId.bank.balance, 120000);
    check('微信余额 = 支出45 - 转出2万（旧记录无账户不计入）', byId.wechat.balance, -24500);
    check('负余额被标出', byId.wechat.negative, true);
    check('现金余额 0', byId.cash.balance, 0);

    /* ---------- 2b. 账户期初余额（2026-11-26：不再从 0 乱跳 / 不用补旧账） ---------- */
    const fs2 = require('fs');
    const readSrc = rel => fs2.readFileSync(path.join(root, rel), 'utf8');
    const storage2 = require(path.join(root, 'utils/storage'));

    check('期初余额存储键', STORAGE_KEYS.ACCOUNT_BASELINE, 'ledger:account-baseline:v1');
    check('上次账户存储键', STORAGE_KEYS.ACCOUNT_LAST, 'ledger:account-last:v1');
    storage2.writeObject(STORAGE_KEYS.ACCOUNT_BASELINE, { wechat: { amount: 325000, at: 123 } });
    const roundTrip = storage2.readObject(STORAGE_KEYS.ACCOUNT_BASELINE);
    check('期初余额存储往返（单位：分）', roundTrip.value.wechat.amount, 325000);
    storage2.remove(STORAGE_KEYS.ACCOUNT_BASELINE);

    // 精确构造：at=2000，只有 createdAt > 2000 的流水计入
    const SIMPLE = [
        { type: 'expense', amount: 3000, account: 'wechat', createdAt: 1000 },
        { type: 'income', amount: 5000, account: 'wechat', createdAt: 3000 },
        { type: 'transfer', amount: 2000, accountFrom: 'wechat', accountTo: 'bank', createdAt: 5000 },
    ];
    const withBase = ledger.accountBalances(SIMPLE, { wechat: { amount: 100000, at: 2000 } });
    const wb = {};
    withBase.forEach(row => { wb[row.id] = row; });
    check('基准之前的支出被过滤，微信 = 1000.00 + 50.00 - 20.00', wb.wechat.balance, 103000);
    check('基准之后的净变动 delta', wb.wechat.delta, 3000);
    check('deltaUp 标记余额较校准增加', wb.wechat.deltaUp, true);
    check('deltaText 格式化', wb.wechat.deltaText, '30.00');
    check('未设基准的账户仍按旧语义（bank 全额计入）', wb.bank.balance, 2000);
    check('未设基准的账户 hasBaseline=false', wb.bank.hasBaseline, false);
    check('已设基准的账户 hasBaseline=true', wb.wechat.hasBaseline, true);
    check('空流水时余额 = 基准，金额按分格式化',
        ledger.accountBalances([], { cash: { amount: 325000, at: 0 } })[0].balanceText, '3,250.00');

    // 校准 = 把 at 推到当下，历史差额一次吸收，余额立刻等于用户输入
    const recalibrated = ledger.accountBalances(SIMPLE, { wechat: { amount: 103000, at: 6000 } });
    const rcWechat = recalibrated.filter(r => r.id === 'wechat')[0];
    check('校准后余额立刻等于输入值（历史差额被吸收）', rcWechat.balance, 103000);
    check('校准后 delta 归零', rcWechat.delta, 0);

    // 转账两端基准时间不同：from 被过滤、to 不过滤，各自独立判断
    const split = ledger.accountBalances(SIMPLE, {
        wechat: { amount: 50000, at: 4000 },
        bank: { amount: 1000, at: 0 },
    });
    const sb = {};
    split.forEach(row => { sb[row.id] = row; });
    check('转账按两端各自基准分别判断', sb.wechat.balance === 48000 && sb.bank.balance === 3000, true);

    const mineWxml = readSrc('pages/mine/mine.wxml');
    const mineWxss = readSrc('pages/mine/mine.wxss');
    const mineJs = readSrc('pages/mine/mine.js');
    const addJs = readSrc('pages/add/add.js');
    const appJsonSrc = JSON.parse(readSrc('app.json'));
    const accountWxml = readSrc('pages/account/account.wxml');
    const accountJs = readSrc('pages/account/account.js');
    tally(mineWxml.indexOf('bind:tap="handleAccountCellTap"') !== -1, '账户格可点进设置页', 'wxml 缺账户格 bind:tap');
    tally(mineWxml.indexOf('handleAccountSettingsTap') !== -1 && mineWxml.indexOf('设置金额') !== -1,
        '账户卡片有「设置金额」入口', 'wxml 缺入口');
    tally(mineWxml.indexOf('{{accountHint}}') === -1 && mineWxml.indexOf('点账户设置当前余额') === -1,
        '卡片底部说明文案已删除', 'wxml 仍有 accountHint');
    tally(mineWxml.indexOf('较上次校准') !== -1, '显示较上次校准的变动', 'wxml 缺 delta 行');
    tally(mineWxml.indexOf('未标账户的旧记录不计入') === -1, '旧「不计入」文案已移除', 'wxml 仍有旧文案');
    tally(mineJs.indexOf('editable: true') === -1 && mineJs.indexOf('baselineHint') === -1
        && mineJs.indexOf('applyBaseline') === -1, '原生 editable 弹窗整套删除', 'mine.js 仍有弹窗逻辑');
    tally((mineJs.match(/pages\/account\/account/g) || []).length === 2,
        '点账户 / 点入口都跳专门设置页', 'mine.js 跳转数不对');
    tally(mineJs.indexOf('account-baseline') !== -1, '我的页改用共用余额工具', 'mine.js 缺工具引用');
    tally(mineWxss.indexOf('.account-hint') === -1 && mineWxss.indexOf('.account-head') !== -1,
        '说明行样式换成标题行入口样式', 'wxss 残留 account-hint');
    tally(mineWxss.indexOf('.account-cell-value.account-cell-negative') !== -1,
        '负余额选择器修正为同级', 'wxss 仍是后代选择器');
    tally(addJs.indexOf('STORAGE_KEYS.ACCOUNT_LAST') !== -1, '记账页记住上次账户', 'add.js 缺 ACCOUNT_LAST');
    tally(appJsonSrc.pages.indexOf('pages/account/account') !== -1, '设置页已在 app.json 注册', 'app.json 未注册');
    ['account.js', 'account.wxml', 'account.wxss', 'account.json'].forEach(name => {
        tally(fs2.existsSync(path.join(root, 'pages/account', name)), '设置页文件齐全：' + name, name + ' 缺失');
    });
    tally(accountWxml.indexOf('bindinput="handleInput"') !== -1
        && accountWxml.indexOf('handleSave') !== -1
        && accountWxml.indexOf('handleSignTap') !== -1
        && accountWxml.indexOf('nav-bar') !== -1,
        '设置页有输入框 / 保存 / 正负切换 / 返回栏', 'account.wxml 结构不全');
    tally(accountJs.indexOf('accountBaseline.saveBaselines') !== -1
        && accountJs.indexOf('share.enableShareMenu()') !== -1,
        '设置页复用共用工具与分享模块', 'account.js 缺复用');

    /* 22:46 版式重排：账户名不再折行、± 不再挤在账户名右侧、卡片之间留白 */
    const accountWxss = readSrc('pages/account/account.wxss');
    tally(accountWxml.indexOf('class="row-current') !== -1
        && accountWxml.indexOf('class="row-sub') !== -1,
        '账户身份层拆成名称 / 状态 / 右对齐当前余额', 'wxml 仍是旧的两行堆叠');
    tally(accountWxml.indexOf('class="field') !== -1
        && accountWxml.indexOf('class="field') < accountWxml.indexOf('class="sign'),
        '± 按钮归入录入层，不再和账户名抢宽度', 'sign 仍在 row-head 里');
    tally(accountWxss.indexOf('white-space: nowrap') !== -1
        && accountWxss.indexOf('margin-bottom: 24rpx') !== -1
        && accountWxss.indexOf('margin-top: 56rpx') !== -1,
        '账户名单行不折 + 卡片行间留白 + 导语与卡片拉开', 'wxss 仍是挤在一起的旧版');

    /* ---------- 3. 微信账单导入 ---------- */
    const wDetected = importBill.detectFormat(WECHAT_CSV);
    check('微信账单格式识别', wDetected.format, 'wechat');
    const wResult = importBill.analyzeBill(WECHAT_CSV, { categories: categories.data, existingRecords: [] });
    check('微信账单可导入 5 笔', wResult.valid.length, 5);
    check('交易关闭的行被跳过', wResult.invalid.length === 0 && wResult.total >= 6, true);
    const kf = wResult.valid.filter(item => item.note.indexOf('肯德基') !== -1)[0];
    tally(kf && kf.type === 'expense' && kf.categoryId === 'exp_food', '交易对方+商品映射到餐饮分类', JSON.stringify(kf));
    const hongbao = wResult.valid.filter(item => item.note === '现金红包')[0];
    tally(hongbao && hongbao.type === 'income', '微信红包识别为收入', JSON.stringify(hongbao));
    const subway = wResult.valid.filter(item => item.note === '乘车码')[0];
    tally(subway && subway.account === 'bank', '支付方式含「银行」映射到银行卡账户', JSON.stringify(subway));
    const kfAccount = wResult.valid.filter(item => item.note.indexOf('肯德基') !== -1)[0];
    check('零钱支付映射到微信账户', kfAccount.account, 'wechat');
    check('不计收支的行跳过且计数（充值 + 交易关闭）', wResult.skippedNeutral === 2, true);
    const vip = wResult.valid.filter(item => item.note.indexOf('会员') !== -1)[0];
    tally(vip && vip.categoryId === 'exp_phone', '季度会员映射到通讯分类', JSON.stringify(vip));

    // 去重：同一份再导一次，全部判重
    const wResult2 = importBill.analyzeBill(WECHAT_CSV, { categories: categories.data, existingRecords: wResult.valid });
    check('微信账单重复导入全部判重', wResult2.valid.length === 0 && wResult2.duplicateCount === 5, true);

    /* ---------- 4. 支付宝账单导入 ---------- */
    const aDetected = importBill.detectFormat(ALIPAY_CSV);
    check('支付宝账单格式识别', aDetected.format, 'alipay');
    const aResult = importBill.analyzeBill(ALIPAY_CSV, { categories: categories.data, existingRecords: [] });
    check('支付宝账单可导入 2 笔', aResult.valid.length, 2);
    const salary = aResult.valid.filter(item => item.type === 'income')[0];
    tally(salary && salary.categoryId === 'inc_salary' && salary.amount === 800000, '工资收入映射到工资分类', JSON.stringify(salary));
    const takeout = aResult.valid.filter(item => item.type === 'expense')[0];
    tally(takeout && takeout.categoryId === 'exp_food', '外卖商品映射到餐饮分类', JSON.stringify(takeout));
    check('不计收支（基金买入）跳过', aResult.skippedNeutral === 2, true);
    check('散装说明行不算错误', aResult.invalid.length === 0, true);

    /* ---------- 5. 通用 CSV 不受影响 ---------- */
    const genericText = '日期,类型,分类,金额(元),备注\n2026-11-15,支出,餐饮,30.00,测试\n';
    const gResult = importBill.analyzeBill(genericText, { categories: categories.data, existingRecords: [] });
    check('通用 CSV 仍走原解析', gResult.format === 'generic' && gResult.valid.length === 1, true);

    /* ---------- 6. 备份：打包 / 轮换 / 恢复 ---------- */
    check('备份键覆盖八个存储键', backup.BACKUP_KEYS.length === 8
        && backup.BACKUP_KEYS[0] === STORAGE_KEYS.RECORDS
        && backup.BACKUP_KEYS.indexOf(STORAGE_KEYS.ACCOUNT_BASELINE) !== -1
        && backup.BACKUP_KEYS.indexOf(STORAGE_KEYS.ACCOUNT_LAST) !== -1, true);

    const snapshot = backup.pack();
    check('快照带版本与应用标识', snapshot.version === 1 && snapshot.app === 'ledger-mp', true);
    check('快照统计条数含流水与分类', snapshot.count === list.data.length + categories.data.length, true);
    check('快照形状校验通过', backup.validateSnapshot(snapshot).ok, true);
    check('外来快照被识别', backup.validateSnapshot({ app: 'other' }).ok, false);

    const saved1 = await backup.saveLocal();
    check('第一次本机备份成功', saved1.error === null && saved1.data.total === 1, true);
    // 再记一笔然后备份第二份：两份快照相差这一笔，恢复旧份就该回滚掉它
    await recordStore.create({ type: 'expense', amount: 100, categoryId: 'exp_other', date: '2026-11-20', account: 'cash' });
    const saved2 = await backup.saveLocal();
    check('第二次本机备份成功', saved2.error === null && saved2.data.total === 2, true);

    const slots = backup.listLocal().data;
    check('快照列表非空且带条数', slots.length === 2 && slots[0].count === slots[1].count + 1, true);

    // 恢复旧快照（index 1）→ 那笔 +100 的记录应消失
    const restored = await backup.restoreLocal(slots[1].index);
    check('本机快照恢复成功', restored.error === null && restored.data.restored === true, true);
    const afterRestore = await recordStore.list({});
    check('恢复后流水条数回到快照时点', afterRestore.data.length === slots[1].count - categories.data.length, true);
    check('恢复后的快照内容不含备份后新记的那笔', afterRestore.data.every(item => !(item.amount === 100 && item.date === '2026-11-20')), true);

    const badRestore = await backup.restoreLocal(99);
    check('不存在的快照被拒绝', badRestore.error !== null, true);

    /* ---------- 7. 云端优雅降级（mock 里没有 wx.cloud） ---------- */
    check('无云环境时 cloudAvailable 为 false', backup.cloudAvailable(), false);
    const pushResult = await backup.pushCloud();
    tally(pushResult.error !== null && pushResult.error.message.indexOf('云环境') !== -1, '无云环境上传给出明确提示', JSON.stringify(pushResult.error));
    const pullResult = await backup.pullCloud();
    check('无云环境下载给出明确提示', pullResult.error !== null, true);

    /* ---------- 2c. 共用余额工具：解析与批量保存 ---------- */
    const accountBaseline = require(path.join(root, 'utils/account-baseline'));
    const beforeBaselines = accountBaseline.readBaselines();
    check('parseAmount 空输入不修改', accountBaseline.parseAmount('', false), null);
    check('parseAmount 合法金额按分', accountBaseline.parseAmount('3250.00', false).cents, 325000);
    check('parseAmount ± 按钮负值', accountBaseline.parseAmount('500', true).cents, -50000);
    check('parseAmount 手写负号', accountBaseline.parseAmount('-12.34', false).cents, -1234);
    check('parseAmount 非法返回 false', accountBaseline.parseAmount('12.3.4', false), false);
    const mixSaved = accountBaseline.saveBaselines([
        { id: 'cash', text: '100.00', negative: false },
        { id: 'wechat', text: '', negative: false },
    ]);
    tally(mixSaved.ok && mixSaved.saved === 1 && mixSaved.invalid.length === 0,
        '批量保存只写入填了数字的账户', JSON.stringify(mixSaved));
    check('填了的账户基准生效', accountBaseline.readBaselines().cash.amount, 10000);
    check('留空账户基准不变', JSON.stringify(accountBaseline.readBaselines().wechat),
        JSON.stringify(beforeBaselines.wechat || undefined));
    const badSaved = accountBaseline.saveBaselines([
        { id: 'cash', text: '999.00', negative: false },
        { id: 'alipay', text: 'abc', negative: false },
    ]);
    tally(badSaved.ok === false && badSaved.invalid.indexOf('alipay') !== -1,
        '任一输入非法则整批不落盘', JSON.stringify(badSaved));
    check('非法批次未改动已有基准', accountBaseline.readBaselines().cash.amount, 10000);
    const noneSaved = accountBaseline.saveBaselines([{ id: 'cash', text: '', negative: false }]);
    tally(noneSaved.ok && noneSaved.saved === 0, '全部留空不写盘', JSON.stringify(noneSaved));
    accountBaseline.writeBaselines(beforeBaselines);

    /* ---------- 2d. 账户设置页：输入链路（22:30「无法修改」回归） ----------
     * 旧实现 handleInput 每敲一个字符都全量 setData({ rows }) 替换 wx:for 数组，
     * WebView / Skyline 下 input 是原生组件，列表重绘会收起键盘、冲掉输入值。
     * 新实现必须：精确路径局部更新 + _inputs 缓存 + 失焦兜底 + 异步不覆盖。 */
    tally(accountJs.indexOf('setData({ rows });') === -1
        && accountJs.indexOf("dataPatch['rows[' + idx + '].' + key]") !== -1,
        'patchRow 用精确路径局部更新，不全量替换 rows 数组', 'account.js 仍有全量 setData({ rows })');
    tally(accountJs.indexOf('this._dirty') !== -1
        && accountJs.indexOf('gen !== this._loadGen') !== -1,
        '异步 loadRows 不得覆盖未保存输入', '缺 _dirty / loadGen 保护');
    tally(accountWxml.indexOf('bindblur="handleBlur"') !== -1
        && accountWxml.indexOf('bindconfirm="handleBlur"') !== -1
        && accountWxml.indexOf('cursor-spacing="24"') !== -1
        && accountWxml.indexOf('focus="{{item.focus}}"') !== -1,
        '输入框有失焦兜底 / 完成键 / 键盘间距 / 自动聚焦', 'account.wxml 缺输入兜底');
    tally(accountJs.indexOf('hasOwnProperty.call(inputs, row.id)') !== -1,
        '保存优先读输入缓存，bindinput 漏事件也能落盘', 'account.js 缺缓存兜底');
    tally(accountJs.indexOf('setTimeout(() => wx.navigateBack') === -1
        && accountJs.indexOf('wx.navigateBack({') !== -1
        && accountJs.indexOf('fail: () => { this.loadRows(); }') !== -1,
        '保存后立即返回，返回失败时就地刷新', 'account.js 仍是延迟 500ms 返回');

    let accountDef = null;
    const prevPage = global.Page;
    const prevToast = global.wx.showToast;
    global.Page = def => { accountDef = def; };
    global.wx.showToast = () => {};
    // 保留 no-op：handleSave 成功分支有 500ms 后 navigateBack，别让定时器打空函数
    global.wx.navigateBack = () => {};
    const accountModulePath = path.join(root, 'pages/account/account.js');
    delete require.cache[require.resolve(accountModulePath)];
    require(accountModulePath);
    global.Page = prevPage;
    const ap = Object.assign({}, accountDef, {
        data: {
            theme: 'light',
            rows: ['cash', 'wechat', 'alipay', 'bank'].map(id => ({
                id: id, input: '', negative: false, error: '', focus: false,
            })),
        },
        setData(patch) {
            Object.keys(patch).forEach(k => {
                const m = k.match(/^rows\[(\d+)\]\.(.+)$/);
                if (m) {
                    this.data.rows[Number(m[1])][m[2]] = patch[k];
                } else {
                    this.data[k] = patch[k];
                }
            });
        },
    });
    ap.onLoad({ id: '' });
    const rowsRef = ap.data.rows;
    ap.handleInput({ currentTarget: { dataset: { id: 'cash' } }, detail: { value: '3250' } });
    check('输入写入 data.rows[0].input', ap.data.rows[0].input, '3250');
    check('精确路径不替换 rows 数组引用', ap.data.rows === rowsRef, true);
    check('输入缓存同步', ap._inputs.cash, '3250');
    ap.handleBlur({ currentTarget: { dataset: { id: 'wechat' } }, detail: { value: '88.5' } });
    check('失焦兜底写入缓存', ap._inputs.wechat, '88.5');
    ap.handleSave();
    const afterSave = accountBaseline.readBaselines();
    check('bindinput 的现金金额落盘', afterSave.cash && afterSave.cash.amount, 325000);
    check('bindblur 兜底的微信金额落盘', afterSave.wechat && afterSave.wechat.amount, 8850);
    ap.handleClearTap({ currentTarget: { dataset: { id: 'cash' } } });
    check('清除后输入值为空', ap.data.rows[0].input, '');
    check('清除后缓存也为空', ap._inputs.cash, '');
    global.wx.showToast = prevToast;
    accountBaseline.writeBaselines(beforeBaselines);

    /* ---------- 汇总 ---------- */
    console.log('通过 ' + passed + ' 项，失败 ' + failed + ' 项');
    if (failed > 0) {
        process.exit(1);
    }
}

main().catch(error => {
    console.log('测试执行异常：' + (error && error.stack || error));
    process.exit(1);
});
