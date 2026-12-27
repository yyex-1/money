// 演示数据：给本地开发与验收准备一整年的流水，用来检查列表、统计、日历、预算、周期账是否都正常。
// 特性：
//   1. 确定性——固定随机种子，同一天生成的数据永远一致，方便截图对比与回归；
//   2. 覆盖广——13 个月、全部收支分类、1 分钱与万元单笔、40 字长备注、空备注、同日多笔；
//   3. 可回收——seed 覆盖写入而不是追加，点两次不会翻倍；clear 只清流水 / 预算 / 周期模板。
// 入口只在开发版与体验版露出（见 pages/mine），正式版不会写入任何演示内容。

const storage = require('./storage');
const format = require('./format');
const categoryStore = require('./category-store');
const recurringStore = require('./recurring-store');
const { STORAGE_KEYS, DEFAULT_CATEGORIES } = require('./constants');

const MONTH_COUNT = 13;
const SEED = 20260117;
const BASE_TIME = 1700000000000;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

// 40 字上限的长备注：写入时由 record-store 截断，用来验证列表换行与详情展示
const LONG_NOTE = '和同事在公司楼下新开的川菜馆聚餐，人均一百二，味道比预期好，下次还会再去，推荐一下水煮鱼';

// 日常随机池：金额单位是分，产出时取整到 5 角，避免出现 31.77 这种不真实的数字
const RANDOM_POOL = [
    { categoryId: 'exp_food', notes: ['楼下早餐', '公司食堂', '牛肉面', '便利店饭团'], min: 800, max: 4200 },
    { categoryId: 'exp_food', notes: ['外卖 · 麻辣烫', '外卖 · 黄焖鸡', '外卖 · 寿司'], min: 2200, max: 5800 },
    { categoryId: 'exp_food', notes: ['瑞幸咖啡', '奶茶 · 三分糖'], min: 1200, max: 3200 },
    { categoryId: 'exp_transport', notes: ['打车回家', '共享单车月卡', '高铁票 · 短途'], min: 300, max: 15000 },
    { categoryId: 'exp_shopping', notes: ['超市采购', '日用品', '网购 · 数据线', '换季袜子'], min: 1500, max: 26000 },
    { categoryId: 'exp_fun', notes: ['电影 · 两张', '游戏充值', '周末爬山'], min: 3000, max: 18000 },
    { categoryId: 'exp_study', notes: ['买了一本书', '网课 · 一个月'], min: 3000, max: 12000 },
    { categoryId: 'exp_medical', notes: ['药店 · 感冒药', '洗牙'], min: 1800, max: 18000 },
    { categoryId: 'exp_gift', notes: ['同事生日礼物', '给爸妈的红包'], min: 5000, max: 30000 },
    { categoryId: 'exp_other', notes: ['快递到付', '洗车'], min: 500, max: 8000 },
    { categoryId: 'demo_pet', notes: ['猫砂 · 两袋', '驱虫药', '猫粮 · 5kg'], min: 3000, max: 22000 },
];

// 自定义分类：用来验证「可改名 / 可隐藏 / 有流水时不可删除」这条链路
const EXTRA_CATEGORY = {
    id: 'demo_pet',
    type: 'expense',
    name: '宠物',
    icon: '🐱',
    color: '#7D8B99',
    sort: 11,
    hidden: false,
    builtin: false,
};

function build(todayText) {
    const today = DATE_PATTERN.test(String(todayText)) ? String(todayText) : format.currentDate();
    const currentMonth = today.slice(0, 7);
    const todayDay = Number(today.slice(8, 10));
    const rand = createRandom(SEED);

    const months = [];
    for (let i = MONTH_COUNT - 1; i >= 0; i -= 1) {
        months.push(format.shiftMonth(currentMonth, -i));
    }

    const drafts = [];
    months.forEach(month => {
        const ctx = {
            month,
            currentMonth,
            isCurrent: month === currentMonth,
            todayDay,
            rand,
        };
        pushAll(drafts, fixedEntries(ctx));
        pushAll(drafts, specialEntries(ctx));
        pushAll(drafts, randomEntries(ctx));
    });

    // 双保险：未来日期不落库，否则首页「本月」会出现还没发生的账
    const records = drafts
        .filter(item => item.date <= today)
        .sort(compareDraft)
        .map((item, index) => ({
            id: 'demo-' + pad4(index + 1),
            type: item.type,
            amount: item.amount,
            categoryId: item.categoryId,
            note: String(item.note || '').slice(0, 40),
            date: item.date,
            sourceId: '',
            createdAt: BASE_TIME + index * 1000,
            updatedAt: BASE_TIME + index * 1000,
        }));

    return {
        records,
        budget: buildBudget(),
        recurring: buildRecurring(currentMonth, todayDay),
        goals: buildFullGoals(currentMonth),
        meta: describe(records, months),
    };
}

