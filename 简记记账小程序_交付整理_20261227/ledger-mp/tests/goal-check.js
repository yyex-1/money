// 目标数据层专项测试：mock wx → 驱动 goal-store 的增删与进度推算。
// 锁住的行为：自选起止日期、攒够即终止并冻结进度、不设目标额只记录攒了多少、
// 到期判定守没守住、旧版按月数据迁移、区间与月份交叠判断。
const path = require('path');

const root = path.join(__dirname, '..');

/* ---------- mock wx：内存版 storage ---------- */
const mem = {};
global.wx = {
    getStorageSync: key => mem[key],
    setStorageSync: (key, value) => { mem[key] = value; },
    removeStorageSync: key => { delete mem[key]; },
};

const goalStore = require(path.join(root, 'utils/goal-store'));
const { STORAGE_KEYS } = require(path.join(root, 'utils/constants'));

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

const RECORDS = [
    { type: 'expense', amount: 30000, date: '2026-11-05' },
    { type: 'income', amount: 120000, date: '2026-11-10' },
    { type: 'expense', amount: 50000, date: '2026-11-12' },
    { type: 'income', amount: 100000, date: '2026-11-20' },
    { type: 'income', amount: 50000, date: '2026-11-25' },
];

async function main() {
    mem[STORAGE_KEYS.GOALS] = [];

    /* ---------- 1. 创建与校验 ---------- */
    const r1 = await goalStore.create({ title: '', kind: 'save', target: 100, startDate: '2026-11-01' });
    check('空标题被拒绝', r1.error !== null, true);

    const r2 = await goalStore.create({ title: '随便', kind: 'other', target: 100, startDate: '2026-11-01' });
    check('非法类型被拒绝', r2.error !== null, true);

    const r3 = await goalStore.create({ title: '餐饮不超', kind: 'spend', target: 0, startDate: '2026-11-01' });
    check('省钱目标没金额被拒绝', r3.error !== null && r3.error.code === 'INVALID_AMOUNT', true);

    const r4 = await goalStore.create({
        title: '倒着来', kind: 'save', target: 50000, startDate: '2026-11-20', endDate: '2026-11-10',
    });
    check('终止日早于起始日被拒绝', r4.error !== null && r4.error.code === 'INVALID_RANGE', true);

    const r5 = await goalStore.create({
        title: '日期坏', kind: 'save', target: 50000, startDate: '2026-11-01', endDate: '2026-13-01',
    });
    check('非法终止日被拒绝', r5.error !== null && r5.error.code === 'INVALID_DATE', true);

    const r6 = await goalStore.create({
        title: '旅行基金', kind: 'save', target: 100000,
        startDate: '2026-11-01', endDate: '2026-12-31', createdAt: '2026-11-01',
    });
    check('自选区间的目标可创建', r6.error === null && r6.data.endDate === '2026-12-31', true);
    check('目标 id 已生成', /^goal-/.test(r6.data.id), true);

    const r7 = await goalStore.create({ title: '不设金额', kind: 'save', target: 0, startDate: '2026-11-01' });
    check('存钱目标可以不填金额', r7.error === null && r7.data.target === 0, true);
    check('不填终止日 = 空字符串', r7.data.endDate, '');

    const saveGoal = r6.data;

    /* ---------- 2. 存钱目标：攒够即终止，进度冻结在达成日 ---------- */
    const saveRow = goalStore.decorate([saveGoal], RECORDS, '2026-11-30')[0];
    check('存钱目标进度 = 区间内收入-支出', saveRow.progress, 140000);
    check('攒够那天记为完成日', saveRow.completedAt, '2026-11-20');
    check('攒够后不再计入后面的流水', saveRow.progress, 140000);
    check('状态为已达成', saveRow.stateText, '已达成');
    check('百分比钳到 100', saveRow.percent, 100);
    check('达成用绿色进度条', saveRow.barColor, '#2E9E77');
    check('有日期区间文案', saveRow.rangeText, '11月1日 — 12月31日');
    check('行尾写达成日', saveRow.footText, '11月20日 达成');

    /* ---------- 3. 不设终止日：一直跑到攒够为止 ---------- */
    const openGoal = { id: 'g-open', title: '三年一百万', kind: 'save', target: 300000, startDate: '2026-11-01', endDate: '', createdAt: '2026-11-01' };
    const openRow = goalStore.decorate([openGoal], RECORDS, '2026-11-30')[0];
    check('不设终止日仍在进行中', openRow.stateText, '进行中');
    check('不设终止日文案', openRow.rangeText, '11月1日 起');
    check('不设终止日剩余文案', openRow.deadlineText, '不设终止日');
    check('未达成时算出差额', openRow.gapText, '还差 ¥1,100.00');

    /* ---------- 4. 不设目标额：到期只记录攒了多少 ---------- */
    const recordOnly = { id: 'g-rec', title: '随手攒', kind: 'save', target: 0, startDate: '2026-11-01', endDate: '2026-11-30', createdAt: '2026-11-01' };
    const recRow = goalStore.decorate([recordOnly], RECORDS, '2026-12-05')[0];
    check('不设目标额累计全部结余', recRow.progress, 190000);
    check('到期状态为已结束', recRow.stateText, '已结束');
    check('不算没达成', recRow.failed, false);
    check('没有百分比', recRow.percentText, '记录中');
    check('没有进度条宽度', recRow.barWidth, '0%');
    check('到期文案带日期', recRow.footText, '11月30日 结束');

    /* ---------- 5. 设了目标额但到期没攒够 ---------- */
    const missGoal = { id: 'g-miss', title: '半年存五万', kind: 'save', target: 500000, startDate: '2026-11-01', endDate: '2026-11-30', createdAt: '2026-11-01' };
    const missRow = goalStore.decorate([missGoal], RECORDS, '2026-12-05')[0];
    check('到期没攒够 = 未达成', missRow.stateText, '未达成');
    check('未达成写入结尾', missRow.footText, '11月30日 到期未达成');
    check('未达成不是成功态', missRow.done, false);

    /* ---------- 6. 省钱目标：范围内支出 vs 上限 ---------- */
    const spendGoal = { id: 'g-spend', title: '餐饮不超八百', kind: 'spend', target: 100000, startDate: '2026-11-01', endDate: '2026-11-30', createdAt: '2026-11-01' };
    const spendMid = goalStore.decorate([spendGoal], RECORDS, '2026-11-20')[0];
    check('省钱目标进行中', spendMid.stateText, '进行中');
    check('省钱进度 = 区间内支出', spendMid.progress, 80000);
    check('没到期不判完成', spendMid.done, false);

    const spendEnd = goalStore.decorate([spendGoal], RECORDS, '2026-12-05')[0];
    check('到期守住 = 已守住', spendEnd.stateText, '已守住');
    check('守住记在终止日', spendEnd.completedAt, '2026-11-30');

    const overGoal = { id: 'g-over', title: '餐饮不超五百', kind: 'spend', target: 50000, startDate: '2026-11-01', endDate: '2026-11-30', createdAt: '2026-11-01' };
    const overRow = goalStore.decorate([overGoal], RECORDS, '2026-12-05')[0];
    check('到期超线 = 已超支', overRow.stateText, '已超支');
    check('超支不是成功态', overRow.done || overRow.failed, true);

    /* ---------- 7. 起始日在未来 ---------- */
    const futureGoal = { id: 'g-future', title: '下月开始', kind: 'save', target: 50000, startDate: '2026-12-01', endDate: '2026-12-31', createdAt: '2026-11-20' };
    const futureRow = goalStore.decorate([futureGoal], RECORDS, '2026-11-20')[0];
    check('未来起始日 = 未开始', futureRow.stateText, '未开始');
    check('未开始进度为 0', futureRow.percent, 0);
    check('未开始写开始日', futureRow.footText, '12月1日 开始');

    /* ---------- 8. 区间与月份交叠 ---------- */
    check('11 月与目标区间交叠', goalStore.overlapsMonth(saveGoal, '2026-11'), true);
    check('12 月与目标区间交叠', goalStore.overlapsMonth(saveGoal, '2026-12'), true);
    check('次年 1 月不在区间内', goalStore.overlapsMonth(saveGoal, '2027-01'), false);
    check('不设终止日一直交叠', goalStore.overlapsMonth(openGoal, '2030-05'), true);

    /* ---------- 9. 旧版按月数据迁移 ---------- */
    mem[STORAGE_KEYS.GOALS] = [{
        id: 'legacy-1', title: '十月存钱', kind: 'save', target: 60000, month: '2026-10', createdAt: '2026-10-01',
    }];
    const legacyList = await goalStore.list();
    check('旧数据仍可读出', legacyList.error === null && legacyList.data.length, 1);
    check('旧月份补成 1 日', legacyList.data[0].startDate, '2026-10-01');
    check('旧月份补成月末', legacyList.data[0].endDate, '2026-10-31');
    const legacyRow = goalStore.decorate(legacyList.data, [{ type: 'income', amount: 60000, date: '2026-10-15' }], '2026-11-01')[0];
    check('迁移后进度照常推算', legacyRow.stateText, '已达成');

    /* ---------- 10. 删除 ---------- */
    mem[STORAGE_KEYS.GOALS] = [];
    const created = await goalStore.create({ title: '待删除', kind: 'save', target: 10000, startDate: '2026-11-01' });
    const removed = await goalStore.remove(created.data.id);
    check('删除成功', removed.error === null && removed.data.removed, 1);
    const removedAgain = await goalStore.remove('goal-not-exist');
    check('重复删除报目标不存在', removedAgain.error !== null && removedAgain.error.code === 'NOT_FOUND', true);

    console.log('\n通过 ' + passed + ' 项，失败 ' + failed + ' 项');
    process.exit(failed > 0 ? 1 : 0);
}

main().catch(error => {
    console.log('异常中断：' + (error && error.message));
    process.exit(1);
});
