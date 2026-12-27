// 简记 · 静态规范检查（无依赖，纯文本扫描）
// 运行：node tests/check-static.js
// 作用：① 拦截 Skyline 明确不支持的写法；② 校验 wxml 里绑定的事件都有对应实现；③ 检查页面四件套齐全

const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const problems = [];
const notes = [];

function walk(dir, out) {
    fs.readdirSync(dir).forEach(name => {
        if (name === 'node_modules' || name === '.git' || name === 'tests') {
            return;
        }
        const full = path.join(dir, name);
        const stat = fs.statSync(full);
        if (stat.isDirectory()) {
            walk(full, out);
        } else {
            out.push(full);
        }
    });
    return out;
}

const files = walk(root, []);
const wxmlFiles = files.filter(f => f.endsWith('.wxml'));
const wxssFiles = files.filter(f => f.endsWith('.wxss'));

/* ---------- 1. Skyline 不支持的写法 ---------- */
const FORBIDDEN_WXSS = [
    { pattern: /position:\s*fixed/g, hint: 'Skyline 不支持 position:fixed，请用布局分区' },
    { pattern: /display:\s*grid/g, hint: 'Skyline 不支持 grid，请用 flex' },
    { pattern: /position:\s*sticky/g, hint: 'Skyline 不支持 sticky' },
    { pattern: /:active/g, hint: 'Skyline 无 :active 伪类，请用 hover-class' },
    { pattern: /animation:[^;]*\bwidth\b/g, hint: 'Skyline 不建议动画 width/height，请用 transform' },
];

wxssFiles.forEach(file => {
    const raw = fs.readFileSync(file, 'utf8');
    // 去掉注释再扫，避免把「Skyline 无 :active」这类说明文字误判成用法
    const text = raw.replace(/\/\*[\s\S]*?\*\//g, '');
    // 注释定界符自检：`/ *` / `* /`（`/` 与 `*` 之间多一个空格）不是合法
    // 注释，会让整个 WXSS 编译失败 —— 页面样式全丢、占位球退化成一整屏
    // 纯色块（16:32 开发者工具截图）。只在「去掉合法注释后」的正文里扫，
    // 注释说明文字里出现这些字符不会误报。
    if (text.indexOf('/ *') !== -1 || text.indexOf('* /') !== -1) {
        problems.push(path.relative(root, file) + '：注释定界符写成 "/ *" 或 "* /"，WXSS 会编译失败');
    }
    if (/\/\*/.test(text)) {
        problems.push(path.relative(root, file) + '：有未闭合的 /* 注释');
    }
    if (/\*\//.test(text)) {
        problems.push(path.relative(root, file) + '：有孤立的 */ 注释结束符');
    }
    FORBIDDEN_WXSS.forEach(rule => {
        const hits = text.match(rule.pattern);
        if (hits) {
            problems.push(path.relative(root, file) + '：' + rule.hint + '（命中 ' + hits.length + ' 处）');
        }
    });
    // 多层 box-shadow（顶层逗号分隔超过 1 组）在 Skyline 下表现不稳
    // 先去掉括号内的颜色函数，避免把 rgba(58, 74, 64, 0.08) 的逗号误判成多层
    const shadowDecls = text.match(/box-shadow:[^;]*;/g) || [];
    const multi = shadowDecls.filter(decl => decl.replace(/\([^)]*\)/g, '').indexOf(',') !== -1);
    if (multi.length > 0) {
        notes.push(path.relative(root, file) + '：发现 ' + multi.length + ' 处多值 box-shadow，Skyline 下建议单层');
    }
});

/* ---------- 2. 事件绑定与实现一一对应 ---------- */
const HANDLER_PATTERN = /(?:bind|catch):?(?:tap|input|change|confirm|blur|focus|longpress|touchstart|touchmove|touchend|scroll)\s*=\s*"([A-Za-z_$][\w$]*)"/g;

