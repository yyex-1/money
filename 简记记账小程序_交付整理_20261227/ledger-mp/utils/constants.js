// 常量：收支类型、默认分类种子、可选 emoji、存储 key

const RECORD_TYPE = {
    EXPENSE: 'expense',
    INCOME: 'income',
    // 转账：自己的钱在账户间搬家，不计入收支与预算，只改账户余额
    TRANSFER: 'transfer',
};

const TYPE_TEXT = {
    expense: '支出',
    income: '收入',
    transfer: '转账',
};

// 轻量账户维度：不建账户实体，四个固定账户够覆盖「钱从哪儿花的」。
// 记录上只存 account id；历史记录没有这个字段，余额统计时跳过（不猜默认账户）。
// badge/tone/toneBg：色块徽章图标（emoji 在 Skyline 渲染模式下会变方框，
// 取证 2026-11-23，改用 CSS 徽章 + 汉字首字，任何渲染器都能画）。
const ACCOUNTS = [
    { id: 'cash', name: '现金', icon: '🪙', badge: '现', tone: '#A8722A', toneBg: 'rgba(168,114,42,0.14)' },
    { id: 'wechat', name: '微信', icon: '💬', badge: '微', tone: '#2E7D4F', toneBg: 'rgba(46,125,79,0.14)' },
    { id: 'alipay', name: '支付宝', icon: '🔷', badge: '支', tone: '#2F6FB2', toneBg: 'rgba(47,111,178,0.14)' },
    { id: 'bank', name: '银行卡', icon: '🏦', badge: '银', tone: '#6E5AA8', toneBg: 'rgba(110,90,168,0.14)' },
];

const ACCOUNT_IDS = ACCOUNTS.map(item => item.id);

const DEFAULT_ACCOUNT = 'wechat';

// 金额统一以「分」为整数存储，避免浮点误差
const DEFAULT_CATEGORIES = [
    { id: 'exp_food', type: 'expense', name: '餐饮', icon: '🍜', color: '#A66959', sort: 1 },
    { id: 'exp_transport', type: 'expense', name: '交通', icon: '🚌', color: '#4F7092', sort: 2 },
    { id: 'exp_shopping', type: 'expense', name: '购物', icon: '🛍️', color: '#AD9567', sort: 3 },
    { id: 'exp_home', type: 'expense', name: '居住', icon: '🏠', color: '#735298', sort: 4 },
    { id: 'exp_fun', type: 'expense', name: '娱乐', icon: '🎮', color: '#A96078', sort: 5 },
    { id: 'exp_medical', type: 'expense', name: '医疗', icon: '💊', color: '#4F8B92', sort: 6 },
    { id: 'exp_study', type: 'expense', name: '学习', icon: '📚', color: '#60A978', sort: 7 },
    { id: 'exp_phone', type: 'expense', name: '通讯', icon: '📱', color: '#69924F', sort: 8 },
    { id: 'exp_gift', type: 'expense', name: '人情', icon: '🎁', color: '#B181A1', sort: 9 },
    { id: 'exp_other', type: 'expense', name: '其他', icon: '📦', color: '#97989B', sort: 10 },
    { id: 'inc_salary', type: 'income', name: '工资', icon: '💰', color: '#2E9E77', sort: 1 },
    { id: 'inc_parttime', type: 'income', name: '兼职', icon: '💼', color: '#4F7092', sort: 2 },
    { id: 'inc_invest', type: 'income', name: '理财', icon: '📈', color: '#AD9567', sort: 3 },
    { id: 'inc_redpack', type: 'income', name: '红包', icon: '🧧', color: '#A96078', sort: 4 },
    { id: 'inc_other', type: 'income', name: '其他', icon: '🪙', color: '#97989B', sort: 5 },
];

const EMOJI_CHOICES = [
    '🍜', '☕', '🍎', '🚌', '🚕', '✈️', '🛍️', '👕',
    '🏠', '💡', '🎮', '🎬', '💊', '🏋️', '📚', '📱',
    '🎁', '🧧', '💰', '💼', '📈', '🐱', '🧴', '📦',
];

const CATEGORY_COLORS = [
    '#4F7092', '#735298', '#AD9567', '#60A978',
    '#A96078', '#4F8B92', '#B181A1', '#69924F',
    '#97989B',
];