/* ---------- 50 条精选数据集 ---------- */
// 另一套「刚好够用」的数据：不是从上面 210 笔里截一段，而是重新排的 50 笔。
// 设计约束：6 个月（趋势图正好 6 格）、16 个分类全部出现（15 个内置 + 自定义「宠物」）、
// 0.01 元 / 6,800 大额 / 40 字长备注 / 空备注 / 同日 3 笔 / 2 笔周期来源流水，
// 本月预算能同时看到「超支 / 接近 / 安全 / 未设额度」四种状态。
// 本月 26 笔用「距今几天」定位，任何一天运行都能落到今天及以前；往月 24 笔用「距今几个月」定位。

const FIFTY_TOTAL = 50;

// 本月：back 是距今天几天（0 = 今天），保证不会写进未来
const FIFTY_CURRENT = [
    { back: 16, type: 'expense', categoryId: 'exp_home', amount: 320000, note: '房租 · 一室一厅' },
    { back: 15, type: 'expense', categoryId: 'exp_other', amount: 1, note: '一分钱测试' },
    { back: 14, type: 'expense', categoryId: 'exp_shopping', amount: 23680, note: '超市采购' },
    { back: 13, type: 'expense', categoryId: 'exp_phone', amount: 5900, note: '手机套餐' },
    { back: 13, type: 'expense', categoryId: 'exp_transport', amount: 20000, note: '地铁卡充值' },
    { back: 12, type: 'expense', categoryId: 'exp_shopping', amount: 129900, note: '羽绒服 · 换季' },
    { back: 11, type: 'expense', categoryId: 'exp_fun', amount: 7600, note: '电影 · 两张' },
    { back: 11, type: 'income', categoryId: 'inc_redpack', amount: 20000, note: '朋友还的红包' },
    { back: 10, type: 'income', categoryId: 'inc_salary', amount: 1850000, salary: true },
    { back: 10, type: 'expense', categoryId: 'exp_home', amount: 18760, note: '水电燃气' },
    { back: 9, type: 'expense', categoryId: 'exp_fun', amount: 19900, note: '健身房月卡', sourceId: 'demo-tpl-fitness' },
    { back: 8, type: 'expense', categoryId: 'exp_transport', amount: 2680, note: '打车 · 加班回家' },
    { back: 8, type: 'expense', categoryId: 'exp_medical', amount: 38000, note: '洗牙' },
    { back: 7, type: 'expense', categoryId: 'exp_shopping', amount: 680000, note: '换了台手机' },
    { back: 6, type: 'expense', categoryId: 'exp_gift', amount: 66000, note: '给爸妈的红包' },
    { back: 6, type: 'income', categoryId: 'inc_invest', amount: 32650, note: '基金分红' },
    { back: 5, type: 'expense', categoryId: 'exp_study', amount: 4500, note: '买了一本书' },
    { back: 5, type: 'expense', categoryId: 'exp_other', amount: 1500, note: '快递到付' },
    { back: 4, type: 'income', categoryId: 'inc_parttime', amount: 80000, note: '写稿 · 一篇' },
    { back: 3, type: 'expense', categoryId: 'demo_pet', amount: 12900, note: '🐱 猫粮 + 猫砂' },
    { back: 2, type: 'expense', categoryId: 'exp_phone', amount: 2500, note: '视频会员', sourceId: 'demo-tpl-video' },
    { back: 1, type: 'expense', categoryId: 'exp_food', amount: 1250, note: '早餐 · 豆浆油条' },
    { back: 1, type: 'expense', categoryId: 'exp_food', amount: 18600, note: LONG_NOTE },
    { back: 0, type: 'expense', categoryId: 'exp_food', amount: 3800, note: '午饭 · 猪脚饭' },
    { back: 0, type: 'expense', categoryId: 'exp_other', amount: 2200, note: '' },
    { back: 0, type: 'expense', categoryId: 'exp_transport', amount: 2680, note: '打车 · 加班回家' },
];

