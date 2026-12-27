// 简记 · 温柔的时段问候
// 随时间、日期、季节、节气、节日变化：节气/节日做前缀，时段问候 + 一句温柔的话收尾。
// 纯本地计算，无网络依赖；同一小时 + 同一天结果稳定，不随刷新乱跳。

// 二十四节气：取 2025-2027 年的常见日期（每年浮动 ±1 天，问候语允许这个误差）
const TERMS = [
    [1, 6, '小寒'], [1, 20, '大寒'],
    [2, 4, '立春'], [2, 19, '雨水'],
    [3, 6, '惊蛰'], [3, 21, '春分'],
    [4, 5, '清明'], [4, 20, '谷雨'],
    [5, 6, '立夏'], [5, 21, '小满'],
    [6, 6, '芒种'], [6, 21, '夏至'],
    [7, 7, '小暑'], [7, 23, '大暑'],
    [8, 8, '立秋'], [8, 23, '处暑'],
    [9, 8, '白露'], [9, 23, '秋分'],
    [10, 8, '寒露'], [10, 23, '霜降'],
    [11, 7, '立冬'], [11, 22, '小雪'],
    [12, 7, '大雪'], [12, 22, '冬至'],
];

// 公历节日（月, 日, 名）
const FESTIVALS = [
    [1, 1, '元旦'], [2, 14, '情人节'], [3, 8, '妇女节'], [3, 12, '植树节'],
    [5, 1, '劳动节'], [5, 4, '青年节'], [6, 1, '儿童节'], [7, 1, '建党节'],
    [8, 1, '建军节'], [9, 10, '教师节'], [10, 1, '国庆节'], [12, 25, '圣诞节'],
];

// 农历节日：春节 / 元宵 / 端午 / 中秋，手工列 2025-2027（日期为公历）
const LUNAR = {
    '2025-01-29': '春节', '2025-02-12': '元宵节', '2025-05-31': '端午节', '2025-10-06': '中秋节',
    '2026-02-17': '春节', '2026-03-03': '元宵节', '2026-06-19': '端午节', '2026-09-25': '中秋节',
    '2027-02-06': '春节', '2027-02-20': '元宵节', '2027-06-09': '端午节', '2027-09-15': '中秋节',
};

// 时段：句库（时段问候 + 温柔的话，按日期哈希挑选，一天内不乱跳）
const TIME_POOLS = [
    {
        from: 5,
        to: 8,
        greet: '清晨好',
        lines: [
            '新的一天从一笔小账开始',
            '晨光正好，记得吃早饭',
            '早起的人，运气不会太差',
        ],
    },
    {
        from: 8,
        to: 11,
        greet: '上午好',
        lines: [
            '上午好，账本也刚醒',
            '今天的天气不错吧',
            '上午的时光，慢慢来',
        ],
    },
    {
        from: 11,
        to: 13,
        greet: '午间好',
        lines: [
            '吃完饭顺手记一笔',
            '午休前花十秒对个账',
            '好好吃饭，好好记账',
        ],
    },
    {
        from: 13,
        to: 17,
        greet: '午后好',
        lines: [
            '喝杯水，休息一下',
            '下午茶的钱别忘记记',
            '午后的风很温柔',
        ],
    },
    {
        from: 17,
        to: 19,
        greet: '傍晚好',
        lines: [
            '晚霞比昨天温柔',
            '下班路上慢慢走',
            '一天快收尾了，账记全了吗',
        ],
    },
    {
        from: 19,
        to: 23,
        greet: '晚上好',
        lines: [
            '今天也好好生活了',
            '睡前一分钟，把今天对个账',
            '今晚早点休息',
        ],
    },
    {
        from: 23,
        to: 29,
        greet: '夜深了',
        lines: [
            '慢慢来，不着急',
            '账本陪你，早点睡',
            '夜里安静，正好对账',
        ],
    },
];

function pad2(value) {
    return value < 10 ? '0' + value : String(value);
}

// 稳定哈希：同一天返回同一个下标
function dayHash(key) {
    let sum = 0;
    for (let i = 0; i < key.length; i += 1) {
        sum = (sum * 31 + key.charCodeAt(i)) % 997;
    }
    return sum;
}

function termName(month, day) {
    for (let i = 0; i < TERMS.length; i += 1) {
        const item = TERMS[i];
        if (item[0] === month && day >= item[1] && day <= item[1] + 2) {
            return day === item[1] ? '今日' + item[2] : item[2] + '时节';
        }
    }
    return '';
}

function festivalName(month, day, year, dateKey) {
    for (let i = 0; i < FESTIVALS.length; i += 1) {
        if (FESTIVALS[i][0] === month && FESTIVALS[i][1] === day) {
            return '今日' + FESTIVALS[i][2];
        }
    }
    // 春节/元宵/端午/中秋：正日 + 后一天
    const lunar = LUNAR[dateKey] || LUNAR[shiftDayKey(dateKey, -1)];
    return lunar ? '今日' + lunar : '';
}

function shiftDayKey(key, delta) {
    const parts = key.split('-').map(Number);
    const d = new Date(parts[0], parts[1] - 1, parts[2] + delta);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

// 生成问候语。now 可传入 Date 便于自测。
function build(now) {
    const date = now || new Date();
    const year = date.getFullYear();
    const month = date.getMonth() + 1;
    const day = date.getDate();
    const hour = date.getHours();
    const dateKey = year + '-' + pad2(month) + '-' + pad2(day);

    const parts = [];
    const festival = festivalName(month, day, year, dateKey);
    if (festival) {
        parts.push(festival);
    } else {
        const term = termName(month, day);
        if (term) {
            parts.push(term);
        }
    }

    // 月初 / 月末：借日期说句话
    const daysInMonth = new Date(year, month, 0).getDate();
    if (day === 1) {
        parts.push('新的一个月开始了');
    } else if (day === daysInMonth) {
        parts.push('这个月最后一天');
    }

    const bucket = TIME_POOLS.find(item => hour >= item.from && hour < item.to) || TIME_POOLS[TIME_POOLS.length - 1];
    parts.push(bucket.greet);
    const line = bucket.lines[dayHash(dateKey) % bucket.lines.length];
    parts.push(line);
    return parts.join(' · ');
}

module.exports = { build };