const STORAGE_KEYS = {
    RECORDS: 'ledger:records:v1',
    CATEGORIES: 'ledger:categories:v1',
    BUDGET: 'ledger:budget:v1',
    RECURRING: 'ledger:recurring:v1',
    GOALS: 'ledger:goals:v1',
    DRAFT: 'ledger:draft:v1',
    // 账户期初余额：{ [accountId]: { amount: 分, at: 校准时间戳 ms } }
    // 余额 = 基准 + createdAt > at 的流水净变动；没设基准的账户保持旧语义。
    ACCOUNT_BASELINE: 'ledger:account-baseline:v1',
    // 记账页上次使用的账户，减少每笔手动切换
    ACCOUNT_LAST: 'ledger:account-last:v1',
};

// 金额上限：8 位整数 + 2 位小数（99,999,999.00 元），防止误输入把布局撑破
const AMOUNT_MAX_CENTS = 9999999900;

// 一句话记账用的分类别名表。键是分类 id，值是按命中优先级排列的口语说法。
// 匹配时按别名长度倒序，保证「晚饭」优先于「饭」。
const CATEGORY_ALIASES = {
    exp_food: [
        '吃饭', '早饭', '早餐', '午饭', '午餐', '晚饭', '晚餐', '夜宵', '宵夜',
        '外卖', '奶茶', '咖啡', '饮料', '零食', '水果', '聚餐', '火锅', '烧烤',
        '买菜', '食堂', '蛋糕', '面包', '快餐', '早点', '吃', '饭',
        // 常见商户名：微信 / 支付宝账单导入时按交易对方直接命中
        '肯德基', '麦当劳', '星巴克', '必胜客', '汉堡', '披萨', '饿了么', '美团外卖',
    ],
    exp_transport: [
        '打车', '出租车', '滴滴', '网约车', '地铁', '公交', '公交车', '加油', '油费',
        '停车', '高铁', '火车', '机票', '飞机', '共享单车', '单车', '路费', '过路费',
    ],
    exp_shopping: [
        '购物', '买衣服', '衣服', '裤子', '鞋子', '鞋', '包包', '化妆品', '护肤品',
        '日用品', '超市', '网购', '淘宝', '京东', '拼多多', '快递',
    ],
    exp_home: [
        '房租', '租房', '房贷', '水费', '电费', '燃气', '物业', '宽带', '家居',
        '家具', '维修', '水电', '装修',
    ],
    exp_fun: [
        '娱乐', '电影', '看电影', '游戏', '唱歌', 'KTV', '旅游', '门票', '健身',
        '演出', '按摩', '酒吧', '剧本杀',
    ],
    exp_medical: [
        '看病', '医院', '买药', '药', '医药', '体检', '看牙', '挂号', '医疗',
    ],
    exp_study: [
        '学习', '买书', '书', '课程', '培训', '学费', '考试', '文具', '网课',
    ],
    exp_phone: [
        '话费', '流量', '充值', '电话费', '手机费', '会员', '订阅', '视频会员',
    ],
    exp_gift: [
        '人情', '礼物', '请客', '份子钱', '随礼', '送礼', '礼金',
    ],
    exp_other: ['其他', '杂项'],
    inc_salary: [
        '工资', '薪水', '发薪', '月薪', '奖金', '绩效', '年终奖', '发工资',
    ],
    inc_parttime: [
        '兼职', '副业', '外快', '稿费', '接单', '私活',
    ],
    inc_invest: [
        '理财', '基金', '股票', '收益', '分红', '利息', '理财收益',
    ],
    inc_redpack: [
        '收红包', '红包', '压岁钱', '收礼金',
    ],
    inc_other: ['其他', '报销', '退款', '退货'],
};

const THEME = {
    // 《界面改版提示词手册》令牌：唯一强调色 #D43C33，对比色 #2E9E77
    primary: '#D43C33',
    expense: '#D43C33',
    income: '#2E9E77',
    text: '#323232',
};

module.exports = {
    RECORD_TYPE,
    TYPE_TEXT,
    ACCOUNTS,
    ACCOUNT_IDS,
    DEFAULT_ACCOUNT,
    DEFAULT_CATEGORIES,
    EMOJI_CHOICES,
    CATEGORY_COLORS,
    STORAGE_KEYS,
    AMOUNT_MAX_CENTS,
    CATEGORY_ALIASES,
    THEME,
};