// 往月：offset 是距今几个月（1 = 上月），day 是当月几日
const FIFTY_HISTORY = [
    { offset: 1, day: 1, type: 'expense', categoryId: 'exp_home', amount: 320000, note: '房租 · 一室一厅' },
    { offset: 1, day: 5, type: 'expense', categoryId: 'exp_phone', amount: 5900, note: '手机套餐' },
    { offset: 1, day: 8, type: 'expense', categoryId: 'exp_home', amount: 17600, note: '水电燃气' },
    { offset: 1, day: 10, type: 'income', categoryId: 'inc_salary', amount: 1850000, salary: true },
    { offset: 1, day: 12, type: 'expense', categoryId: 'exp_transport', amount: 20000, note: '地铁卡充值' },
    { offset: 1, day: 16, type: 'expense', categoryId: 'exp_food', amount: 32000, note: '同事聚餐 · 川菜' },
    { offset: 1, day: 22, type: 'income', categoryId: 'inc_other', amount: 46000, note: '差旅报销到账' },
    { offset: 1, day: 24, type: 'expense', categoryId: 'exp_other', amount: 8000, note: '洗车' },
    { offset: 1, day: 27, type: 'expense', categoryId: 'exp_study', amount: 29900, note: '网课 · 一个月' },
    { offset: 1, day: 29, type: 'expense', categoryId: 'exp_medical', amount: 6800, note: '药店 · 感冒药' },

    { offset: 2, day: 1, type: 'expense', categoryId: 'exp_home', amount: 320000, note: '房租 · 一室一厅' },
    { offset: 2, day: 6, type: 'expense', categoryId: 'exp_transport', amount: 15000, note: '高铁票 · 短途' },
    { offset: 2, day: 10, type: 'income', categoryId: 'inc_salary', amount: 1850000, salary: true },
    { offset: 2, day: 15, type: 'expense', categoryId: 'exp_fun', amount: 12800, note: '游戏充值' },
    { offset: 2, day: 20, type: 'expense', categoryId: 'exp_gift', amount: 30000, note: '同事生日礼物' },
    { offset: 2, day: 26, type: 'expense', categoryId: 'exp_shopping', amount: 9800, note: '日用品' },

    { offset: 3, day: 1, type: 'expense', categoryId: 'exp_home', amount: 300000, note: '房租（涨价前）' },
    { offset: 3, day: 10, type: 'income', categoryId: 'inc_salary', amount: 1850000, salary: true },
    { offset: 3, day: 16, type: 'expense', categoryId: 'exp_transport', amount: 15000, note: '高铁票 · 短途' },
    { offset: 3, day: 22, type: 'expense', categoryId: 'exp_fun', amount: 6000, note: '周末爬山' },

    { offset: 4, day: 1, type: 'expense', categoryId: 'exp_home', amount: 300000, note: '房租 · 一室一厅' },
    { offset: 4, day: 10, type: 'income', categoryId: 'inc_salary', amount: 1800000, salary: true },

    { offset: 5, day: 1, type: 'expense', categoryId: 'exp_home', amount: 300000, note: '房租 · 一室一厅' },
    { offset: 5, day: 10, type: 'income', categoryId: 'inc_salary', amount: 1800000, salary: true },
];

const FIFTY_MONTHS = 6;

function buildFifty(todayText) {
    const today = DATE_PATTERN.test(String(todayText)) ? String(todayText) : format.currentDate();
    const currentMonth = today.slice(0, 7);
    const todayDay = Number(today.slice(8, 10));

    const months = [];
    for (let i = FIFTY_MONTHS - 1; i >= 0; i -= 1) {
        months.push(format.shiftMonth(currentMonth, -i));
    }

    const drafts = [];

    // 本月：距今 back 天。若今天是月初，往回压到 1 号，宁可同日多笔也不写未来日期
    FIFTY_CURRENT.forEach(entry => {
        const day = Math.max(1, todayDay - entry.back);
        drafts.push(Object.assign({}, entry, {
            date: currentMonth + '-' + format.pad2(day),
            seq: 100 - entry.back,
        }));
    });

    FIFTY_HISTORY.forEach(entry => {
        const month = format.shiftMonth(currentMonth, -entry.offset);
        const day = Math.min(entry.day, daysOfMonth(month));
        drafts.push(Object.assign({}, entry, {
            date: month + '-' + format.pad2(day),
            seq: entry.day,
        }));
    });

    const records = drafts
        .filter(item => item.date <= today)
        .sort(compareDraft)
        .map((item, index) => ({
            id: 'fifty-' + pad2(index + 1),
            type: item.type,
            amount: item.amount,
            categoryId: item.categoryId,
            note: noteOf(item),
            date: item.date,
            sourceId: item.sourceId || '',
            createdAt: BASE_TIME + index * 1000,
            updatedAt: BASE_TIME + index * 1000,
        }));

    return {
        records,
        budget: fiftyBudget(),
        recurring: fiftyRecurring(currentMonth),
        goals: buildFiftyGoals(currentMonth),
        meta: describe(records, months),
    };
}