function jsHandlersOf(jsFile) {
    if (!fs.existsSync(jsFile)) {
        return null;
    }
    const text = fs.readFileSync(jsFile, 'utf8');
    const names = new Set();
    // 方法简写：name(args) { ... }
    let m;
    const methodRe = /^\s{4,8}([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/gm;
    while ((m = methodRe.exec(text)) !== null) {
        names.add(m[1]);
    }
    // name: function / name: (…)
    const propRe = /^\s{4,8}([A-Za-z_$][\w$]*)\s*:\s*(?:function|\()/gm;
    while ((m = propRe.exec(text)) !== null) {
        names.add(m[1]);
    }
    return names;
}

wxmlFiles.forEach(wxml => {
    const js = wxml.replace(/\.wxml$/, '.js');
    const handlers = jsHandlersOf(js);
    if (!handlers) {
        problems.push(path.relative(root, wxml) + '：缺少同名 js 文件');
        return;
    }
    const text = fs.readFileSync(wxml, 'utf8');
    let m;
    while ((m = HANDLER_PATTERN.exec(text)) !== null) {
        if (!handlers.has(m[1]) && !/^\{\{/.test(m[1])) {
            problems.push(path.relative(root, wxml) + '：事件 ' + m[1] + ' 在 js 中找不到实现');
        }
    }
});

/* ---------- 3. 页面四件套 ---------- */
fs.readdirSync(path.join(root, 'pages')).forEach(name => {
    const base = path.join(root, 'pages', name, name);
    ['.js', '.wxml', '.wxss', '.json'].forEach(ext => {
        if (!fs.existsSync(base + ext)) {
            problems.push('pages/' + name + '/' + name + ext + '：文件缺失');
        }
    });
});

/* ---------- 4. 配置完整性 ---------- */
const appJson = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'));
if (appJson.renderer !== 'skyline') {
    problems.push('app.json：renderer 不是 skyline');
}
if (appJson.componentFramework !== 'glass-easel') {
    problems.push('app.json：componentFramework 不是 glass-easel');
}
appJson.pages.forEach(page => {
    const base = path.join(root, page);
    if (!fs.existsSync(base + '.wxml')) {
        problems.push('app.json 声明的页面不存在：' + page);
    }
});

/* ---------- 5. 关键交互完整性 ---------- */
// 这些是「完成度」的硬指标：删掉任何一条，手感就退回半成品
function hasText(file, needle) {
    const full = path.join(root, file);
    return fs.existsSync(full) && fs.readFileSync(full, 'utf8').indexOf(needle) !== -1;
}

const INTERACTIONS = [
    { file: 'pages/home/home.wxml', needle: 'refresher-enabled', hint: '明细页缺少下拉刷新' },
    { file: 'pages/home/home.wxml', needle: 'bind:longpress', hint: '明细页缺少长按操作' },
    { file: 'pages/home/home.wxml', needle: 'swipe-del', hint: '明细页缺少左滑删除层' },
    { file: 'pages/home/home.wxml', needle: 'sk-card', hint: '明细页缺少骨架屏' },
    { file: 'pages/home/home.wxml', needle: 'onboard-step', hint: '明细页缺少首次引导' },
    { file: 'pages/home/home.js', needle: 'ONBOARD_KEY', hint: '引导缺少「只出现一次」的持久标记' },
    { file: 'pages/home/home.js', needle: 'handleTouchEnd', hint: '明细页缺少左滑方向判定' },
    { file: 'pages/add/add.js', needle: 'loadPreset', hint: '记一笔缺少「再来一笔」预填' },
    { file: 'pages/stats/stats.wxml', needle: 'report.insights', hint: '统计页缺少报告结论句' },
    { file: 'pages/stats/stats.wxml', needle: 'donut', hint: '统计页缺少环形占比图' },
    { file: 'pages/stats/stats.wxml', needle: 'report.biggest', hint: '统计页缺少最大单笔卡' },
    { file: 'pages/stats/stats.wxml', needle: 'section-head', hint: '统计页缺少分区眉标' },
    { file: 'pages/stats/stats.wxml', needle: 'tbl-c3', hint: '统计页构成缺少三列图例' },
    { file: 'pages/stats/stats.wxss', needle: 'var(--c-63)', hint: '统计页细线没走描边变量' },
    { file: 'pages/stats/stats.wxss', needle: 'trend-base', hint: '统计页趋势缺少通栏出血基线' },
    { file: 'pages/stats/stats.wxss', needle: 'padding: 0 48rpx', hint: '统计页内文栏应为 48rpx' },
    { file: 'pages/home/home.wxss', needle: '#EFEFEF', hint: '首页卡片应使用 #EFEFEF 描边' },
    { file: 'app.wxss', needle: '--c-08: #D43C33', hint: '强调色未落到变量' },
    { file: 'app.wxss', needle: 'background: #F8F8F8', hint: '页面底应为 #F8F8F8' },
    { file: 'app.wxss', needle: 'display: none', hint: '光斑层应整体关闭' },
    { file: 'pages/add/add.wxml', needle: 'pad-grid', hint: '数字键盘缺少 0 左点右删的网格布局' },
    { file: 'components/state-view/index.js', needle: 'showAction', hint: '空状态组件不支持操作按钮' },
];

INTERACTIONS.forEach(item => {
    if (!hasText(item.file, item.needle)) {
        problems.push(item.file + '：' + item.hint);
    }
});

/* ---------- 输出 ---------- */
if (notes.length > 0) {
    console.log('提示：\n' + notes.join('\n'));
}
if (problems.length > 0) {
    console.log('\n发现 ' + problems.length + ' 个问题：');
    console.log(problems.join('\n'));
    process.exit(1);
}
console.log('\n静态规范检查通过：' + wxmlFiles.length + ' 个 wxml、' + wxssFiles.length + ' 个 wxss、' + appJson.pages.length + ' 个页面');