// 工资备注跟着月份走，跨月运行时不会写成「11月工资」
function noteOf(entry) {
    if (entry.salary) {
        return Number(entry.date.slice(5, 7)) + '月工资';
    }
    return String(entry.note || '').slice(0, 40);
}

// 预算故意让居住超支、购物贴近上限、餐饮交通学习安全、其余分类不设额度
function fiftyBudget() {
    return {
        total: 1200000,
        categoryLimits: {
            exp_home: 330000,
            exp_shopping: 900000,
            exp_food: 50000,
            exp_transport: 50000,
            exp_study: 20000,
        },
    };
}

// 两个模板「本月已生成」（对应上面 sourceId 的两笔流水，运行 materialize 不会重复补），
// 一个模板已过期。周期页因此能看到「下次 x 月 x 日 / 已结束」两种状态。
function fiftyRecurring(currentMonth) {
    const now = BASE_TIME + 900000;
    const lastMonth = format.shiftMonth(currentMonth, -1);
    return [
        {
            id: 'demo-tpl-fitness',
            type: 'expense',
            categoryId: 'exp_fun',
            amount: 19900,
            note: '健身房月卡',
            dayOfMonth: 8,
            startMonth: currentMonth,
            endMonth: '',
            lastRunMonth: currentMonth,
            enabled: true,
            createdAt: now,
            updatedAt: now,
        },
        {
            id: 'demo-tpl-video',
            type: 'expense',
            categoryId: 'exp_phone',
            amount: 2500,
            note: '视频会员',
            dayOfMonth: 15,
            startMonth: currentMonth,
            endMonth: '',
            lastRunMonth: currentMonth,
            enabled: true,
            createdAt: now + 1,
            updatedAt: now + 1,
        },
        {
            id: 'demo-tpl-salary',
            type: 'income',
            categoryId: 'inc_salary',
            amount: 1850000,
            note: '工资（模板已到期）',
            dayOfMonth: 10,
            startMonth: format.shiftMonth(currentMonth, -6),
            endMonth: lastMonth,
            lastRunMonth: lastMonth,
            enabled: true,
            createdAt: now + 2,
            updatedAt: now + 2,
        },
    ];
}

/* ---------- 三类数据 ---------- */

// 每月固定：房租、话费、水电、工资、通勤。真实账本里这几笔几乎每月都出现
function fixedEntries(ctx) {
    const monthIndex = Number(ctx.month.slice(5, 7));
    const label = monthIndex + '月';
    const water = 16000 + ((monthIndex * 730) % 4200);
    return [
        { day: 1, type: 'expense', categoryId: 'exp_home', amount: 420000, note: '房租 · 一室一厅' },
        { day: 5, type: 'expense', categoryId: 'exp_phone', amount: 5900, note: '手机套餐' },
        { day: 8, type: 'expense', categoryId: 'exp_home', amount: water, note: '水电燃气' },
        { day: 10, type: 'income', categoryId: 'inc_salary', amount: 1850000, note: label + '工资' },
        { day: 12, type: 'expense', categoryId: 'exp_transport', amount: 20000, note: '地铁卡充值' },
    ].map(item => withDate(item, ctx));
}

// 特殊月份：年终奖、春节、换手机、省钱月、宠物、月末最后一笔，以及本月的一批边界值
function specialEntries(ctx) {
    const offset = monthOffset(ctx.month, ctx.currentMonth);
    const list = [];

    if (offset === -11) {
        list.push({ day: 28, type: 'income', categoryId: 'inc_salary', amount: 3000000, note: '年终奖 · 十三薪' });
    }
    if (offset === -9) {
        list.push({ day: 3, type: 'income', categoryId: 'inc_redpack', amount: 20000, note: '春节红包' });
        list.push({ day: 3, type: 'income', categoryId: 'inc_redpack', amount: 8800, note: '长辈给的压岁钱' });
        list.push({ day: 4, type: 'expense', categoryId: 'exp_gift', amount: 66000, note: '给爸妈的红包' });
        list.push({ day: 11, type: 'expense', categoryId: 'exp_shopping', amount: 30000, note: '年货 · 坚果礼盒' });
    }
    if (offset === -5) {
        list.push({ day: 18, type: 'expense', categoryId: 'exp_other', amount: 1280000, note: '换了台手机' });
    }
    if (offset === -4) {
        list.push({ day: 22, type: 'income', categoryId: 'inc_other', amount: 46000, note: '差旅报销到账' });
    }
    if (offset === -2) {
        list.push({ day: 20, type: 'expense', categoryId: 'demo_pet', amount: 12900, note: '🐱 猫粮 + 猫砂' });
    }
    if (offset === -1) {
        list.push({ day: 31, type: 'expense', categoryId: 'exp_transport', amount: 2680, note: '末班地铁' });
    }

    if (ctx.isCurrent) {
        list.push({ day: 2, type: 'expense', categoryId: 'exp_other', amount: 1, note: '一分钱测试' });
        list.push({ day: 6, type: 'expense', categoryId: 'exp_shopping', amount: 129900, note: '羽绒服 · 换季' });
        list.push({ day: 9, type: 'expense', categoryId: 'exp_food', amount: 18600, note: LONG_NOTE });
        list.push({ day: 11, type: 'income', categoryId: 'inc_redpack', amount: 20000, note: '朋友还的红包' });
        list.push({ day: 13, type: 'expense', categoryId: 'exp_shopping', amount: 680000, note: '换了台手机' });
        list.push({ day: 15, type: 'income', categoryId: 'inc_invest', amount: 32650, note: '基金分红' });
        list.push({ day: 16, type: 'income', categoryId: 'inc_parttime', amount: 80000, note: '写稿 · 一篇' });
        // 今天三笔，用来验证同一天的分组与日小计
        list.push({ day: ctx.todayDay, type: 'expense', categoryId: 'exp_food', amount: 1250, note: '早餐 · 豆浆油条' });
        list.push({ day: ctx.todayDay, type: 'expense', categoryId: 'exp_food', amount: 3800, note: '午饭 · 猪脚饭' });
        list.push({ day: ctx.todayDay, type: 'expense', categoryId: 'exp_transport', amount: 2680, note: '打车 · 加班回家' });
    }

    return list.map(item => withDate(item, ctx));
}

function randomEntries(ctx) {
    const offset = monthOffset(ctx.month, ctx.currentMonth);
    const count = offset === -8 ? 5 : (ctx.isCurrent ? 9 : ctx.rand.int(8, 13));
    const maxDay = ctx.isCurrent ? Math.max(2, ctx.todayDay - 1) : daysOfMonth(ctx.month);
    const list = [];
    for (let i = 0; i < count; i += 1) {
        const item = ctx.rand.pick(RANDOM_POOL);
        const raw = ctx.rand.int(item.min, item.max);
        list.push({
            day: ctx.rand.int(2, maxDay),
            type: 'expense',
            categoryId: item.categoryId,
            amount: Math.max(50, Math.round(raw / 50) * 50),
            // 留一部分不写备注，验证列表在「只有分类没有备注」时的排版
            note: ctx.rand.next() < 0.18 ? '' : ctx.rand.pick(item.notes),
        });
    }
    return list.map(entry => withDate(entry, ctx));
}

/* ---------- 预算与周期模板 ---------- */

// 预算故意设成「会超支」：居住超、购物与餐饮逼近 80% 以上、交通与学习安全，
// 这样预算页的三种颜色与「未设额度」行都能看到
function buildBudget() {
    return {
        total: 1200000,
        categoryLimits: {
            exp_home: 430000,
            exp_shopping: 900000,
            exp_food: 50000,
            exp_transport: 50000,
            exp_study: 30000,
        },
    };
}

// 三个模板正好覆盖 materialize 的三条分支：本月生成 / 还没到日子 / 已过期跳过
function buildRecurring(currentMonth, todayDay) {
    const futureDay = todayDay >= 28 ? 31 : todayDay + 1;
    const now = BASE_TIME + 900000;
    return [
        {
            id: 'demo-tpl-fitness',
            type: 'expense',
            categoryId: 'exp_fun',
            amount: 19900,
            note: '健身房月卡',
            dayOfMonth: 8,
            startMonth: format.shiftMonth(currentMonth, -2),
            endMonth: '',
            lastRunMonth: '',
            enabled: true,
            createdAt: now,
            updatedAt: now,
        },
        {
            id: 'demo-tpl-video',
            type: 'expense',
            categoryId: 'exp_phone',
            amount: 2500,
            note: '视频会员',
            dayOfMonth: futureDay,
            startMonth: format.shiftMonth(currentMonth, -2),
            endMonth: '',
            lastRunMonth: '',
            enabled: true,
            createdAt: now + 1,
            updatedAt: now + 1,
        },
        {
            id: 'demo-tpl-salary',
            type: 'income',
            categoryId: 'inc_salary',
            amount: 1850000,
            note: '工资（模板已到期）',
            dayOfMonth: 10,
            startMonth: format.shiftMonth(currentMonth, -6),
            endMonth: format.shiftMonth(currentMonth, -1),
            lastRunMonth: '',
            enabled: true,
            createdAt: now + 2,
            updatedAt: now + 2,
        },
    ];
}

/* ---------- 目标数据集 ---------- */
// 目标刻意凑齐全部状态，这样进「目标页 / 明细 / 统计 / 日历 / 记一笔」都能看到不同分支：
//   进行中·存钱有目标 / 进行中·省钱在额度内 / 进行中·已经超线 / 已达成（进度冻结在达成日）/
//   到期未达成 / 到期已守住 / 到期已超支 / 未开始（起始日在未来）/ 不设金额只记攒了多少。
// 全部用「距今几个月」定位，任何一天运行都成立；id 带 demo-goal- 前缀，清空时只回收这些。

const GOAL_PREFIX = 'demo-goal-';

function monthStart(month) {
    return month + '-01';
}

function monthEnd(month) {
    return month + '-' + pad2(daysOfMonth(month));
}

function goalOf(key, title, kind, target, startDate, endDate, stamp) {
    return {
        id: GOAL_PREFIX + key,
        title,
        kind,
        target,
        startDate,
        endDate,
        createdAt: startDate,
        updatedAt: stamp,
    };
}

function buildFiftyGoals(currentMonth) {
    const year = currentMonth.slice(0, 4);
    const stamp = BASE_TIME + 950000;
    const last = format.shiftMonth(currentMonth, -1);
    const prev = format.shiftMonth(currentMonth, -2);
    const next = format.shiftMonth(currentMonth, 1);
    return [
        // 三个月前开始、不设终止日：结余早就超过 5,000，进度冻结在攒够那天
        goalOf('trip', '旅行基金', 'save', 500000, monthStart(format.shiftMonth(currentMonth, -3)), '', stamp),
        // 本月到月底：还在进行中，进度条走了一小段
        goalOf('laptop', '换台新电脑', 'save', 2000000, monthStart(currentMonth), monthEnd(next), stamp),
        // 本月花销上限 1.5 万：已经花了一万三，贴近上限（黄色预警）
        goalOf('month-cap', '本月花销不超 1.5 万', 'spend', 1500000, monthStart(currentMonth), monthEnd(currentMonth), stamp),
        // 本月零花上限 1,000：早就超了（红色）
        goalOf('pocket-cap', '本月零花上限 1000', 'spend', 100000, monthStart(currentMonth), monthEnd(currentMonth), stamp),
        // 不设金额：只记录今年一共攒了多少
        goalOf('year-save', '今年攒了多少', 'save', 0, year + '-01-01', year + '-12-31', stamp),
        // 上月到期、目标五万没攒到：未达成
        goalOf('last-trip', '上月的旅行基金', 'save', 5000000, monthStart(prev), monthEnd(last), stamp),
        // 上月到期、花销上限一万：守住了
        goalOf('last-cap', '上月花销上限 1 万', 'spend', 1000000, monthStart(prev), monthEnd(last), stamp),
        // 起始日在明年：未开始
        goalOf('next-year', '明年的旅行', 'save', 3000000, (Number(year) + 1) + '-01-01', '', stamp),
    ];
}

function buildFullGoals(currentMonth) {
    const year = currentMonth.slice(0, 4);
    const stamp = BASE_TIME + 950000;
    return [
        goalOf('trip', '旅行基金', 'save', 500000, monthStart(format.shiftMonth(currentMonth, -3)), '', stamp),
        goalOf('month-cap', '本月花销上限', 'spend', 1500000, monthStart(currentMonth), monthEnd(currentMonth), stamp),
        goalOf('year-save', '今年攒了多少', 'save', 0, year + '-01-01', year + '-12-31', stamp),
        goalOf('next-year', '明年的旅行', 'save', 3000000, (Number(year) + 1) + '-01-01', '', stamp),
    ];
}

/* ---------- 写入与清除 ---------- */

/* 目标写入：只替换演示自己种的那批（demo-goal- 前缀），用户自己立的目标原样保留 */
function writeGoals(goals) {
    const read = storage.readArray(STORAGE_KEYS.GOALS);
    const existing = (Array.isArray(read.value) ? read.value : [])
        .filter(item => item && String(item.id || '').indexOf(GOAL_PREFIX) !== 0);
    return storage.writeArray(STORAGE_KEYS.GOALS, existing.concat(goals));
}

/* 内置分类颜色刷成当前色板：旧存储里已经种过分类，颜色留在 storage，
 * 不刷的话环形图与分类图标还是旧灰蓝。只改颜色，不动名称/图标/排序。 */
function refreshBuiltinColors() {
    const read = storage.readArray(STORAGE_KEYS.CATEGORIES);
    if (!read.ok) {
        return Promise.resolve();
    }
    const byId = {};
    DEFAULT_CATEGORIES.forEach(category => {
        byId[category.id] = category.color;
    });
    let changed = false;
    read.value.forEach(category => {
        if (byId[category.id] && category.color !== byId[category.id]) {
            category.color = byId[category.id];
            changed = true;
        }
    });
    if (!changed) {
        return Promise.resolve();
    }
    storage.writeArray(STORAGE_KEYS.CATEGORIES, read.value);
    return Promise.resolve();
}

function seed(preset) {
    const key = preset === 'fifty' ? 'fifty' : 'full';
    return Promise.resolve()
        .then(() => {
            categoryStore.ensureSeed();
            ensureExtraCategory();
            return refreshBuiltinColors().then(() => {
                const today = format.currentDate();
                const bundle = key === 'fifty' ? buildFifty(today) : build(today);

                const writeRecords = storage.writeArray(STORAGE_KEYS.RECORDS, bundle.records);
                if (!writeRecords.ok) {
                    return fail(writeRecords.message);
                }
                const writeRecurring = storage.writeArray(STORAGE_KEYS.RECURRING, bundle.recurring);
                if (!writeRecurring.ok) {
                    return fail(writeRecurring.message);
                }
                const writeBudget = storage.writeObject(STORAGE_KEYS.BUDGET, {
                    total: bundle.budget.total,
                    categoryLimits: bundle.budget.categoryLimits,
                    updatedAt: Date.now(),
                });
                if (!writeBudget.ok) {
                    return fail(writeBudget.message);
                }
                const writeGoal = writeGoals(bundle.goals);
                if (!writeGoal.ok) {
                    return fail(writeGoal.message);
                }

                // 立刻跑一次周期账，让「周期记账」不用等切后台就能看到成果
                return recurringStore.materialize(bundle.meta.lastMonth, { today }).then(result => {
                    const autoCreated = result.error || !result.data ? 0 : result.data.created;
                    return {
                        data: {
                            seeded: bundle.records.length,
                            autoCreated,
                            goals: bundle.goals.length,
                            total: bundle.records.length + autoCreated,
                            meta: bundle.meta,
                        },
                        error: null,
                    };
                });
            });
        })
        .catch(error => ({
            data: null,
            error: {
                code: 'CLIENT_EXCEPTION',
                message: error && error.message ? error.message : '演示数据写入失败',
            },
        }));
}

function clear() {
    try {
        storage.writeArray(STORAGE_KEYS.RECORDS, []);
        storage.writeArray(STORAGE_KEYS.RECURRING, []);
        storage.remove(STORAGE_KEYS.BUDGET);
        // 目标只回收演示自己种的那几个，用户手动立的保留
        const readGoals = storage.readArray(STORAGE_KEYS.GOALS);
        if (Array.isArray(readGoals.value) && readGoals.value.some(item => item && String(item.id || '').indexOf(GOAL_PREFIX) === 0)) {
            storage.writeArray(STORAGE_KEYS.GOALS, readGoals.value.filter(item => !item || String(item.id || '').indexOf(GOAL_PREFIX) !== 0));
        }
        // 只回收演示自己加的那个自定义分类，用户原有分类一个都不动
        const read = storage.readArray(STORAGE_KEYS.CATEGORIES);
        if (Array.isArray(read.value) && read.value.some(item => item && item.id === EXTRA_CATEGORY.id)) {
            storage.writeArray(STORAGE_KEYS.CATEGORIES, read.value.filter(item => !item || item.id !== EXTRA_CATEGORY.id));
        }
        return Promise.resolve({ data: { cleared: true }, error: null });
    } catch (error) {
        return Promise.resolve({
            data: null,
            error: { code: 'CLIENT_EXCEPTION', message: '演示数据清除失败' },
        });
    }
}

// 给入口文案用：不写入，只算一遍规模
function preview(preset) {
    const bundle = preset === 'fifty' ? buildFifty() : build();
    return Object.assign({}, bundle.meta, { goals: bundle.goals.length });
}

/* ---------- 内部工具 ---------- */

function ensureExtraCategory() {
    const read = storage.readArray(STORAGE_KEYS.CATEGORIES);
    const items = Array.isArray(read.value) ? read.value : [];
    if (items.some(item => item && item.id === EXTRA_CATEGORY.id)) {
        return;
    }
    storage.writeArray(STORAGE_KEYS.CATEGORIES, items.concat([Object.assign({}, EXTRA_CATEGORY)]));
}

function withDate(entry, ctx) {
    const day = Math.min(entry.day, daysOfMonth(ctx.month));
    return Object.assign({}, entry, {
        date: ctx.month + '-' + format.pad2(day),
        seq: entry.day,
    });
}

function compareDraft(left, right) {
    if (left.date !== right.date) {
        return left.date < right.date ? -1 : 1;
    }
    return (left.seq || 0) - (right.seq || 0);
}

function pushAll(target, list) {
    list.forEach(item => target.push(item));
}

function daysOfMonth(month) {
    const year = Number(month.slice(0, 4));
    const monthIndex = Number(month.slice(5, 7));
    return new Date(year, monthIndex, 0).getDate();
}

// 两个月份相差几个月，用来做「相对本月」的特殊事件定位
function monthOffset(month, currentMonth) {
    const yearGap = (Number(month.slice(0, 4)) - Number(currentMonth.slice(0, 4))) * 12;
    return yearGap + (Number(month.slice(5, 7)) - Number(currentMonth.slice(5, 7)));
}

function pad4(value) {
    let text = String(value);
    while (text.length < 4) {
        text = '0' + text;
    }
    return text;
}

function pad2(value) {
    const text = String(value);
    return text.length < 2 ? '0' + text : text;
}

// 线性同余随机：不用 Math.random，保证每次生成完全一致
function createRandom(seed) {
    let state = Math.abs(Math.floor(seed)) % 2147483647 || 1;
    const next = () => {
        state = (state * 16807) % 2147483647;
        return (state - 1) / 2147483646;
    };
    return {
        next,
        int(min, max) {
            return min + Math.floor(next() * (max - min + 1));
        },
        pick(list) {
            return list[Math.floor(next() * list.length)];
        },
    };
}

function describe(records, months) {
    const seenMonth = {};
    const seenCategory = {};
    let expenseCount = 0;
    let incomeCount = 0;
    let expense = 0;
    let income = 0;
    let maxAmount = 0;
    let minAmount = 0;
    let longestNote = 0;
    let maxDate = '';
    let minDate = '';

    records.forEach(record => {
        seenMonth[record.date.slice(0, 7)] = true;
        seenCategory[record.categoryId] = true;
        if (record.type === 'income') {
            incomeCount += 1;
            income += record.amount;
        } else {
            expenseCount += 1;
            expense += record.amount;
        }
        maxAmount = Math.max(maxAmount, record.amount);
        minAmount = minAmount === 0 ? record.amount : Math.min(minAmount, record.amount);
        longestNote = Math.max(longestNote, record.note.length);
        if (maxDate === '' || record.date > maxDate) {
            maxDate = record.date;
        }
        if (minDate === '' || record.date < minDate) {
            minDate = record.date;
        }
    });

    return {
        total: records.length,
        months: Object.keys(seenMonth).length,
        monthCount: months.length,
        firstMonth: months[0],
        lastMonth: months[months.length - 1],
        firstDate: minDate,
        lastDate: maxDate,
        expenseCount,
        incomeCount,
        expense,
        income,
        expenseText: format.formatAmount(expense),
        incomeText: format.formatAmount(income),
        categoryCount: Object.keys(seenCategory).length,
        maxAmount,
        maxAmountText: format.formatAmount(maxAmount),
        minAmount,
        longestNote,
        budgetTotal: 1200000,
    };
}

function fail(message) {
    return {
        data: null,
        error: { code: 'CLIENT_EXCEPTION', message: message || '演示数据写入失败' },
    };
}

module.exports = {
    build,
    buildFifty,
    seed,
    clear,
    preview,
    LONG_NOTE,
    MONTH_COUNT,
    FIFTY_TOTAL,
    FIFTY_MONTHS,
};
