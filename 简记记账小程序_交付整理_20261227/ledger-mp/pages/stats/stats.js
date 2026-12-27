// 统计页：月度收支概览 + 分类占比排行 + 近 6 个月支出趋势
const recordStore = require('../../utils/record-store');
const categoryStore = require('../../utils/category-store');
const ledger = require('../../utils/ledger');
const format = require('../../utils/format');
const { syncTabBar } = require('../../utils/tabbar');
const { encodePng } = require('../../utils/png-encoder');
const share = require('../../utils/share');

/* 系统信息只读一次。wx.getSystemInfoSync 在 2.29+ 被标记 deprecated，每调用
 * 一次就往 Console 刷一条黄色警告——统计页每帧 paint 要问好几次
 * isDevTools()，录屏取证 2026-11-24 警告计数一路涨到 5000+（模拟器左侧
 * 感叹号一直飘）。优先用拆分后的新接口，老基础库才回退一次并缓存。 */
let cachedSys = null;
function sysInfo() {
    if (cachedSys) {
        return cachedSys;
    }
    let info = {};
    try {
        if (typeof wx.getDeviceInfo === 'function') {
            info = wx.getDeviceInfo() || {};
        } else if (typeof wx.getSystemInfoSync === 'function') {
            info = wx.getSystemInfoSync() || {};
        }
        if (typeof wx.getWindowInfo === 'function') {
            const win = wx.getWindowInfo() || {};
            if (win.pixelRatio) {
                info.pixelRatio = win.pixelRatio;
            }
            // getDeviceInfo 只有设备型号、没有窗口尺寸；翻页缩放要把 rpx
            // 行程换算成 px，必须拿到真实屏宽，否则永远兜底 375 会偏 10%。
            if (win.windowWidth) {
                info.windowWidth = win.windowWidth;
            }
            if (win.windowHeight) {
                info.windowHeight = win.windowHeight;
            }
        }
    } catch (e) {
        info = {};
    }
    cachedSys = info;
    return info;
}

/* ——— 同色系配色：支出用一个红系、收入用一个绿系 ———
 * 占比越大的扇区颜色越深，按排行顺序给深浅阶梯；
 * 「其他」自然落在最浅一档，退到背景里。 */
function hslHex(h, s, l) {
    const a = s * Math.min(l, 1 - l);
    const f = n => {
        const k = (n + h / 30) % 12;
        const c = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
        return Math.round(c * 255).toString(16).padStart(2, '0');
    };
    return '#' + f(0) + f(8) + f(4);
}

/* ——— 球的姿态用四元数 ———
 * 球没有中轴：拖动时绕「屏幕上的横轴 / 竖轴」叠加旋转，竖直方向不夹角度，
 * 想怎么翻就怎么翻，不会出现万向节卡死在某个角度的情况。
 * 三个矩阵元素只在姿态变化时算一次（syncBallMatrix），绘制时只做 9 次乘加。 */
function quatMul(a, b) {
    return {
        w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
        x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
        y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
        z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    };
}

function quatAxis(ax, ay, az, angle) {
    const half = angle / 2;
    const s = Math.sin(half);
    return { w: Math.cos(half), x: ax * s, y: ay * s, z: az * s };
}

function quatNorm(q) {
    const l = Math.sqrt(q.w * q.w + q.x * q.x + q.y * q.y + q.z * q.z) || 1;
    return { w: q.w / l, x: q.x / l, y: q.y / l, z: q.z / l };
}

/* 四元数 → 行主序 3×3：v' = M · v（相机坐标，+z 朝向观众） */
function quatMatrix(q, out) {
    const x = q.x;
    const y = q.y;
    const z = q.z;
    const w = q.w;
    out[0] = 1 - 2 * (y * y + z * z);
    out[1] = 2 * (x * y - w * z);
    out[2] = 2 * (x * z + w * y);
    out[3] = 2 * (x * y + w * z);
    out[4] = 1 - 2 * (x * x + z * z);
    out[5] = 2 * (y * z - w * x);
    out[6] = 2 * (x * z - w * y);
    out[7] = 2 * (y * z + w * x);
    out[8] = 1 - 2 * (x * x + y * y);
    return out;
}

/* 把单位方向 a 转到 b 的最短旋转（初始姿态用） */
function quatFromTo(ax, ay, az, bx, by, bz) {
    const d = ax * bx + ay * by + az * bz;
    if (d > 0.99999) {
        return { w: 1, x: 0, y: 0, z: 0 };
    }
    if (d < -0.99999) {
        // 正好反向：绕任意与 a 垂直的轴转 180°
        const ux = Math.abs(ax) < 0.9 ? 1 : 0;
        const uy = Math.abs(ax) < 0.9 ? 0 : 1;
        const cx = ay * 0 - az * uy;
        const cy = az * ux - ax * 0;
        const cz = ax * uy - ay * ux;
        const cl = Math.sqrt(cx * cx + cy * cy + cz * cz) || 1;
        return { w: 0, x: cx / cl, y: cy / cl, z: cz / cl };
    }
    const cx = ay * bz - az * by;
    const cy = az * bx - ax * bz;
    const cz = ax * by - ay * bx;
    return quatNorm({ w: 1 + d, x: cx, y: cy, z: cz });
}

const IDENTITY_QUAT = { w: 1, x: 0, y: 0, z: 0 };
const IDENTITY_M = quatMatrix(IDENTITY_QUAT, new Float32Array(9));

/* ——— 翻页缩放（2026-11-25）———
 * 用户要「上下滑页面时球渐渐缩小，完全翻过时缩成一个颜色点，往回滑放大回来」。
 * 球本身一颗像素不改：滚动期间零重画 / 零回读 / 零 PNG 编码 / 零写盘 /
 * 零换 src / 零显示层状态切换。只把 scrollTop 映射成两个纯 CSS 数值，
 * 交给 GPU 合成层（transform + opacity），所以滑上滑下不会卡。
 * 行程用 rpx 基准，再按屏宽换算成 px（scrollTop 的单位是 px）。 */
const SHRINK_TRAVEL_RPX = 520;   // 滚过约一个球区的高度 = 「完全翻过」
const SHRINK_MIN_SCALE = 0.06;   // 完全翻过时球缩到 6%，差不多就是一个点
const SHRINK_DOT_FROM = 0.72;    // 后段颜色点淡入，接住缩到极小的球
/* 15:41 截图取证：canvas 原生层不跟随 CSS transform 缩放（标签药丸缩了、
 * 球还是整颗大球），所以画面板改用「几何缩放」：按 s 改
 * left/top/width/height，球心恒钉在 (375,262)rpx —— 那正是颜色点。
 * 占位球是视图层 view，用 transform: scale(ballScale) 同步缩即可，
 * 不再套整块画板尺寸（否则会露出一大片主色，16:32 截图）。
 * 后段再把球面 ink 淡出：即便某些引擎连 CSS 尺寸都不缩，翻到底也
 * 绝不会留一颗大球在屏幕上，只剩那颗颜色点。 */
const SHRINK_INK_FROM = 0.55;
const SHRINK_ANCHOR_X = 375;     // = SPHERE_CX，canvas 内球心 x
const SHRINK_ANCHOR_Y = 262;     // = SPHERE_CY，canvas 内球心 y（球面算法不动）
/* 版面层次：整颗球在版面里下移 BALL_LAYER_TOP_RPX，放到页头正下方。
 * 必须同步改四处：画板（ballFrame 的 top）、占位球（.donut-ball-shadow
 * 的 top）、视图层（.ball-scale 的 top）、提示（.donut-hint 的 bottom
 * 反向补偿）。canvas 内球心仍是 262rpx —— 球面斑块 / 旋转 / 标签几何
 * 一字未改，wrap 高度与下面三格位置也不变。
 * 16:13 截图：球和页头挤在同一层、下面空一大片 → 先下移 140rpx；
 * 17:32 截图：tab 与球之间又空出一大片（红圈） → 再往回上移 100rpx
 * 到 40rpx，球心绝对 (375,262) → (375,302)rpx。要再调只改这一个常量，
 * WXSS 三处派生值必须跟着改（tests/page-flow.js 有联动一致性断言）。 */
const BALL_LAYER_TOP_RPX = 40;
/* 16:43 用户：「球最后缩小到统计二字下方就好了」。
 * 球正常态仍钉在页头下一层 (375,302)rpx，一个像素都不动；翻页缩小时
 * 球心沿内容向上平移，最后收进「统计」标题正下方那一条（球区顶边内侧）。
 * 终点只由这一个常量决定：要再贴标题一点 / 再往下一点，只改这里。 */
const SHRINK_END_Y_RPX = 20;
const BALL_CY_RPX = SHRINK_ANCHOR_Y + BALL_LAYER_TOP_RPX;   // 302：正常态绝对球心

/* ——— 球体交互（2026-11-25 改回原本的球）———
 * 用户要的是最开始那颗：手指拨着实时转的 3D 斑块球，松手带惯性缓停，
 * 进页面 / 切 tab / 切月有入场落定动效。20 帧预渲染自动转（幻灯片感）
 * 整套删掉，恢复「每帧按当前四元数真的重画一帧」的实时管线。
 * 显示载体仍是内容流里的 <image>（跟着页面滚）、canvas 仍是视口外的
 * 离屏画板（不穿模 / 不留屏）——这两条是刚修好的，不推翻。
 * 手势（2026-11-25 16:00）：触点落在球上时，页面不可滑动、只能拨球。
 * 热区用 catchtouch* 吞掉冒泡，并在按下期间把 scroll-view 的 scroll-y
 * 锁成 false（双保险，覆盖 Skyline 原生手势），方向判定整套删除——
 * 横 / 纵拖动都用来转球；球区以外照常上下翻页。 */
const BALL_FRAME_MS = 40;            // 实时帧节流：拨动时最多每 40ms 出一帧
const INERTIA_DECAY_X = 0.94;         // 横轴惯性衰减（原本手感）
const INERTIA_DECAY_Y = 0.92;         // 竖轴惯性衰减
const INERTIA_MIN = 0.0006;           // 速度衰减到阈值就停
/* 真机转球卡顿（2026-11-25 两轮反馈）：
 * 首轮只把「导出图」盒式降采样，getImageData 仍要回读整块球区
 * （dpr=3 时约 0.9MB RGBA），而且盒式平均本身还要用纯 JS 遍历这
 * 0.9MB —— 回读 + 遍历两大头没动，真机依旧不跟手。
 * 这一轮改成「实时帧按 1/div 的几何比例重画」：paintInner 把画布
 * transform 设成 dpr/div，球面所有绘制命令一字不改、自动落到画板
 * 左上角一小块；exportBallImage 只回读那一小块。相对全分辨率链路，
 * 回读量 / PNG 编码量 / 写盘量 / <image> 解码量一起降到 1/div²；
 * 相对上一版则新省掉整块 0.9MB 的回读与盒式平均遍历。静止 force
 * 帧恢复 dpr 全尺寸，球补回清晰。显示层 / 球面算法 / 手势 / 翻页
 * 缩放一概不动。setTransform 不可用的环境降级回旧的「全尺寸回读 +
 * 盒式平均」路径，绝不黑屏。想更流畅把 2 改 3。 */
const LIVE_EXPORT_DIV = 2;

/* ——— 分类色板：一主色 + 灰阶，按分类 id 定色 ———
 * 最大占比类用一颗饱和主色（支出正红 9E2B25、收入祖母绿 1E6E54），
 * 其余全部是中性灰阶（暖沙 → 石阶）——经济学人/FT 图表的配色逻辑：
 * 主色说重点，配角全是**同族色阶**——支出五档全是红（主红 → 陶红 → 浅陶 →
 * 杏红 → 深酒红），收入五档全是绿（祖母绿 → 苔绿 → 浅苔 → 淡苔 → 深松绿），
 * 整颗球只有一个色相的深浅呼吸，安静、克制、编辑感。
 * 浅档刻意不设到近白、深档不设到近黑：任何占比的斑块都是「同一种材质的不同深浅」，
 * 浅档斑块和燕麦米的「其他」也拉开色相差。
 * **按占比从大到小领色**（主色永远给最大类，层级不会倒挂；同占比用分类 key
 * 排序做稳定决断）——同一月份视图里球面斑块和明细圆点永远一致。「其他」固定
 * 燕麦米：兜底桶，不抢注意力。 */
const EXPENSE_SWATCH = ['#9E2B25', '#C75B45', '#DD8E74', '#EDBBA4', '#8C1D17'];
const INCOME_SWATCH = ['#1E6E54', '#4C9273', '#7FB79C', '#B4D4C2', '#0F3D2E'];
const OTHER_COLOR = '#C9C2B8';

/* 按占比领色：主色给最大类，第二给次大类……占比并列的用 key 排序做稳定决断 */
function familyPalette(type, structure) {
    const list = type === 'income' ? INCOME_SWATCH : EXPENSE_SWATCH;
    const segs = structure
        .filter(seg => seg.key !== 'seg-other')
        .slice()
        .sort((a, b) => (b.percent || 0) - (a.percent || 0)
            || (String(a.key) < String(b.key) ? -1 : 1));
    const colorByKey = {};
    segs.forEach((seg, i) => {
        colorByKey[seg.key] = list[i % list.length];
    });
    return structure.map(seg => colorByKey[seg.key] || OTHER_COLOR);
}

/* ——— 球面分块用的确定性噪声 ———
 * 球体每次绘制都必须长一样：不能用 Math.random，否则每次进页面斑块都变。 */
function hash3(i, j, k) {
    let h = Math.imul(i | 0, 374761393) ^ Math.imul(j | 0, 668265263) ^ Math.imul(k | 0, 1442695041);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function vnoise(x, y, z) {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const iz = Math.floor(z);
    const fx = x - ix;
    const fy = y - iy;
    const fz = z - iz;
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const sz = fz * fz * (3 - 2 * fz);
    const c000 = hash3(ix, iy, iz);
    const c100 = hash3(ix + 1, iy, iz);
    const c010 = hash3(ix, iy + 1, iz);
    const c110 = hash3(ix + 1, iy + 1, iz);
    const c001 = hash3(ix, iy, iz + 1);
    const c101 = hash3(ix + 1, iy, iz + 1);
    const c011 = hash3(ix, iy + 1, iz + 1);
    const c111 = hash3(ix + 1, iy + 1, iz + 1);
    const x00 = c000 + (c100 - c000) * sx;
    const x10 = c010 + (c110 - c010) * sx;
    const x01 = c001 + (c101 - c001) * sx;
    const x11 = c011 + (c111 - c011) * sx;
    const y0 = x00 + (x10 - x00) * sy;
    const y1 = x01 + (x11 - x01) * sy;
    return y0 + (y1 - y0) * sz;
}

function fbm(x, y, z, octaves) {
    let sum = 0;
    let amp = 0.5;
    let freq = 1;
    let norm = 0;
    for (let o = 0; o < octaves; o += 1) {
        sum += amp * vnoise(x * freq + o * 19.7, y * freq + o * 7.3, z * freq + o * 13.1);
        norm += amp;
        amp *= 0.5;
        freq *= 2.07;
    }
    return sum / norm;
}

const SPHERE_ROWS = 40;      // 纬度方向 40 行（sinψ 等分，每行面积相等）
const SPHERE_COLS = 80;      // 经度方向 80 列（等角分；赤道处格子接近正方形，
                             // 类别边界的台阶宽度减半，锯齿感大幅减弱）
const SPHERE_CX = 375;
const SPHERE_CY = 262;
const SPHERE_R = 160;
const LABEL_W = 160;
const LABEL_H = 36;
const COL_TOP = SPHERE_CY - SPHERE_R + 4;
const COL_BOTTOM = SPHERE_CY + SPHERE_R - LABEL_H - 4;

Page({
    onShareAppMessage: share.shareAppMessage,
    onShareTimeline: share.shareTimeline,
    data: {
        theme: 'light',
        month: '',
        monthLabel: '',
        maxMonth: format.currentMonth(),
        nextDisabled: true,
        viewState: 'loading',
        errorText: '',
        segIndex: 0,
        rankExpanded: false,
        type: 'expense',
        summary: {
            expenseText: '0.00',
            incomeText: '0.00',
            balanceText: '0.00',
            balanceNegative: false,
            long: false,
        },
        rankRows: [],
        rankTotalText: '0.00',
        rankEmpty: true,
        structure: [],
        donutLabels: [],
        ballDiag: '',
        // 球面图双帧：A（顶层 z-index 2）显示当前帧，B（底层 z-index 1）
        // 显示上一帧、只在 A 换 src 的解码空窗托底。21:06 起顶层恒为 'A'
        // 永不切换 —— 屏上物理上不存在两代球姿态交替的可能。
        ballImgA: '',
        ballImgB: '',
        ballImgTop: 'A',
        // 球 = 改回原本的实时 3D 球（2026-11-25）。
        // ballDirect 在 onLoad 按运行时一次设定，永不切换：
        //   WebView / 开发者工具 → true：canvas 同层直显，画完即上屏，
        //     斑块 / 缝 / 引线 / 锚点全在，拨动逐帧真重画，零导出管线；
        //   真机 Skyline → false：canvas 透明化，仍由 <image> 显示球，
        //     保证原生层不跟 scroll-view 滚时也不留屏。
        // 取证 2026-11-25 13:50 截图：开发者工具 WebView 下整条
        // 「回读 → PNG → 写盘 → image」链路不通，屏幕上只剩
        // .donut-ball-shadow 那颗纯色占位球，球面上什么都没有。
        ballDirect: false,
        ballGhost: true,
        ballLive: false,   // 历史字段，恒 false（实时拖动分层已移除）
        // 球底占位色：<image> 覆盖层在 scroll-view 滚出/滚回可视区时有一段
        // 解码空窗，canvas 又是 opacity:0 幽灵态，此时只剩 .donut-ball-shadow
        // 的 ∪ 形白弧（录屏取证 2026-11-24 20:13：18.0-18.6s 球消失 0.8s）。
        // 用当前主色的单色球托底，球帧上屏后由 image 完全盖住，零视觉变化。
        // 随切支出/收入由 renderRankInner 同步成同族主色。
        ballBaseColor: '#9E2B25',
        // 切换支出/收入或切月时的交叉淡入：新帧以 opacity 0 盖上，再过渡到 1，
        // 旧帧在下面托底——球色切换从「啪一下硬切」变成一次柔和的交叉溶解
        ballFadeA: false,
        ballFadeB: false,
        // 历史兜底节点：现已不再自动切换（用户要的是 3D 球），见 enterCssDonut
        cssBall: false,
        cssBallStyle: '',
        // 翻页缩放（2026-11-25）：两个纯 CSS 数值，只由 handleScroll 写。
        // ballScale=1 是完整球；翻过去时降到 0.06，同时 ballDot 淡入成一颗
        // 当前主色的纯色点。往回滑自动长回来。球本身一帧都不重画。
        ballScale: 1,
        ballDot: 0,
        // 缩小时球心向上收拢的位移（rpx），视图层与画板共用同一个值，
        // 保证 canvas / 占位球 / image / 标签全程同心。
        ballLift: 0,
        // 画面板的几何缩放：canvas 原生层不吃 transform，得真改元素的
        // left/top/width/height，球心才会一路收进颜色点。占位球是 view，
        // 用 ballScale 的 transform 缩放（见 .donut-ball-shadow）。
        ballFrame: 'left:0rpx;top:' + BALL_LAYER_TOP_RPX + 'rpx;width:750rpx;height:620rpx',
        ballInk: 1,          // 后段球面 ink 淡出，翻到底只剩颜色点
        ballLocked: false,   // 一旦开始缩就锁死旋转（用户要求）
        // 触点落在球上时锁住 scroll-view 的滚动（页面不可滑动，只能拨球）
        ballScrollLock: false,
        ballDebug: '',    // 渲染链路诊断信息（仅写入 data，页面不渲染）
        report: {
            avgText: '0.00',
            avgHint: '',
            activeDays: 0,
            recordCount: 0,
            insights: [],
            biggest: null,
            structures: { expense: [], income: [] },
            compare: { has: false, text: '', cls: 'flat' },
        },
        trend: [],
        trendActive: -1,
        deltaVisible: false,
        deltaText: '',
        deltaClass: '',
        animClass: 'rise',
    },

    onLoad() {
        share.enableShareMenu();
        // 球体姿态：四元数，任意方向都能翻，没有中轴
        this.ball = {
            quat: { w: 1, x: 0, y: 0, z: 0 },
            m: quatMatrix(IDENTITY_QUAT, new Float32Array(9)),
            vx: 0,
            vy: 0,
            dragging: false,
            moved: false,
            touched: false,     // 兼容字段：用户转过（历史语义），视角固定后不再用于重置
            viewFixed: false,   // 初始视角只选一次，之后切月 / 切族 / 重建永不自动掰动
            lastX: 0,
            lastY: 0,
        };
        // devtools 导出双缓冲的状态
        this.exportedFiles = [];
        this.lastExportKey = '';
        // 热重载/实例复用时清掉历史降级态：用户要的一直是可旋转的 3D 球，
        // 绝不让上次的 CSS 占比圆残留到新一轮（截图 2026-11-24 17:52）
        this.cssDonut = false;
        this.data.cssBall = false;
        this.data.cssBallStyle = '';
        this.allRecords = [];
        this.monthRecords = [];
        this.categoryMap = {};
        this.skipNextShow = true;
        // 显示层一次设定、永不切换：WebView / 开发者工具让 canvas 同层
        // 直显（原本的球），真机 Skyline 让 canvas 透明、由 <image> 显示
        // （原生层不跟 scroll-view 滚时也不留屏）。开发者工具一律直显，
        // 徽标「当前渲染模式: WebView」下那条导出链路根本不通，只有直显
        // 才能看到真正的斑块球。
        const direct = this.isDevTools() || !this.isSkyline();
        this.setData({ ballGhost: true, ballDirect: direct });
        // devtools 的 renderer 字段不可靠（取证 2026-11-23 21:10：模拟器
        // 徽标「当前渲染模式 Skyline」但页面 renderer 未标识 skyline），
        // 用 CSS 能力探测真实引擎，探测结论回来前先按 WebView 路径试探
        this.skylineRuntime = null;
        if (this.isDevTools()) {
            this.detectSkylineRuntime();
        }
        this.applyMonth(format.currentMonth());
    },

    /* 运行时引擎探测：Skyline 不支持 display:inline-block（官方 WXSS
     * 对照表），WebView 支持且 computedStyle 会如实回显。探针节点放在
     * display:block 的父容器里（避免 flex 子项 blockify / absolute
     * blockify 干扰）。Skyline 下 computedStyle 若查不到（社区已知缺陷
     * 返回 null），按「非 inline-block」归为 Skyline——最坏情况是白试
     * 一次 GPU 直显，不会把好端端的 WebView 探测路径弄坏。 */
    detectSkylineRuntime() {
        wx.createSelectorQuery()
            .select('#sky-probe')
            .fields({ computedStyle: ['display'] })
            .exec(results => {
                const d = results && results[0] && results[0].display;
                this.resolveSkylineRuntime(d !== 'inline-block');
            });
    },

    /* 探测结论落地：Skyline 时推翻「按 WebView 试探」的首帧结论（回读
     * 在 Skyline 下大概率无效，首帧可能已切 CSS 兜底圆），转 GPU 直显；
     * 若回读有效且导出管线已在跑（与引擎无关地工作着），保持不动。 */
    resolveSkylineRuntime(isSky) {
        this.skylineRuntime = isSky;
        if (!this.isDevTools() || !isSky) {
            return;
        }
        if (this.probeOk && this.paintMode && !this.cssDonut) {
            return;    // 回读有效的导出管线照常，与引擎无关
        }
        this.paintMode = null;
        this.probeOk = false;
        this.probeCov = -1;
        this.lastPaintAt = 0;
        if (this.cssDonut || this.data.cssBall) {
            this.cssDonut = false;
            this.setData({ cssBall: false, ballImgA: '', ballImgB: '', ballImgTop: 'A' });
        }
        if (this.ballCtx) {
            this.paint(true);
        }
    },

    onShow() {
        // 主题跟随系统；与 app.js onThemeChange 广播双保险
        const theme = getApp().currentTheme();
        if (theme !== this.data.theme) {
            this.setData({ theme });
            // 球面光照强度跟着明暗主题走，重画一帧
            this.drawSphere();
        }
        syncTabBar(this, 1);
        if (this.skipNextShow) {
            this.skipNextShow = false;
            return;
        }
        this.replayEntrance();
        if (this.data.month === '') {
            this.applyMonth(format.currentMonth());
            return;
        }
        this.loadData();
    },

    applyMonth(month) {
        // 首次 onLoad 调用时 month 还为空，不重播；之后切月都重播一次入场
        if (this.data.month !== '') {
            this.replayEntrance();
        }
        this.setData({
            month,
            monthLabel: format.monthLabel(month),
            nextDisabled: month >= format.currentMonth(),
        });
        this.loadData();
    },

    handlePrevMonth() {
        this.applyMonth(format.shiftMonth(this.data.month, -1));
    },

    handleNextMonth() {
        const next = format.shiftMonth(this.data.month, 1);
        if (next > format.currentMonth()) {
            return;
        }
        this.applyMonth(next);
    },

    /* ——— 快速跨月 ———
     * 点月份文字：系统年月选择器，任意跨度直达；
     * 长按 ‹ › ：一次跳 12 个月；
     * 「本月」胶囊：一键回到当前月份 */
    handlePickMonth(e) {
        const value = e.detail && e.detail.value;
        if (value && /^(\d{4})-(0[1-9]|1[0-2])$/.test(value) && value !== this.data.month) {
            this.applyMonth(value);
        }
    },

    handleBackToday() {
        this.applyMonth(format.currentMonth());
    },

    handleJumpPrevYear() {
        this.applyMonth(format.shiftMonth(this.data.month, -12));
    },

    handleJumpNextYear() {
        const next = format.shiftMonth(this.data.month, 12);
        if (next > format.currentMonth()) {
            return;
        }
        this.applyMonth(next);
    },

    loadData() {
        const month = this.data.month;
        this.setData(this.data.viewState === 'ready' ? { errorText: '' } : { viewState: 'loading', errorText: '' });

        Promise.all([
            recordStore.list({}),
            categoryStore.list({ includeHidden: true }),
        ]).then(results => {
            const recordsResult = results[0];
            const categoriesResult = results[1];

            if (recordsResult.error) {
                this.setData({
                    viewState: 'error',
                    errorText: recordsResult.error.message,
                });
                return;
            }

            this.allRecords = recordsResult.data || [];
            this.categoryMap = ledger.buildCategoryMap(categoriesResult.error ? [] : categoriesResult.data);
            this.monthRecords = this.allRecords.filter(record => record.date.slice(0, 7) === month);

            const summary = ledger.monthSummary(this.monthRecords);

            // 上月同口径金额，用来算「比上月」涨跌
            const prevMonth = format.shiftMonth(month, -1);
            const prevRecords = this.allRecords.filter(record => record.date.slice(0, 7) === prevMonth);
            const prevSummary = ledger.monthSummary(prevRecords);
            this.prevTotals = { expense: prevSummary.expense, income: prevSummary.income };

            // 月度报告：日均、最大单笔、结构条、结论句都在这里算好，页面只渲染
            const report = ledger.monthReport(this.monthRecords, prevRecords, month, this.categoryMap);
            this.report = report;

            this.setData({
                summary: {
                    expenseText: summary.expenseText,
                    incomeText: summary.incomeText,
                    balanceText: summary.balanceText,
                    balanceNegative: summary.balanceNegative,
                    // 三格等分，任一个超过 8 个字符就整体降一档，保证对齐不挤
                    long: [summary.expenseText, summary.incomeText, summary.balanceText]
                        .some(text => text.length > 8),
                },
                report,
                // 跟随当前 tab：此前硬编码 expense，收入 tab 下 onShow 重载会把
                // structure 静默换成支出——重建一旦没跟上就出现「收入球挂在
                // 支出数据上」的错位（取证 2026-11-23 22:21 截图）
                structure: report.structures[this.data.type === 'income' ? 'income' : 'expense'],
                trend: ledger.monthlyTrend(this.allRecords, month, 6),
                trendActive: -1,
                viewState: 'ready',
            });

            this.renderDelta(this.data.type, summary);
            this.renderRank(this.data.type);
            // 重建链路若断（取证 2026-11-23：structure 换新而球面重建未完成），
            // 不依赖下一次交互纠错——哨兵发现球面落后时无交互也能补上
            setTimeout(() => this.ensureSphereFresh(), 900);
        });
    },

    /* 分类明细折叠：默认只看前 3 类，点「展开全部 / 收起明细」切换 */
    handleToggleRank() {
        this.setData({ rankExpanded: !this.data.rankExpanded });
    },

    renderRank(type) {
        try {
            this.renderRankInner(type);
        } catch (e) {
            console.error('[stats] renderRank 异常', e);
            if (this.isDevTools()) {
                this.setData({ ballDebug: 'rank异常:' + (e && e.message || e) });
            }
        }
    },

    renderRankInner(type) {
        const rank = ledger.categoryRank(this.monthRecords, this.categoryMap, type);
        const structures = this.report ? this.report.structures : { expense: [], income: [] };
        const structure = type === 'income' ? structures.income : structures.expense;
        // 一类一个色相（按分类 id 定色），「其他」中性灰
        const palette = familyPalette(type, structure);
        structure.forEach((seg, i) => {
            seg.color = palette[i] || seg.color;
        });
        // 图例圆点颜色与环形图同色：按 structure 的 key（seg-<分类id> / seg-other）对上
        const colorByKey = {};
        structure.forEach(seg => {
            colorByKey[seg.key] = seg.color;
        });
        const rows = rank.rows.map(row => Object.assign({}, row, {
            dotColor: colorByKey['seg-' + row.id] || colorByKey['seg-other'] || '#C8C8C8',
        }));
        // 球面数据版本号：切支出/收入、切月都会换 sphere 但旋转矩阵不变——
        // 导出去重 key 若只含矩阵+主题，新配色的帧会被当成重复帧跳过，
        // 球就停留在旧配色上，直到用户拖球改变姿态才换（录屏取证 2026-11-19：
        // 支出胶囊已高亮、球还是绿的 1.2 秒）。key 必须带上版本号。
        this.sphereStamp = (this.sphereStamp || 0) + 1;
        // 重建窗口：structure 已换新而球面还是旧的，哨兵在此期间不得重复触发；
        // 回调万一丢失，2.5s 后自动解锁让哨兵能重试
        this._rebuilding = true;
        setTimeout(() => {
            this._rebuilding = false;
        }, 2500);
        this._fallbackStreak = 0;
        // 注：不在此处 resetProbe——重建会重复触发首帧探测循环，绘制命令
        // 成倍累积（e2e 锁 paintMode 的场景尤其明显）。回读能力重探只在
        // probeOk 明确失效时由 resetProbe 处理。
        this.ballRebuild = true;
        if (this.isDevTools()) {
            // 重建排程徽标：如果球停旧帧且徽标停在 s=N，说明重建回调/drawSphere
            // 没跑完；带 paint异常/重建异常 前缀则异常被当场捕获
            this.setData({ ballDebug: '重建 s=' + this.sphereStamp + ' ' + (structure[0] && structure[0].name || '') });
        }
        this.setData({
            rankRows: rows,
            rankTotalText: rank.totalText,
            rankEmpty: rank.rows.length === 0,
            structure,
            // 球底占位色跟球面主色同色（最大占比类领的色阶首色）：滚动空窗
            // 里露出的是「单色球」而不是 ∪ 形白弧；切到收入就是绿球。
            // 不取 structure[0].color——数组首项可能是「其他」中性浅灰，
            // 那样空窗会变成一颗白球。
            ballBaseColor: type === 'income' ? INCOME_SWATCH[0] : EXPENSE_SWATCH[0],
            // CSS 占比圆兜底模式：占比段落随切 tab/切月变化，样式要跟着重算，
            // 否则圆还挂着上一次的配色（传入新 structure，此时 setData 未生效）
            cssBallStyle: (this.cssDonut || this.data.cssBall)
                ? this.buildCssBallStyle(structure) : this.data.cssBallStyle,
        }, () => {
            try {
                // 重量级的 buildSphere（Dijkstra + Lloyd + 边界精调，约几百毫秒）
                // 放在 setData 回调里：胶囊高亮/明细列表先上屏，再重建球，
                // 切换才不会整页卡死（录屏取证 2026-11-23：切换不丝滑）。
                // 标签不用提前换：paint 的 syncLabels 会跟着球帧落定。
                const sphere = this.buildSphere(structure);
                this.sphere = sphere;
                // 哨兵指纹：球面对应的第一类（key+占比）。paint/loadData 时与
                // data.structure 的第一类比对，球面落后即强制补重建
                sphere.st0Key = structure[0]
                    ? structure[0].key + '@' + Math.round((structure[0].percent || 0) * 10)
                    : '';
                // 球体固定（2026-11-24 用户要求「让球体固定，不要自己乱跑」）：
                // 只在首次建球时选一次「每类都露一角」的初始视角，之后切月 /
                // 切支出收入 / 一致性哨兵重建一律不再动姿态。旧实现只要用户
                // 没亲手转过就每次都掰到当月搜索出的 homeQuat，没人碰球它也
                // 会自己跳到一个新角度。手动拖动仍可转，松手即停（无惯性）。
                if (this.ball && !this.ball.viewFixed && sphere.homeQuat) {
                    this.ball.quat = sphere.homeQuat;
                    this.ball.viewFixed = true;
                    this.syncBallMatrix();
                }
                this.drawSphere();
            } catch (e) {
                console.error('[stats] 重建回调异常', e);
                if (this.isDevTools()) {
                    this.setData({ ballDebug: '重建异常:' + (e && e.message || e) });
                }
            } finally {
                this._rebuilding = false;
            }
        });
    },

    /* ——— 球面斑块：等面积网格 + 测地 Voronoi 分片 ———
     * 球面切成 rows×cols 个等面积格子：纬向按 sinψ 等分（每行面积相等），经向等角分，
     * 所以每格球面面积都是 1/(rows·cols)——「某类占几格」就是「占球面几分之一」，
     * 面积严格正比占比（精确到 1/1568，约 0.064%）。
     * 归属：每类一个种子，做共享代价场的 Dijkstra（代价 = 1 + 噪声 × 1.2，边界因此弯折），
     * 取「路径代价 + 类偏移」最小者——共享度量保证每类区域 4-连通（一片，不多岛），
     * 偏移迭代把格数校正到配额，再逐格边界交换收尾。
     * 球体可任意方向拖动旋转（四元数叠加，无中轴），松手即停（不自动转）；标签钉在各类「当前可见部分」的重心上，
     * 跟着球转、转到背面淡出，细线从球缘指向色点。 */
    buildSphere(structure) {
        const ROWS = SPHERE_ROWS;
        const COLS = SPHERE_COLS;
        const COLSP1 = COLS + 1;
        const total = structure.reduce((sum, seg) => sum + (seg.percent || 0), 0);
        if (!(total > 0)) {
            return {
                verts: new Float32Array(0), vertCount: 0, rows: ROWS, cols: COLS,
                colsPlus1: COLSP1, byCat: [], colors: [], labels: [], counts: [], count: 0,
            };
        }
        // ① 顶点：纬线等 sinψ 分，经线等角分
        const vertCount = (ROWS + 1) * COLSP1;
        const verts = new Float32Array(vertCount * 3);
        const sinRow = new Float32Array(ROWS + 1);
        for (let r = 0; r <= ROWS; r += 1) {
            const sinPsi = -1 + (2 * r) / ROWS;
            const cosPsi = Math.sqrt(Math.max(0, 1 - sinPsi * sinPsi));
            sinRow[r] = sinPsi;
            for (let c = 0; c <= COLS; c += 1) {
                const phi = (c / COLS) * Math.PI * 2;
                const o = (r * COLSP1 + c) * 3;
                verts[o] = cosPsi * Math.sin(phi);
                verts[o + 1] = sinPsi;
                verts[o + 2] = cosPsi * Math.cos(phi);
            }
        }
        // ② 每格的噪声分：域扭曲三个低频噪声 → 归一化方向 → 三阶 fbm
        const N = ROWS * COLS;
        const score = new Float32Array(N);
        for (let r = 0; r < ROWS; r += 1) {
            const sinMid = (sinRow[r] + sinRow[r + 1]) / 2;
            const cosMid = Math.sqrt(Math.max(0, 1 - sinMid * sinMid));
            for (let c = 0; c < COLS; c += 1) {
                const phi = ((c + 0.5) / COLS) * Math.PI * 2;
                const x = cosMid * Math.sin(phi);
                const z = cosMid * Math.cos(phi);
                const wx = vnoise(x * 0.9 + 5.2, sinMid * 0.9 + 1.7, z * 0.9 + 9.1) - 0.5;
                const wy = vnoise(x * 0.9 + 21.3, sinMid * 0.9 + 8.9, z * 0.9 + 3.3) - 0.5;
                const wz = vnoise(x * 0.9 + 41.7, sinMid * 0.9 + 17.5, z * 0.9 + 27.9) - 0.5;
                const dx = x + wx * 1.05;
                const dy = sinMid + wy * 1.05;
                const dz = z + wz * 1.05;
                const len = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
                score[r * COLS + c] = fbm(dx / len * 1.6, dy / len * 1.6, dz / len * 1.6, 3);
            }
        }
        // ③ 精确分配格数：floor 之后余数按小数部分补齐，总数正好 N
        const raw = structure.map(seg => ((seg.percent || 0) / total) * N);
        const counts = raw.map(v => Math.floor(v));
        let rest = N - counts.reduce((sum, v) => sum + v, 0);
        const byFrac = raw.map((v, i) => ({ i, f: v - Math.floor(v) })).sort((a, b) => b.f - a.f);
        let pick = 0;
        while (rest > 0 && byFrac.length) {
            counts[byFrac[pick % byFrac.length].i] += 1;
            rest -= 1;
            pick += 1;
        }
        // ④ 球面分区：共享噪声度量的测地 Voronoi + 每类加性偏移校正配额。
        //    每类从种子做同一代价场的 Dijkstra（代价 = 1 + 噪声 × 1.2，
        //    边界因此不规则）；每格归属 = 归一化「路径代价 + 类偏移」最小者。
        //    共享度量 + 加性偏移下区域可证连通（最短路径上的点必然同区域）；
        //    偏移迭代把每类格数校正到配额。
        const owner = new Int16Array(N).fill(-1);
        // 种子：黄金角螺旋均匀散布，取最近格子（确定性）
        // 种子：整球 Fibonacci 螺旋（黄金角）均匀撒点——不沿任何一根轴排，
        // 斑块分布与旋转轴无关；进页面时再把整颗球转到「各类都露一角」的姿态
        const seeds = structure.map((seg, ci) => {
            if (!counts[ci]) {
                return -1;
            }
            const k = structure.length;
            const sy = k <= 1 ? 0 : 1 - (2 * (ci + 0.5)) / k;
            const theta = Math.acos(Math.max(-1, Math.min(1, sy)));
            const phi = ci * 2.399963229728653;      // 黄金角，逐点转开，纬向自然错开
            const sx = Math.sin(theta) * Math.sin(phi);
            const sz = Math.sin(theta) * Math.cos(phi);
            let best = -1;
            let bestD = Infinity;
            for (let r = 0; r < ROWS; r += 1) {
                const sinMid = (sinRow[r] + sinRow[r + 1]) / 2;
                const cosMid = Math.sqrt(Math.max(0, 1 - sinMid * sinMid));
                for (let c = 0; c < COLS; c += 1) {
                    const phi2 = ((c + 0.5) / COLS) * Math.PI * 2;
                    const x = cosMid * Math.sin(phi2);
                    const z = cosMid * Math.cos(phi2);
                    const d = (x - sx) * (x - sx) + (sinMid - sy) * (sinMid - sy) + (z - sz) * (z - sz);
                    if (d < bestD) {
                        bestD = d;
                        best = r * COLS + c;
                    }
                }
            }
            return best;
        });
        // ⑤-1 每格中心（单位向量）：种子吸附、Lloyd 质心与标签定位都要用
        const cellCenters = new Float32Array(N * 3);
        for (let r = 0; r < ROWS; r += 1) {
            const sinMid = (sinRow[r] + sinRow[r + 1]) / 2;
            const cosMid = Math.sqrt(Math.max(0, 1 - sinMid * sinMid));
            for (let c = 0; c < COLS; c += 1) {
                const phi = ((c + 0.5) / COLS) * Math.PI * 2;
                const o = (r * COLS + c) * 3;
                cellCenters[o] = cosMid * Math.sin(phi);
                cellCenters[o + 1] = sinMid;
                cellCenters[o + 2] = cosMid * Math.cos(phi);
            }
        }
        // 共享代价场的 Dijkstra：进入格子代价 = 1 + 噪声分 × 1.2。
        // 种子先整球黄金角撒点，再跑几轮 Lloyd（区域质心回移种子），斑块更圆
        const INF_STEPS = 32000;
        const snapSeed = (sx, sy, sz) => {
            let best = -1;
            let bestD = Infinity;
            for (let r = 0; r < ROWS; r += 1) {
                const sinMid = (sinRow[r] + sinRow[r + 1]) / 2;
                const cosMid = Math.sqrt(Math.max(0, 1 - sinMid * sinMid));
                for (let c = 0; c < COLS; c += 1) {
                    const phi2 = ((c + 0.5) / COLS) * Math.PI * 2;
                    const x = cosMid * Math.sin(phi2);
                    const z = cosMid * Math.cos(phi2);
                    const d = (x - sx) * (x - sx) + (sinMid - sy) * (sinMid - sy) + (z - sz) * (z - sz);
                    if (d < bestD) {
                        bestD = d;
                        best = r * COLS + c;
                    }
                }
            }
            return best;
        };
        const dijkstra = (dist, startCell) => {
            dist.fill(INF_STEPS);
            dist[startCell] = 0;
            // 二叉小顶堆 + 惰性删除。旧实现每轮线性扫堆取最小（O(V²)），
            // 28×56 网格尚可，40×80 下 buildSphere 要 700ms+；堆化后 O(E logV)
            const heapCell = [startCell];
            const heapKey = [0];
            const push = (c, k) => {
                heapCell.push(c);
                heapKey.push(k);
                let i = heapCell.length - 1;
                while (i > 0) {
                    const p = (i - 1) >> 1;
                    if (heapKey[p] <= heapKey[i]) {
                        break;
                    }
                    const tc = heapCell[p]; heapCell[p] = heapCell[i]; heapCell[i] = tc;
                    const tk = heapKey[p]; heapKey[p] = heapKey[i]; heapKey[i] = tk;
                    i = p;
                }
            };
            const pop = () => {
                const topC = heapCell[0];
                const lastC = heapCell.pop();
                const lastK = heapKey.pop();
                if (heapCell.length) {
                    heapCell[0] = lastC;
                    heapKey[0] = lastK;
                    let i = 0;
                    for (;;) {
                        const l = i * 2 + 1;
                        const r = l + 1;
                        let m = i;
                        if (l < heapCell.length && heapKey[l] < heapKey[m]) {
                            m = l;
                        }
                        if (r < heapCell.length && heapKey[r] < heapKey[m]) {
                            m = r;
                        }
                        if (m === i) {
                            break;
                        }
                        const tc = heapCell[m]; heapCell[m] = heapCell[i]; heapCell[i] = tc;
                        const tk = heapKey[m]; heapKey[m] = heapKey[i]; heapKey[i] = tk;
                        i = m;
                    }
                }
                return topC;
            };
            while (heapCell.length) {
                const key = heapKey[0];
                const cell = pop();
                if (key > dist[cell]) {
                    continue;    // 惰性删除：弹到的是过期条目（key 恒为 dist 的存储值）
                }
                const base = dist[cell];
                const row = Math.floor(cell / COLS);
                const col = cell % COLS;
                const relax = nb => {
                    if (nb < 0 || nb >= N) {
                        return;
                    }
                    const nrow = Math.floor(nb / COLS);
                    const ncol = nb % COLS;
                    if (Math.abs(ncol - col) > 1) {
                        return;    // 行首尾不相邻
                    }
                    const nd = base + 1 + score[nb] * 1.2;
                    if (nd < dist[nb] - 1e-6) {
                        dist[nb] = nd;
                        // 压入存储后的值（Float32 舍入过）：key 与 dist 恒等，
                        // 过期判断才能用严格比较——否则 float64 key 略小于
                        // float32 dist 时会把有效条目误当过期丢掉
                        push(nb, dist[nb]);
                    }
                };
                relax(row * COLS + col - 1);
                relax(row * COLS + col + 1);
                relax((row - 1) * COLS + col);
                relax((row + 1) * COLS + col);
            }
        };
        const steps = structure.map(() => new Float32Array(N).fill(INF_STEPS));
        structure.forEach((seg, ci) => {
            if (seeds[ci] >= 0) {
                dijkstra(steps[ci], seeds[ci]);
            }
        });
        // 粗调：加性偏移迭代把各类拉到配额附近（保守增益防振荡发散）
        const offsets = structure.map(() => 0);
        let actual = structure.map(() => 0);
        const assignAll = () => {
            actual = structure.map(() => 0);
            for (let i = 0; i < N; i += 1) {
                let bi = -1;
                let bv = Infinity;
                for (let ci = 0; ci < counts.length; ci += 1) {
                    if (!counts[ci] || steps[ci][i] >= INF_STEPS) {
                        continue;
                    }
                    const v = steps[ci][i] + offsets[ci];
                    if (v < bv) {
                        bv = v;
                        bi = ci;
                    }
                }
                owner[i] = bi < 0 ? 0 : bi;
                actual[owner[i]] += 1;
            }
            // 极小类可能被邻居挤到 0 格（连种子都抢不到），那样后面精调也无从下手：
            // 直接把它的种子格判给它，再从最富的那类扣回来
            for (let ci = 0; ci < counts.length; ci += 1) {
                if (!counts[ci] || actual[ci] > 0 || seeds[ci] < 0) {
                    continue;
                }
                const cell = seeds[ci];
                const from = owner[cell];
                if (from === ci || actual[from] <= 1) {
                    continue;
                }
                owner[cell] = ci;
                actual[from] -= 1;
                actual[ci] += 1;
            }
        };
        // 多类同时抢配额会来回拉锯：记下误差最小的那一版，最后回到它。
        // 快照状态必须每次 converge 重置——Lloyd 第二轮调用时不能拿第一轮的
        // 快照把刚挪完种子的布局又回滚回去
        const maxAbsErr = () => {
            let maxErr = 0;
            for (let ci = 0; ci < counts.length; ci += 1) {
                if (counts[ci]) {
                    maxErr = Math.max(maxErr, Math.abs(counts[ci] - actual[ci]));
                }
            }
            return maxErr;
        };
        const converge = () => {
        let bestOwner = null;
        let bestErr = Infinity;
        let gain = 1.1;
        let idle = 0;
        for (let iter = 0; iter < 240; iter += 1) {
            assignAll();
            const err = maxAbsErr();
            if (err < bestErr) {
                bestErr = err;
                bestOwner = Int16Array.from(owner);
                idle = 0;
            } else {
                idle += 1;
                if (idle >= 6) {          // 连续没进步就缩步长，别让增益把偏移推飞
                    gain = Math.max(0.05, gain * 0.72);
                    idle = 0;
                }
            }
            if (err <= 6) {
                break;
            }
            for (let ci = 0; ci < counts.length; ci += 1) {
                if (!counts[ci]) {
                    continue;
                }
                // 限幅阻尼：actual 超配额 → 抬高偏移（收缩）；不足 → 降低
                offsets[ci] += Math.max(-0.45, Math.min(0.45, (actual[ci] - counts[ci]) / counts[ci])) * gain;
            }
        }
        // 只有当前这版明显更差时才退回快照：末版通常更均衡，精调更容易收尾
        assignAll();
        if (bestOwner && bestErr + 2 < maxAbsErr()) {
            owner.set(bestOwner);
            actual = structure.map(() => 0);
            for (let i = 0; i < N; i += 1) {
                actual[owner[i]] += 1;
            }
        }
        };
        converge();
        // Lloyd：种子挪到各自区域的重心上再重算代价场，斑块从「绕种子拉长」
        // 收成「绕重心鼓起来」的圆形。两轮就够，再多时间不划算
        for (let lloyd = 0; lloyd < 2; lloyd += 1) {
            let moved = 0;
            structure.forEach((seg, ci) => {
                if (!counts[ci]) {
                    return;
                }
                let cx = 0;
                let cy = 0;
                let cz = 0;
                for (let i = 0; i < N; i += 1) {
                    if (owner[i] === ci) {
                        const o = i * 3;
                        cx += cellCenters[o];
                        cy += cellCenters[o + 1];
                        cz += cellCenters[o + 2];
                    }
                }
                const l = Math.sqrt(cx * cx + cy * cy + cz * cz) || 1;
                const ns = snapSeed(cx / l, cy / l, cz / l);
                if (ns >= 0 && ns !== seeds[ci]) {
                    seeds[ci] = ns;
                    moved += 1;
                }
            });
            if (!moved) {
                break;
            }
            structure.forEach((seg, ci) => {
                if (counts[ci] && seeds[ci] >= 0) {
                    dijkstra(steps[ci], seeds[ci]);
                }
            });
            converge();
        }
        // 精调：逐格把超额类的边界格转给相邻的不足类。只转「移除后超额类
        // 仍连通」的格子（割点保护），保证同色始终聚成一片。
        const neighbors4 = i => {
            const row = Math.floor(i / COLS);
            const col = i % COLS;
            const nb = [];
            if (col > 0) {
                nb.push(i - 1);
            }
            if (col < COLS - 1) {
                nb.push(i + 1);
            }
            if (row > 0) {
                nb.push(i - COLS);
            }
            if (row < ROWS - 1) {
                nb.push(i + COLS);
            }
            return nb;
        };
        const connectedAfterRemove = (ci, skipCell) => {
            // 检查类 ci 移除 skipCell 后剩余格子是否仍 4-连通
            let start = seeds[ci];
            if (start === skipCell || start < 0) {
                start = -1;
            }
            const cells = [];
            for (let i = 0; i < N; i += 1) {
                if (owner[i] === ci && i !== skipCell) {
                    cells.push(i);
                }
            }
            if (cells.length <= 1) {
                return true;
            }
            if (start < 0) {
                start = cells[0];
            }
            const seen = new Set([start]);
            const queue = [start];
            while (queue.length) {
                neighbors4(queue.pop()).forEach(nb => {
                    if (owner[nb] === ci && nb !== skipCell && !seen.has(nb)) {
                        seen.add(nb);
                        queue.push(nb);
                    }
                });
            }
            return seen.size === cells.length;
        };
        // 极冠：纬度方向两端各 4 行整行同色（行内取多数类）。极区经线收敛成
        // 扇形，类别边界在扇形区里每挪一列就是一块楔形「碎牙」（预览取证
        // 2026-11-19）——让极冠内没有类间边界，扇形就只剩一种颜色的干净
        // 辐射纹，类别边界全部退到格子接近正方形的中纬度带。
        // 极冠格不再参与转移/磨角（inCap），面积漂移由 refineAreas 找平。
        // 极冠：每端 3 行（等面积分带下恰为 7.5%）整行同色。只收 1 行时
        // 极冠边缘（纬度 18°）以下仍是 2~5 个类挤在同一纬圈里的「橙色瓣」
        // 式扇形收敛——投射到正面就是一坨辐条轮盘（2026-11-19 取证）。
        // 收 3 行后扇形起点退到纬度 32° 以下，那里格子已接近正方形，
        // 类别边界变成正常曲线。收编统一给 3 行合计的多数类（而非逐行
        // 多数，避免同心圆环靶纹）。面积由 refineAreas 找平。
        const CAP_ROWS = 3;
        const inCap = i => {
            const r = Math.floor(i / COLS);
            return r < CAP_ROWS || r >= ROWS - CAP_ROWS;
        };
        const capPoles = () => {
            const snapshot = Int16Array.from(owner);
            const snapActual = actual.slice();
            [0, 1].forEach(edge => {
                // 这一端的 4 行极冠：整片收给行内多数类
                const regionCnt = {};
                const capOnly = {};
                for (let rr = 0; rr < CAP_ROWS; rr += 1) {
                    const r = edge === 0 ? rr : ROWS - 1 - rr;
                    for (let c = 0; c < COLS; c += 1) {
                        const o = owner[r * COLS + c];
                        if (o >= 0) {
                            regionCnt[o] = (regionCnt[o] || 0) + 1;
                            capOnly[o] = (capOnly[o] || 0) + 1;
                        }
                    }
                }
                // 「极区独占」类：全部格子都在两端极冠里——收编会把它抹掉，
                // 这些格保留原色（它的斑块本来就是极区一片连续的扇形）
                for (let i = 0; i < N; i += 1) {
                    const o = owner[i];
                    if (o >= 0 && !inCap(i)) {
                        capOnly[o] = 0;
                    }
                }
                let best = -1;
                let bestN = 0;
                Object.keys(regionCnt).forEach(k => {
                    const u = +k;
                    // 多数类自己不能是极区独占的：收编后它超额却无格子可被
                    // 精调削回（极冠格禁转移），占比就永久失真
                    if (!capOnly[u] && regionCnt[k] > bestN) {
                        bestN = regionCnt[k];
                        best = u;
                    }
                });
                if (best < 0) {
                    return;
                }
                for (let rr = 0; rr < CAP_ROWS; rr += 1) {
                    const r = edge === 0 ? rr : ROWS - 1 - rr;
                    for (let c = 0; c < COLS; c += 1) {
                        const i = r * COLS + c;
                        const o = owner[i];
                        if (o === best || o < 0 || capOnly[o]) {
                            continue;
                        }
                        actual[o] -= 1;
                        owner[i] = best;
                        actual[best] += 1;
                    }
                }
            });
            // 收编后若有类灭绝（格子只有极冠那几个、又没被保留），整体回滚
            let extinct = false;
            for (let ci = 0; ci < counts.length; ci += 1) {
                if (counts[ci] > 0 && actual[ci] === 0) {
                    extinct = true;
                }
            }
            if (extinct) {
                owner.set(snapshot);
                actual.set(snapActual);
            }
            // 种子格被划走的话挪回本类任意格（BFS/连通校验都从种子出发）
            structure.forEach((seg, ci) => {
                if (counts[ci] && (seeds[ci] < 0 || owner[seeds[ci]] !== ci)) {
                    let found = -1;
                    for (let i = 0; i < N; i += 1) {
                        if (owner[i] === ci) {
                            found = i;
                            break;
                        }
                    }
                    seeds[ci] = found;
                }
            });
        };
        capPoles();
        // 精调抽成函数：磨角（收边）每轮之后要回炉校正面积漂移
        const refineAreas = () => {
            const locked = new Set();
            const bannedHops = new Set();   // 转移失败过的类跳（a>b），BFS 避开
            let stalled = 0;
            for (let round = 0; round < 800; round += 1) {
            // 找「超额 donor → 不足 recipient」：受方取赤字最大的类；
            // donor 格取与受方 4 邻里**接触数最多**的贴边格——受方沿自身
            // 边界「填湾」式紧凑生长。之前按扫描序取第一个贴边格，受方
            // 会长出 1 格厚的细条（细条被平滑场溶解成斜楔、尖端锯齿，
            // 2026-11-19 取证）。
            const candD = {};
            for (let i = 0; i < N; i += 1) {
                const o = owner[i];
                if (locked.has(i) || actual[o] <= counts[o] || i === seeds[o] || inCap(i)) {
                    continue;
                }
                const nb = neighbors4(i);
                for (let k = 0; k < nb.length; k += 1) {
                    const u = owner[nb[k]];
                    if (u !== o && counts[u] > 0) {
                        const deficit = counts[u] - actual[u];
                        if (deficit > 0 && (!candD[u] || deficit > candD[u])) {
                            candD[u] = deficit;
                        }
                    }
                }
            }
            let recipient = -1;
            let pick = -1;
            // 受方按赤字降序逐个尝试：赤字最大的类若周边已无可安全
            // 转入的格子（donor 被锁/非超额），换下一个赤字类——否则
            // 会卡死在第一个类上空转，其他类永远得不到补面积
            // （45/20/15/10/6/4 组合取证 2026-11-19）
            const order = Object.keys(candD).sort((a, b) => candD[b] - candD[a]);
            for (let oi = 0; oi < order.length && pick < 0; oi += 1) {
                const u = +order[oi];
                let bestTouch = 0;
                for (let i = 0; i < N; i += 1) {
                    const o = owner[i];
                    if (locked.has(i) || actual[o] <= counts[o] || i === seeds[o] || inCap(i)) {
                        continue;
                    }
                    let touch = 0;
                    const nb = neighbors4(i);
                    for (let k = 0; k < nb.length; k += 1) {
                        if (owner[nb[k]] === u) {
                            touch += 1;
                        }
                    }
                    if (touch > bestTouch) {
                        bestTouch = touch;
                        pick = i;
                        recipient = u;
                    }
                }
            }
            if (pick < 0) {
                // 直接对不存在：沿类邻接图 BFS 找「超额 → 不足」的最短类路径，
                // 逐段转移 1 格（中转类收 1 转 1，净值不变）。
                // 安全校验：移除该格后 donor 剩余部分仍 4-连通
                const safeTransferCell = (from, to) => {
                    for (let i = 0; i < N; i += 1) {
                        if (owner[i] !== from || locked.has(i) || i === seeds[from] || inCap(i)) {
                            continue;
                        }
                        let touches = false;
                        neighbors4(i).forEach(j => {
                            if (owner[j] === to) {
                                touches = true;
                            }
                        });
                        if (touches && connectedAfterRemove(from, i)) {
                            return i;
                        }
                    }
                    return -1;
                };
                let path = null;
                const overs = [];
                const unders = [];
                for (let ci = 0; ci < counts.length; ci += 1) {
                    if (!counts[ci]) {
                        continue;
                    }
                    if (actual[ci] > counts[ci]) {
                        overs.push(ci);
                    }
                    if (actual[ci] < counts[ci]) {
                        unders.push(ci);
                    }
                }
                let chainStall = 0;
                overs.some(o => {
                    unders.some(u => {
                        // BFS 类邻接图。极冠格不参与转移，所以「隔着极冠相 touch」
                        // 的两个类不算相邻——否则 BFS 会找到一条经极冠的假路径
                        // （safeTransferCell 全部失败 → 空转到 800 轮）
                        const prev = {};
                        const queue = [o];
                        prev[o] = -1;
                        while (queue.length && prev[u] === undefined) {
                            const cur = queue.shift();
                            for (let i = 0; i < N; i += 1) {
                                if (owner[i] !== cur || inCap(i)) {
                                    continue;
                                }
                                for (let k = 0; k < 4; k += 1) {
                                    const nb = neighbors4(i)[k];
                                    if (inCap(nb)) {
                                        continue;
                                    }
                                    const u2 = owner[nb];
                                    if (u2 !== cur && counts[u2] > 0 && prev[u2] === undefined && !bannedHops.has(cur + ">" + u2)) {
                                        prev[u2] = cur;
                                        queue.push(u2);
                                    }
                                }
                            }
                        }
                        if (prev[u] === undefined) {
                            return false;
                        }
                        // 回溯路径
                        const p = [];
                        for (let c = u; c !== -1; c = prev[c]) {
                            p.unshift(c);
                        }
                        path = p;
                        return true;
                    });
                    return !!path;
                });
                if (!path) {
                    break;    // 类邻接图都不可达：接受当前误差
                }
                // 沿路径逐段转移；中途失败则整条回滚（避免中转类留下新误差）
                const done = [];
                let okPath = true;
                let failHop = -1;
                for (let s = 0; s + 1 < path.length; s += 1) {
                    const g = safeTransferCell(path[s], path[s + 1]);
                    if (g < 0) {
                        okPath = false;
                        failHop = s;
                        break;
                    }
                    owner[g] = path[s + 1];
                    actual[path[s]] -= 1;
                    actual[path[s + 1]] += 1;
                    done.push([g, path[s]]);
                }
                if (!okPath) {
                    // 这条类跳找不到可安全转移的格——记下来，下一轮 BFS
                    // 避开它换道（否则每轮都撞同一条死路空转到止损）
                    bannedHops.add(path[failHop] + ">" + path[failHop + 1]);
                    done.forEach(pair => {
                        owner[pair[0]] = pair[1];
                    });
                    actual = structure.map(() => 0);
                    for (let i = 0; i < N; i += 1) {
                        if (owner[i] >= 0) {
                            actual[owner[i]] += 1;
                        }
                    }
                    // 链路反复失败：类邻接虽然存在（隔极冠或被锁死格挡路），
                    // 但每一跳都找不到可安全转移的格子——再空转也是白费，
                    // 快速止损（此前会烧满 800 轮 ≈ 500ms）
                    stalled += 1;
                    if (stalled > 30) {
                        break;
                    }
                } else {
                    stalled = 0;
                    bannedHops.clear();
                }
                continue;
            }
            // 安全校验：移除该格后 donor 剩余部分仍 4-连通（flood fill 全验证，
            // 叶子格 / 孤岛格同样允许——它们不破坏连通）
            const over = owner[pick];
            if (!connectedAfterRemove(over, pick)) {
                // 该格不能安全转出：锁死避免反复选中
                locked.add(pick);
                continue;
            }
            owner[pick] = recipient;
            actual[over] -= 1;
            actual[recipient] += 1;
        }
        };
        refineAreas();
        // 收边：精调的逐格转移会把边界啃出锯齿——小类楔在大类交界处，
        // 边界上全是凸出的「碎牙」，怎么换配色都丑（预览取证 2026-11-19）。
        // 磨角是单向的：某类的角格（4 邻里 ≥3 个是另一类）直接划给那一类，
        // 牙尖逐轮被削掉，边界收成圆弧。单向转移会让占比漂移几个格，
        // 所以每轮磨完都回一次 refineAreas 校正——refine 只搬零星几格
        // （都是贴着边界的平格），下一轮磨角再把新带来的小凸起收圆。
        const neighborClasses = i => {
            const cnt = {};
            neighbors4(i).forEach(j => {
                const u = owner[j];
                if (u >= 0 && counts[u] > 0) {
                    cnt[u] = (cnt[u] || 0) + 1;
                }
            });
            return cnt;
        };
        const smoothEdges = () => {
            let switched = 0;
            for (let i = 0; i < N; i += 1) {
                const o = owner[i];
                if (o < 0 || !counts[o] || i === seeds[o] || inCap(i)) {
                    continue;
                }
                const cnt = neighborClasses(i);
                let to = -1;
                let best = 2;    // 需要 ≥3 个同色邻居才算「角」
                Object.keys(cnt).forEach(k => {
                    const u = +k;
                    if (u !== o && cnt[k] > best) {
                        best = cnt[k];
                        to = u;
                    }
                });
                if (to < 0 || !connectedAfterRemove(o, i)) {
                    continue;
                }
                owner[i] = to;
                actual[o] -= 1;
                actual[to] += 1;
                switched += 1;
            }
            return switched;
        };
        for (let k = 0; k < 2; k += 1) {
            if (!smoothEdges()) {
                break;
            }
            refineAreas();
        }

        const byCat = structure.map(() => []);
        for (let i = 0; i < N; i += 1) {
            byCat[owner[i]].push(Math.floor(i / COLS) * COLSP1 + (i % COLS));   // 左上角顶点索引
        }
        // ⑤-2 类间缝：相邻两格类别不同，就记下它们共享的那条网格边。
        // 绘制时用一条极细的暗线描出来——五块颜色因此像镶嵌的碎瓷，
        // 边界一眼看得清；同类内部一条线都不画，整片保持干净。
        // 顺带算出「最大占比类」（dominant）：它的边界单记一份 glassSeams，
        // 绘制时在那道边上叠一条亮线，做出玻璃面板的高光棱边。
        let dominant = 0;
        for (let ci = 1; ci < structure.length; ci += 1) {
            if (byCat[ci].length > byCat[dominant].length) {
                dominant = ci;
            }
        }
        const seams = [];
        const glassSeams = [];
        for (let r = 0; r < ROWS; r += 1) {
            for (let c = 0; c < COLS; c += 1) {
                const ci = owner[r * COLS + c];
                if (ci < 0) {
                    continue;
                }
                if (r > 0 && owner[(r - 1) * COLS + c] !== ci) {
                    // 上边界：顶点 (r,c) → (r,c+1)
                    seams.push(r * COLSP1 + c, r * COLSP1 + c + 1);
                    if (ci === dominant || owner[(r - 1) * COLS + c] === dominant) {
                        glassSeams.push(r * COLSP1 + c, r * COLSP1 + c + 1);
                    }
                }
                const west = c > 0 ? c - 1 : COLS - 1;
                if (owner[r * COLS + west] !== ci) {
                    // 左边界：顶点 (r,c) → (r+1,c)
                    seams.push(r * COLSP1 + c, (r + 1) * COLSP1 + c);
                    if (ci === dominant || owner[r * COLS + west] === dominant) {
                        glassSeams.push(r * COLSP1 + c, (r + 1) * COLSP1 + c);
                    }
                }
            }
        }

        // ⑤-3 平滑类场（raster 模式逐像素采样）：类别栅格上采样 3 倍，
        // 可分离高斯加权（σ≈1.1 格）后逐 hi-res 格 argmax。
        // 类别边界从格级台阶变成平滑曲线，台阶幅度降到 1/3 格——
        // 这是「图案丑」的根治：极区扇形楔齿、精调阶梯全部被抹圆。
        // 高斯模糊质量守恒，各类面积基本不变；极冠行整行抄色（极冠内无边界）。
        // S=6：平滑场等值线的量化步长 = 1/S base 格。S=3 时暗边描线
        // 每 1/3 格一台阶，小斑块（2% 类）边缘看得出方块感；
        // S=6 步长减半，边界更顺滑（2026-11-19 取证）。计算量 ~4 倍，实测 buildSphere 仍 <300ms
        const S = 6;
        const S_ROWS = ROWS * S;
        const S_COLS = COLS * S;
        const smoothField = new Int16Array(S_ROWS * S_COLS);
        {
            // σ 要大于格子尺寸，凸角处对角类权重才能过半，台阶才被抹圆；
            // σ=1.8 格 + 3 格半径。权重必须按**连续距离**求值（exp(-d²/σ²)）：
            // 之前按整数偏移查表，同一 base 格内所有 hi-res 格权重完全相同，
            // 平滑场退化成 base 分区的精确放大，边界仍是台阶（预览取证）。
            // 1.8 比 1.6 过渡带宽约一成——球缘（limb）处投影把横向压缩到
            // 1/3 以下，过渡带太窄会退化成锯齿（预览取证 2026-11-19）
            const SIGMA2 = 2 * 1.8 * 1.8;
            const rowW = [];    // rowW[r2][k]：hi-res 行 r2 对 base 行 rMid+k 的高斯权重
            for (let r2 = 0; r2 < S_ROWS; r2 += 1) {
                const u = (r2 + 0.5) / S - 0.5;
                const rMid = Math.round(u);
                const ws = [];
                for (let k = -3; k <= 3; k += 1) {
                    const r = rMid + k;
                    if (r < 0 || r >= ROWS) {
                        ws.push(0);
                    } else {
                        const dy = u - r;
                        ws.push(Math.exp(-(dy * dy) / SIGMA2));
                    }
                }
                rowW.push({ mid: rMid, ws });
            }
            const colW = [];
            for (let c2 = 0; c2 < S_COLS; c2 += 1) {
                const v = (c2 + 0.5) / S - 0.5;
                const cMid = Math.round(v);
                const ws = [];
                for (let k = -3; k <= 3; k += 1) {
                    let dx = v - (cMid + k);
                    // 经度环绕：取最短角距
                    if (dx > COLS / 2) {
                        dx -= COLS;
                    } else if (dx < -COLS / 2) {
                        dx += COLS;
                    }
                    ws.push(Math.exp(-(dx * dx) / SIGMA2));
                }
                colW.push({ mid: cMid, ws });
            }
            const scores = new Float32Array(structure.length);
            for (let r2 = 0; r2 < S_ROWS; r2 += 1) {
                const baseRow = Math.floor((r2 + 0.5) / S);
                if (baseRow === 0 || baseRow === ROWS - 1) {
                    // 极冠行：整行同色，直接抄（极冠内不允许出现类间边界）
                    const capClass = owner[baseRow * COLS];
                    for (let c2 = 0; c2 < S_COLS; c2 += 1) {
                        smoothField[r2 * S_COLS + c2] = capClass;
                    }
                    continue;
                }
                const rw = rowW[r2];
                for (let c2 = 0; c2 < S_COLS; c2 += 1) {
                    const cw = colW[c2];
                    scores.fill(0);
                    for (let kr = 0; kr < 7; kr += 1) {
                        const wrr = rw.ws[kr];
                        if (wrr === 0) {
                            continue;
                        }
                        const r = rw.mid + kr - 3;
                        const rowBase = r * COLS;
                        for (let kc = 0; kc < 7; kc += 1) {
                            let c = cw.mid + kc - 3;
                            c = ((c % COLS) + COLS) % COLS;    // 经度环绕
                            scores[owner[rowBase + c]] += wrr * cw.ws[kc];
                        }
                    }
                    let best = 0;
                    for (let ci = 1; ci < scores.length; ci += 1) {
                        if (scores[ci] > scores[best]) {
                            best = ci;
                        }
                    }
                    smoothField[r2 * S_COLS + c2] = best;
                }
            }
        }

        // ⑥ 标签：各类球面质心（单位向量，供跟随旋转投影）+ 初始静态布局
        const centers = [];
        const labels = [];
        structure.forEach((seg, ci) => {
            let ax = 0;
            let ay = 0;
            let az = 0;
            byCat[ci].forEach(base => {
                const row = Math.floor(base / COLSP1);
                const col = base % COLSP1;
                const sinPsi = sinRow[row] + 1 / ROWS;
                const cosPsi = Math.sqrt(Math.max(0, 1 - sinPsi * sinPsi));
                const phi = ((col + 0.5) / COLS) * Math.PI * 2;
                ax += cosPsi * Math.sin(phi);
                ay += sinPsi;
                az += cosPsi * Math.cos(phi);
            });
            const mag = Math.sqrt(ax * ax + ay * ay + az * az) || 1;
            centers.push({ x: ax / mag, y: ay / mag, z: az / mag });
            const ny = Math.max(-1, Math.min(1, ay / mag));
            labels.push({
                key: seg.key,
                name: seg.name,
                color: seg.color,
                percent: seg.label || Math.round(seg.percent || 0) + '%',
                opacity: 1,
                right: ci % 2 === 0,
                top: COL_TOP + ((ny + 1) / 2) * (COL_BOTTOM - COL_TOP),
            });
        });
        const place = list => {
            list.sort((a, b) => a.top - b.top);
            let down = COL_TOP;
            list.forEach(item => {
                item.top = Math.max(item.top, down);
                down = item.top + LABEL_H + 8;
            });
            if (list.length && list[list.length - 1].top > COL_BOTTOM) {
                let back = COL_BOTTOM;
                for (let i = list.length - 1; i >= 0; i -= 1) {
                    list[i].top = Math.min(list[i].top, back);
                    back = list[i].top - LABEL_H - 8;
                }
                let fwd = COL_TOP;
                list.forEach(item => {
                    item.top = Math.max(item.top, fwd);
                    fwd = item.top + LABEL_H + 8;
                });
            }
        };
        place(labels.filter(item => item.right));
        place(labels.filter(item => !item.right));
        labels.forEach(item => {
            item.left = item.right ? 750 - 6 - LABEL_W : 6;
            item.top = Math.round(Math.max(0, Math.min(620 - LABEL_H, item.top)));
            item.reverse = !item.right;
            item.dotX = item.right ? item.left + 6 : item.left + LABEL_W - 6;
            item.dotY = item.top + LABEL_H / 2;
            const dx = item.dotX - SPHERE_CX;
            const dy = item.dotY - SPHERE_CY;
            const len = Math.sqrt(dx * dx + dy * dy) || 1;
            item.edgeX = SPHERE_CX + (dx / len) * (SPHERE_R + 4);
            item.edgeY = SPHERE_CY + (dy / len) * (SPHERE_R + 4);
        });
        // ⑦ 初始姿态：先在整球上扫一遍「球怎么摆，各类都露得最多」，
        // 取最好的那个角度当进页面时的朝向——分布本身不认轴，朝向只是挑个好看的视角
        const homeQuat = (() => {
            const m = new Float32Array(9);
            let best = IDENTITY_QUAT;
            let bestScore = -1;
            for (let yi = 0; yi < 36; yi += 1) {
                const yaw = (yi / 36) * Math.PI * 2;
                for (let pi = 0; pi < 18; pi += 1) {
                    const pitch = -Math.PI / 2 + (pi + 0.5) / 18 * Math.PI;
                    const q = quatMul(quatAxis(1, 0, 0, pitch), quatAxis(0, 1, 0, yaw));
                    quatMatrix(q, m);
                    let score = 0;
                    let worst = 1;
                    for (let ci = 0; ci < byCat.length; ci += 1) {
                        const list = byCat[ci];
                        if (!list.length) {
                            continue;
                        }
                        let seen = 0;
                        for (let k = 0; k < list.length; k += 1) {
                            const cell = Math.floor(list[k] / COLSP1) * COLS + (list[k] % COLSP1);
                            const o = cell * 3;
                            if (m[6] * cellCenters[o] + m[7] * cellCenters[o + 1] + m[8] * cellCenters[o + 2] > 0.03) {
                                seen += 1;
                            }
                        }
                        const frac = seen / list.length;
                        score += Math.min(frac, 0.62);
                        worst = Math.min(worst, frac);
                    }
                    score += worst * 6;         // 先保证没有哪类整块躲到背面
                    if (score > bestScore) {
                        bestScore = score;
                        best = q;
                    }
                }
            }
            return best;
        })();
        return {
            homeQuat,
            verts,
            vertCount,
            rows: ROWS,
            cols: COLS,
            colsPlus1: COLSP1,
            byCat,
            colors: structure.map(seg => seg.color),
            labels,
            centers,
            cellCenters,
            cellOwner: Int16Array.from(owner),
            seams: Int16Array.from(seams),
            glassSeams: Int16Array.from(glassSeams),
            smoothField,
            smoothRows: S_ROWS,
            smoothCols: S_COLS,
            dominant,
            counts,
            count: N,
        };
    },

    /* 标签跟随旋转：色点钉在「该类当前可见部分」的屏幕上重心——
     * 加权用的是深度 z（正交投影下权重的线性性保证重心 = 可见格投影的重心），
     * 所以色点永远压在自己那块颜色上；标签再沿「球心 → 色点」方向排到球缘外，
     * 可见面积过小时整体淡出；同侧标签垂直避让。 */
    computeLabelGeom() {
        const sph = this.sphere;
        if (!sph || !sph.centers || !sph.centers.length) {
            return null;
        }
        const m = (this.ball && this.ball.m) || IDENTITY_M;
        const m0 = m[0];
        const m1 = m[1];
        const m2 = m[2];
        const m3 = m[3];
        const m4 = m[4];
        const m5 = m[5];
        const m6 = m[6];
        const m7 = m[7];
        const m8 = m[8];
        const cc = sph.cellCenters;
        const ROWS = sph.rows;
        const COLS = sph.cols;
        const per = sph.centers.map(() => ({ cells: [], total: 1 }));
        if (cc) {
            sph.byCat.forEach((list, ci) => {
                const bucket = per[ci];
                bucket.total = list.length || 1;
                list.forEach(base => {
                    const cell = Math.floor(base / sph.colsPlus1) * COLS + (base % sph.colsPlus1);
                    const o = cell * 3;
                    const vx = cc[o];
                    const vy = cc[o + 1];
                    const vz = cc[o + 2];
                    const x1 = m0 * vx + m1 * vy + m2 * vz;
                    const y2 = m3 * vx + m4 * vy + m5 * vz;
                    const z2 = m6 * vx + m7 * vy + m8 * vz;
                    if (z2 <= 0.02) {
                        return;      // 背面格不参与（正交投影会压到正面上）
                    }
                    bucket.cells.push({ cell, x: x1, y: y2, z: z2 });
                });
            });
        }
        // 屏幕点 → 球面格 → 该格归属（正交投影反解，用来验「色点压在自己颜色上」）
        const cellAt = (px, py) => {
            const o = sph.cellOwner;
            if (!o) {
                return -1;
            }
            const x1 = (px - SPHERE_CX) / SPHERE_R;
            const y2 = -(py - SPHERE_CY) / SPHERE_R;
            const z2 = Math.sqrt(Math.max(0, 1 - x1 * x1 - y2 * y2));
            // 相机坐标 → 球面坐标：乘旋转矩阵的转置
            const vx = m0 * x1 + m3 * y2 + m6 * z2;
            const vy = m1 * x1 + m4 * y2 + m7 * z2;
            const vz = m2 * x1 + m5 * y2 + m8 * z2;
            const row = Math.max(0, Math.min(ROWS - 1, Math.floor((vy + 1) / 2 * ROWS)));
            let phi = Math.atan2(vx, vz);
            if (phi < 0) {
                phi += Math.PI * 2;
            }
            const col = Math.max(0, Math.min(COLS - 1, Math.floor(phi / (Math.PI * 2) * COLS)));
            return o[row * COLS + col];
        };
        const geom = sph.centers.map((c, ci) => {
            const bucket = per[ci];
            const cells = bucket.cells;
            const visible = cells.length > 0;
            // 可见部分里挑最大 4-连通块：色点钉在这块当中，别被别家斑块盖住
            let best = cells;
            if (cells.length > 1) {
                const index = new Map();
                cells.forEach((item, i) => index.set(item.cell, i));
                const done = new Uint8Array(cells.length);
                let bestLen = 0;
                for (let i = 0; i < cells.length; i += 1) {
                    if (done[i]) {
                        continue;
                    }
                    const comp = [];
                    const stack = [i];
                    done[i] = 1;
                    while (stack.length) {
                        const k = stack.pop();
                        comp.push(cells[k]);
                        const cell = cells[k].cell;
                        const row = Math.floor(cell / COLS);
                        const col = cell % COLS;
                        [[row - 1, col], [row + 1, col], [row, col - 1], [row, col + 1]].forEach(([nr, nc]) => {
                            if (nr < 0 || nr >= ROWS || nc < 0 || nc >= COLS) {
                                return;
                            }
                            const j = index.get(nr * COLS + nc);
                            if (j !== undefined && !done[j]) {
                                done[j] = 1;
                                stack.push(j);
                            }
                        });
                    }
                    if (comp.length > bestLen) {
                        bestLen = comp.length;
                        best = comp;
                    }
                }
            }
            let dotX = SPHERE_CX;
            let dotY = SPHERE_CY;
            if (visible) {
                let ax = 0;
                let ay = 0;
                let aw = 0;
                best.forEach(item => {
                    ax += item.x * item.z;
                    ay += item.y * item.z;
                    aw += item.z;
                });
                dotX = SPHERE_CX + (ax / aw) * SPHERE_R;
                dotY = SPHERE_CY - (ay / aw) * SPHERE_R;
                // 重心若落到别家色块上（大色块绕着别人长、或自己只剩一条细边），
                // 就吸附到最近的自己格心：色点必须压在自己颜色上，这是标签的意义
                if (cellAt(dotX, dotY) !== ci) {
                    let bestD = Infinity;
                    best.forEach(item => {
                        const px = SPHERE_CX + item.x * SPHERE_R;
                        const py = SPHERE_CY - item.y * SPHERE_R;
                        const d = (px - dotX) * (px - dotX) + (py - dotY) * (py - dotY);
                        if (d < bestD) {
                            bestD = d;
                            dotX = px;
                            dotY = py;
                        }
                    });
                }
            }
            const dx = dotX - SPHERE_CX;
            const dy = dotY - SPHERE_CY;
            const len = Math.sqrt(dx * dx + dy * dy);
            // 方向：球心 → 色点。色点太靠球心时（大色块铺满正面）改用「外沿质量」的朝向，
            // 也就是这块颜色伸得最远的那一侧，标签自然落在它到达的球缘附近
            let ux;
            let uy;
            if (len > SPHERE_R * 0.18) {
                ux = dx / len;
                uy = dy / len;
            } else {
                let ox = 0;
                let oy = 0;
                let ow = 0;
                best.forEach(item => {
                    const r2 = item.x * item.x + item.y * item.y;
                    const w = item.z * r2;
                    ox += item.x * w;
                    oy += item.y * w;
                    ow += w;
                });
                const ol = Math.sqrt(ox * ox + oy * oy);
                if (ol > 1e-6) {
                    ux = ox / ol;
                    uy = -oy / ol;
                } else {
                    ux = Math.cos(ci * 2.399);     // 极端情况：黄金角兜底，稳定不重叠
                    uy = Math.sin(ci * 2.399);
                }
            }
            const right = ux >= 0;
            // 淡出看「朝向观众的程度」而不是可见面积：小类哪怕只露一角，
            // 只要那角正对观众就完全清晰；整块转到背面才消失。
            // （按可见面积算的话，占比 2% 的小类露一点就半透明，读不出来）
            let maxZ = 0;
            cells.forEach(item => {
                if (item.z > maxZ) {
                    maxZ = item.z;
                }
            });
            return {
                right,
                reverse: !right,
                color: sph.labels[ci] && sph.labels[ci].color,
                dotX: Math.round(dotX),
                dotY: Math.round(dotY),
                anchorX: SPHERE_CX + ux * (SPHERE_R + 22),
                anchorY: SPHERE_CY + uy * (SPHERE_R + 22),
                opacity: visible && maxZ > 0.04 ? Math.min(1, 0.45 + (maxZ - 0.04) * 2) : 0,
            };
        });
        // 同侧垂直避让：按 anchorY 排序推开；只排看得见的，看不见的不占座。
        // 夹回的范围是整张画布（球心朝下的色点，标签就该待在球下方，不能硬压回球侧）
        [true, false].forEach(side => {
            const list = geom.filter(g => g.right === side && g.opacity > 0.02)
                .sort((a, b) => a.anchorY - b.anchorY);
            const topLimit = 4;
            const bottomLimit = 620 - LABEL_H - 4;
            let down = topLimit;
            list.forEach(g => {
                g.anchorY = Math.max(g.anchorY, down);
                down = g.anchorY + LABEL_H + 8;
            });
            if (list.length && list[list.length - 1].anchorY > bottomLimit) {
                let back = bottomLimit;
                for (let i = list.length - 1; i >= 0; i -= 1) {
                    list[i].anchorY = Math.min(list[i].anchorY, back);
                    back = list[i].anchorY - LABEL_H - 8;
                }
            }
        });
        // 标签落在球两侧的**固定列**上：x 不跟着色点走，只有 y 跟随——
        // 标签永远排成整齐的两列，读的时候眼睛不用满屏追；「跟随」体现在
        // 上下顺序与高度随球转，颜色跟着色块走，转到背面就淡出。
        const RIGHT_X = SPHERE_CX + SPHERE_R + 18;
        const LEFT_X = SPHERE_CX - SPHERE_R - 18 - LABEL_W;
        geom.forEach(g => {
            g.left = Math.round(g.right ? RIGHT_X : LEFT_X);
            g.top = Math.round(Math.max(0, Math.min(620 - LABEL_H, g.anchorY - LABEL_H / 2)));
            // 钉线：球上的色点 → 球缘出口 → 标签内侧。
            // 线上带方位，标签和色块因此不会“看着是两件东西”。
            g.edgeX = Math.round(SPHERE_CX + (g.dotX - SPHERE_CX) / SPHERE_R * (SPHERE_R - 1));
            g.edgeY = Math.round(SPHERE_CY + (g.dotY - SPHERE_CY) / SPHERE_R * (SPHERE_R - 1));
            g.tieX = Math.round(g.right ? g.left - 8 : g.left + LABEL_W + 8);
            g.tieY = Math.round(g.top + LABEL_H / 2);
        });
        return geom;
    },

    /* 标签位置落盘（节流 100ms，拖动时跟随刷新）。
     * geomArg：paintInner 已算好本帧几何时直接复用，省掉每帧第二次
     * computeLabelGeom（高频拖动帧的纯计算浪费）。 */
    syncLabels(force, geomArg) {
        const geom = geomArg || this.computeLabelGeom();
        if (!geom) {
            return;
        }
        const labels = geom.map((g, ci) => Object.assign({}, this.sphere.labels[ci], g));
        // 标签本帧直接上屏，不依赖 bindload / 写盘回调（以前只暂存
        // pendingLabels，导出被去重或失败就会「球在标签没了」）。
        // 实时拨球时每帧都跟着转（绕过 100ms 节流），静止时仍节流。
        this.pendingLabels = labels;
        const now = Date.now();
        if (!force && !this._liveMode && this.lastLabelAt && now - this.lastLabelAt < 100) {
            return;
        }
        this.lastLabelAt = now;
        this.setData({ donutLabels: labels });
    },

    /* 清整块画板的「物理」像素，与当前帧的 transform 无关。
     * 实时帧把 transform 设成 dpr/div 后，clearRect(0,0,ballW,ballH)
     * 只能擦到左上角 1/div 的面积，右下角会留上一帧的残影；这里临时
     * 切回 identity 擦满整块，再设回 k。setTransform 不可用的老引擎
     * 沿用原来的清法（此时 transform 恒为 dpr，本来就擦得满）。 */
    clearBallCanvas(ctx, k) {
        if (typeof ctx.setTransform === 'function') {
            const W = (this.ballCanvas && this.ballCanvas.width)
                || Math.round(this.ballW * (this.ballDpr || 2));
            const H = (this.ballCanvas && this.ballCanvas.height)
                || Math.round(this.ballH * (this.ballDpr || 2));
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.clearRect(0, 0, W, H);
            ctx.setTransform(k, 0, 0, k, 0, 0);
        } else {
            // 老引擎没有 setTransform：transform 恒为 adopt 时的 dpr，
            // 逻辑尺寸 (ballW, ballH) 正好覆盖整块物理画布，直接擦即可。
            ctx.clearRect(0, 0, this.ballW, this.ballH);
        }
    },

    // 首次绘制时准备画板：优先离屏 canvas（纯软件位图，根本不在页面里），
    // 老基础库不支持时退回页面内那块屏幕外的隐藏 canvas。
    // 两种都只用来「画 + 回读」，球永远由视图层 <image> 显示。
    ensureCanvas(callback) {
        if (this.ballCtx) {
            callback();
            return;
        }
        this.ballQueue = this.ballQueue || [];
        this.ballQueue.push(callback);
        if (this.ballQuerying) {
            return;
        }
        this.ballQuerying = true;
        const adopt = (canvas, width, height) => {
            const dpr = sysInfo().pixelRatio || 2;
            canvas.width = Math.round(width * dpr);
            canvas.height = Math.round(height * dpr);
            let ctx = null;
            try {
                ctx = canvas.getContext('2d');
            } catch (e) {
                ctx = null;
            }
            if (!ctx) {
                return false;
            }
            ctx.scale(dpr, dpr);
            this.ballCanvas = canvas;
            this.ballCtx = ctx;
            this.ballDpr = dpr;
            // 当前帧的「设备像素比例」：静止帧 = dpr，实时帧 = dpr/div。
            // 回读区 / raster 兜底 / 覆盖率探测全部以它为准，保证几何一致。
            this.ballFrameK = dpr;
            this.ballFrameDiv = 1;
            this.ballW = width;
            this.ballH = height;
            this.ballScale = width / 750;
            this.ballRect = { left: 0, top: 0 };
            const maxVerts = (SPHERE_ROWS + 1) * (SPHERE_COLS + 1);
            this.ballPx = new Float32Array(maxVerts);
            this.ballPy = new Float32Array(maxVerts);
            this.ballPz = new Float32Array(maxVerts);
            this.ballQuadX = new Float32Array(8);
            this.ballQuadY = new Float32Array(8);
            this.ballQuadIdx = new Int32Array(4);
            return true;
        };
        const flush = ok => {
            this.ballQuerying = false;
            const queue = ok ? (this.ballQueue || []) : [];
            this.ballQueue = [];
            queue.forEach(fn => fn());
        };
        // ① 离屏画板：只在「导出模式」用（回读最可靠、原生层绝不上屏）。
        // 直显模式必须画在球区里那块 canvas 上——画完就是屏幕上那颗球，
        // 用离屏画板的话屏幕上什么都不会出现（占位球会一直露着）。
        try {
            if (!this.data.ballDirect && typeof wx.createOffscreenCanvas === 'function') {
                const info = sysInfo();
                const unit = (info.windowWidth || 375) / 750;
                const w = 750 * unit;
                const h = 620 * unit;
                const dpr = info.pixelRatio || 2;
                const off = wx.createOffscreenCanvas({
                    type: '2d',
                    width: Math.round(w * dpr),
                    height: Math.round(h * dpr),
                });
                if (off && typeof off.getContext === 'function' && adopt(off, w, h)) {
                    flush(true);
                    return;
                }
            }
        } catch (e) {
            // 老基础库 / 测试环境没有离屏 canvas：走下面的页面内画板
        }
        // ② 球区里那块 canvas（导出模式下是 opacity:0 的幽灵态）
        wx.createSelectorQuery()
            .select('#donut-canvas')
            .fields({ node: true, size: true, rect: true })
            .exec(results => {
                const item = results && results[0];
                if (!item || !item.node || !item.node.getContext
                    || !adopt(item.node, item.width, item.height)) {
                    flush(false);
                    // 首帧 canvas 可能还没挂载完成，延迟补画一次
                    if (!this.ballRetried) {
                        this.ballRetried = true;
                        setTimeout(() => this.drawSphere(), 200);
                    }
                    if (this.isDevTools()) {
                        this.setData({ ballDebug: 'canvas 节点未取到' });
                    }
                    return;
                }
                flush(true);
            });
    },

    /* ——— 球面-数据一致性哨兵 ———
     * 球面永远是「上一次成功重建」的数据，structure 才是页面当前应显示的
     * 数据。两者第一类指纹不一致 = 重建链路在某环断了（取证 2026-11-23
     * 22:21 截图：支出 tab 停着收入球，徽标 s=7/st0=购物——structure 已
     * 换新而球面重建从未完成）。检测到就强制补一次重建。1.5s 冷却 + 
     * _rebuilding 窗口防循环；链路若持续失败，徽标会反复显示异常，但球面
     * 绝不长时间停在错误数据上。返回 true 表示已触发重建（调用方应让出本帧）。 */
    /* 导出失效兜底（写盘失败 / 回读陈旧 / bindload 丢失）。
     * 2026-11-24 重构：ballGhost 一次设定后永不切换，显示层不再参与任何
     * 回退——坏 canvas 层永远不上屏，空窗永远由同色占位球托底。这里只清
     * 导出去重键并排一次轻量重试，绝不 setData 切状态位。 */
    _pipelineFallback(reason) {
        this.lastExportKey = null;
        this._fallbackReason = reason;
        this._scheduleExportRetry();
        if (this.isDevTools()) {
            this.setData({ ballDebug: '导出失效(' + reason + ')→重试' });
        }
    },

    /* 失效后的受控重试：静止不动时不会自己产生下一帧 paint，200ms 后补一次。
     * 有次数上限，避免写盘彻底不可用时无限重画。滚动期间不跑这段——滚动
     * 零 JS，重试只由「导出失败」触发。 */
    _scheduleExportRetry() {
        this._fallbackStreak = (this._fallbackStreak || 0) + 1;
        if (this._fallbackStreak > 8 || this._retryTimer || this.__testHarness) {
            return;
        }
        this._retryTimer = setTimeout(() => {
            this._retryTimer = null;
            this.lastExportKey = null;
            this.drawSphere();
        }, 200);
    },

    /* 换屏看门狗：重建帧 bindload 迟迟不来时的兜底。applyExport 已直接把
     * 顶层切到新槽（不再依赖 bindload 换屏），所以这里只补上本该由 bindload
     * 落定的标签/淡入，绝不回退 canvas 直显（会留屏）。 */
    _promoteWatchdog(expectStamp) {
        if (this._liveMode
            || (this.sphereStamp || 0) !== expectStamp
            || (this._promotedStamp || 0) >= expectStamp) {
            return;
        }
        const slot = this._lastExportSlot;
        if (slot && this.data['ballImg' + slot]) {
            const patch = {};
            if (this.pendingLabels) {
                patch.donutLabels = this.pendingLabels;
                this.pendingLabels = null;
            }
            if (this.ballFadePending) {
                this.ballFadePending = false;
                patch['ballFade' + slot] = true;
            }
            if (patch.donutLabels || patch['ballFade' + slot]) {
                this.setData(patch);
            }
            this._promotedStamp = expectStamp;
            return;
        }
        this._pipelineFallback('换屏超时');
    },

    ensureSphereFresh() {
        // 实时拖动中不重建：重建会让出本帧，覆盖层已藏起来却没画球会露白圆。
        // 静止 force 帧再补，1.5s 冷却与 _rebuilding 窗口照旧防循环
        if (this._liveMode) {
            return false;
        }
        const st0 = this.data.structure && this.data.structure[0];
        if (!st0 || !this.sphere || !this.sphere.st0Key || this._rebuilding) {
            return false;
        }
        const want = st0.key + '@' + Math.round((st0.percent || 0) * 10);
        if (this.sphere.st0Key === want) {
            return false;
        }
        const now = Date.now();
        if (now - (this._guardAt || 0) < 1500) {
            return false;
        }
        this._guardAt = now;
        if (this.isDevTools()) {
            this.setData({ ballDebug: '哨兵:球面落后→重建 ' + (st0.name || st0.key) });
        }
        this.renderRank(this.data.type === 'income' ? 'income' : 'expense');
        return true;
    },

    /* ——— 翻页缩放（2026-11-25）———
     * 用户要「上下滑页面时球渐渐缩小，完全翻过时缩成一个颜色点，往回滑
     * 放大回来」。这里做成一个**只依赖 scrollTop 的纯函数**：
     *   t     = clamp(scrollTop / 行程, 0, 1)
     *   scale = 1 → 0.06（球心为原点，球心始终钉在自己的位置上）
     *   dot   = 后段 0 → 1（球面缩到极小后，一颗当前主色的纯色点接住它）
     * 滚动事件里只 setData 两个纯 CSS 数值（transform / opacity，GPU 合成），
     * **零重画 / 零回读 / 零 PNG 编码 / 零写盘 / 零换 src / 零状态位切换**——
     * 之前「滑上滑下卡」的整条管线一帧都不跑。球仍在 scroll-view 内容流
     * 里，跟着页面自然上下滚；transform 不占布局，下面三格 / 明细分毫不动。
     * 进度量化到 1/100，同档不重复 setData；scrollTop 回退时纯函数自动
     * 把球放大回来，不需要任何计时器 / 状态机 / 动画重放。 */
    handleScroll(e) {
        const top = (e && e.detail && typeof e.detail.scrollTop === 'number')
            ? e.detail.scrollTop : 0;
        const winW = sysInfo().windowWidth || 375;
        const travel = SHRINK_TRAVEL_RPX * winW / 750;
        let t = travel > 0 ? top / travel : 0;
        if (t < 0) { t = 0; }
        if (t > 1) { t = 1; }
        const step = Math.round(t * 100);
        if (step === this._shrinkStep) {
            return;   // 同档不重复 setData，连续滚动的通信量恒定
        }
        this._shrinkStep = step;
        const s = step / 100;
        const eased = s * s * (3 - 2 * s);          // smoothstep，起步/收尾都柔
        const scale = 1 - (1 - SHRINK_MIN_SCALE) * eased;
        let dot = (s - SHRINK_DOT_FROM) / (1 - SHRINK_DOT_FROM);
        if (dot < 0) { dot = 0; }
        if (dot > 1) { dot = 1; }
        // 画面板：几何缩放 + 向上收拢。球心从正常态 (375,302)rpx 一路
        // 平移到「统计」标题下方的终点 (375,SHRINK_END_Y_RPX)。
        // cy 与 scale 同源缓动（scale 已是 smoothstep），起步/收尾都柔，
        // 不会一滑就蹿上去。left = 375(1-s) 让 x 恒 375；top = cy - 262·s
        // 让画板内的球心恒等于 cy —— 球与颜色点始终同心，翻到底正好
        // 收在点上，不会像之前那样留一颗大球在旁边。
        let cy = SHRINK_END_Y_RPX + (BALL_CY_RPX - SHRINK_END_Y_RPX)
            * (scale - SHRINK_MIN_SCALE) / (1 - SHRINK_MIN_SCALE);
        if (cy < SHRINK_END_Y_RPX) { cy = SHRINK_END_Y_RPX; }
        if (cy > BALL_CY_RPX) { cy = BALL_CY_RPX; }
        const lift = BALL_CY_RPX - cy;
        const frame = 'left:' + (SHRINK_ANCHOR_X * (1 - scale)).toFixed(1) + 'rpx;'
            + 'top:' + (cy - SHRINK_ANCHOR_Y * scale).toFixed(1) + 'rpx;'
            + 'width:' + (750 * scale).toFixed(1) + 'rpx;'
            + 'height:' + (620 * scale).toFixed(1) + 'rpx';
        // 后段淡出球面 ink，颜色点淡入接住；兜住「原生层连 CSS 尺寸都不缩」
        // 的引擎，翻到底也只剩一个干净的颜色点。
        let ink = 1;
        if (s > SHRINK_INK_FROM) {
            ink = 1 - (s - SHRINK_INK_FROM) / (1 - SHRINK_INK_FROM);
        }
        if (ink < 0) { ink = 0; }
        if (ink > 1) { ink = 1; }
        const r3 = v => Math.round(v * 1000) / 1000;
        const patch = {
            ballScale: r3(scale),
            ballDot: r3(dot),
            ballFrame: frame,
            ballInk: r3(ink),
            ballLift: r3(lift),
        };
        // 一旦开始缩就锁死旋转：热区由 wx:if 摘掉、手势入口直接 return，
        // 正在跑的惯性循环也立刻停。回到顶部（step 0）才解锁。
        const locked = step > 0;
        if (locked !== this.data.ballLocked) {
            patch.ballLocked = locked;
            if (locked) {
                this.stopBallLoop();
                this.endLiveMode();
                if (this.ball) {
                    this.ball.vx = 0;
                    this.ball.vy = 0;
                    this.ball.dragging = false;
                }
                // 热区会在本次渲染被摘掉，正在球上的 touchend 可能收不到：
                // 主动解锁滚动，避免页面被永久锁死滚不动。
                if (this.data.ballScrollLock) {
                    patch.ballScrollLock = false;
                }
            }
        }
        this.setData(patch);
    },

    onPageScroll() {},

    _onScrollActivity() {},

    _settleAfterScroll() {},

    _recoverFromDirect() {},

    /* ——— 松手惯性：原本那颗球的手感 ———
     * vx/vy 按 0.94 / 0.92 衰减，一帧一帧按当前四元数真的重画
     * （不是换预渲染帧），衰减到阈值自动停并 force 定住末帧。
     * requestBallFrame 优先用 canvas 的 raf，老基础库退回 setTimeout(16)。 */
    startBallLoop() {
        if (this.ballRaf) {
            return;
        }
        const step = () => {
            this.ballRaf = 0;
            const b = this.ball;
            if (!b || b.dragging) {
                return;
            }
            b.vx *= INERTIA_DECAY_X;
            b.vy *= INERTIA_DECAY_Y;
            if (Math.abs(b.vx) + Math.abs(b.vy) < INERTIA_MIN) {
                b.vx = 0;
                b.vy = 0;
                this.paint(true);      // 末帧 force 定住，退出实时模式
                return;
            }
            b.quat = quatNorm(quatMul(
                quatMul(quatAxis(1, 0, 0, b.vy), quatAxis(0, 1, 0, b.vx)),
                b.quat
            ));
            this.syncBallMatrix();
            this.paint();
            this.ballRaf = this.requestBallFrame(step);
        };
        this.ballRaf = this.requestBallFrame(step);
    },

    /* 回读能力重探：只在首帧明确判过「回读无效」后生效，正常态零开销。 */
    resetProbe() {
        if (this.probeOk !== false || this.data.cssBall || this.cssDonut) {
            return;
        }
        this.paintMode = null;
        this.lastExportKey = null;
        this.probeCov = -1;
        this.probeColors = null;
    },

    drawSphere() {
        if (!this.sphere || !this.sphere.count || this.data.rankEmpty || this.data.viewState !== 'ready') {
            return;
        }
        this.ensureCanvas(() => this.paint(true));
    },

    isDevTools() {
        return sysInfo().platform === 'devtools';
    },

    /* 是否 Skyline 渲染。真机信任页面实例的 renderer 字段；devtools 里
     * 该字段不可靠——取证 2026-11-23：模拟器徽标显示「当前渲染模式
     * Skyline」但 renderer 未标识（首帧走了 WebView 探测路径），也有过
     * 「配置 skyline + 实际 WebView」的反向组合（当日早些录屏，首帧冻结）。
     * devtools 一律以 detectSkylineRuntime 的 CSS 能力探测结论为准，
     * 探测未回来时按 WebView 路径试探（结论回来后 resolveSkylineRuntime
     * 会推翻重画）。 */
    isSkyline() {
        if (this.isDevTools()) {
            return this.skylineRuntime === true;
        }
        return this.renderer === 'skyline';
    },

    /* 斑块绘制策略（按平台排序，录像取证结论 2026-11-19）：
     * 真机真 canvas 无路径长度缺陷，batch 最快；
     * 开发者工具显示端：超长路径（batch）与中等路径（chunk 48格≈200条命令）填充
     * 都被丢弃，putImageData 上屏内容异常（整盘一律显示第一类颜色）——只有
     * 命令数极少的小路径（钉线 10 条命令）能正常显示。故 devtools 首选
     * small（每 4 格一次 fill，约 18 条命令，与钉线同量级）。 */
    paintModes() {
        // 直显模式（WebView / 开发者工具）：canvas 同层上屏，必须避开
        // devtools 的两个显示端缺陷——putImageData 上屏异常（整盘一律显示
        // 第一类颜色，取证 2026-11-25 纯色球截图）、超长路径填充被丢弃。
        // small 每 4 格一次 fill（约 18 条命令），与已验证可显示的钉线同
        // 量级，斑块 / 类间缝 / 玻璃棱边都能正常显示。真机 WebView 无
        // 路径长度缺陷，batch 最快。
        if (this.data.ballDirect) {
            return this.isDevTools() ? ['small', 'single'] : ['batch', 'chunk', 'single'];
        }
        /* 导出模式（真机 Skyline）——19:45 真机录屏取证改判：
         * 球的最终画面来自 getImageData 回读，不是 canvas 直显。真机离屏
         * canvas 的长路径填充（chunk 每 48 格一次 fill）压根没写进回读
         * 缓冲，回读里只剩后续那几条简单的光照 fillRect；导出的 PNG 几乎
         * 全透明 → <image> 看不见 → 露出 CSS 占位球（ballBaseColor + 径向
         * 渐变的纯色圆）。录屏里球区 6 秒零变化，就是这颗静态占位球，
         * 用户拨球时「球不转 / 没有斑块」由此而来。
         * raster 把球面逐像素算好后一次 putImageData 写进 CPU 端缓冲，
         * 不依赖 GPU 路径填充，是导出链路唯一可靠的斑块来源；chunk 只作
         * 降级。devtools 若仍走这条（热重载残留）同样首选 raster。 */
        return this.isDevTools() ? ['raster', 'small', 'single'] : ['raster', 'chunk', 'small', 'single'];
    },

    /* CSS 占比圆（历史兜底，现不再自动触发）。
     * 用户明确要求「原本的 3D 球」（截图 2026-11-24 17:52 的 conic 饼图
     * 不是他要的），所以 paint / _pipelineFallback 里两处自动降级已移除：
     * 回读无效或导出管线反复失败时都保持 canvas 直显 3D 斑块球，并由
     * resetProbe 重探回读能力争取回到随页面滚动的 image 覆盖层。
     * 保留本方法仅作手动兜底与兼容旧状态；paintInner 开头会强制退出
     * 任何残留的 cssBall 态。 */
    enterCssDonut() {
        this.cssDonut = true;
        this.paintMode = null;
        this.lastExportKey = null;
        this.setData({
            cssBall: true,
            cssBallStyle: this.buildCssBallStyle(),
            ballImgA: '',
            ballImgB: '',
            ballImgTop: 'A',
            ballDebug: this.isDevTools() ? 'css-donut 兜底' : '',
        });
        this.syncLabels(true);
    },

    buildCssBallStyle(structureArg) {
        const structure = structureArg || this.data.structure || [];
        let acc = 0;
        const stops = structure.map(seg => {
            const from = acc;
            acc = Math.min(100, acc + (Number(seg.percent) || 0));
            return String(seg.color) + ' ' + from.toFixed(2) + '% ' + acc.toFixed(2) + '%';
        });
        if (!stops.length) {
            return 'background-color: #C9C2B8;';
        }
        if (acc < 100) {
            stops[stops.length - 1] = stops[stops.length - 1].replace(/ [\d.]+%$/, ' 100%');
        }
        // 用 background-image 长属性：Skyline 对 background 简写 + 渐变的
        // 解析不稳（实测简写整条丢弃、圆显示成白壳），长属性两端都可靠。
        // 同时给一层 background-color 保底：即使 conic-gradient 整条被
        // 引擎丢弃，圆也显示为第一类的颜色（红/绿），绝不再是白壳圆
        // （取证 2026-11-23 / 11-24 两次白圆）。
        const first = String((structure[0] && structure[0].color) || '');
        const base = /^#[0-9A-Fa-f]{6}$/.test(first) ? first : '#C9C2B8';
        return 'background-color: ' + base + '; background-image: conic-gradient('
            + stops.join(', ') + ');';
    },

    /* 按策略画斑块，返回实际使用的模式（raster 不可用时自动落到 chunk）。
     * fast 为历史参数：实时拖动分层移除后恒传 false，光栅化始终全分辨率。 */
    drawPatchesMode(ctx, sph, mode, fast) {
        if (mode === 'raster' && this.paintRaster(ctx, sph, fast)) {
            return 'raster';
        }
        if (mode === 'raster') {
            mode = 'chunk';
        }
        this.drawPatches(ctx, sph, mode);
        return mode;
    },

    /* raster 策略：把球面逐像素光栅化成 ImageData 一次 putImageData 上屏。
     * 每个像素：屏幕坐标 → 归一化球面点（前半球）→ 逆旋转回球面坐标 →
     * sinψ 定行、φ 定列 → 查类别色。圆缘做 1 设备像素抗锯齿过渡。
     * 整帧只有 1 条 putImageData 命令，任何 canvas 实现（包括开发者工具的
     * 显示合成器）都不会丢弃它；面积正比性质与网格分块完全一致。 */
    paintRaster(ctx, sph, fast) {
        // 与当前帧的画布 transform 保持一致：实时帧球画在 1/div 的
        // 小区域里，putImageData / 回读也必须落在同一小块，否则白圆
        // 兜底会写到大区域而回读区拿不到内容。
        const dpr = this.ballFrameK || this.ballDpr || 2;
        const f = this.ballScale || 0.5;
        const R = SPHERE_R * f;
        const CX = SPHERE_CX * f;
        const CY = SPHERE_CY * f;
        const W = Math.round(this.ballW * dpr);
        const H = Math.round(this.ballH * dpr);
        const x0 = Math.max(0, Math.floor((CX - R) * dpr));
        const y0 = Math.max(0, Math.floor((CY - R) * dpr));
        const w = Math.min(Math.ceil(R * 2 * dpr) + 1, W - x0);
        const h = Math.min(Math.ceil(R * 2 * dpr) + 1, H - y0);
        if (w <= 0 || h <= 0) {
            return false;
        }
        if (!this.ballImg || this.ballImgW !== w || this.ballImgH !== h) {
            /* CPU 端像素缓冲是导出链路的最后一道保险：真机 Skyline 的
             * 离屏 canvas 完全可能没有 createImageData / putImageData，
             * 但纯 JS 逐像素算好的斑块照样能直接编码成 PNG。绝不因为
             * 少一个 canvas API 就退回「只画不导出」→ 露出占位纯色球。 */
            this.ballImg = typeof ctx.createImageData === 'function'
                ? ctx.createImageData(w, h)
                : { data: new Uint8ClampedArray(w * h * 4) };
            this.ballImgW = w;
            this.ballImgH = h;
        }
        const data = this.ballImg.data;
        const ROWS = sph.rows;
        const COLS = sph.cols;
        const COLSP1 = sph.colsPlus1;
        // 格子 → 类目（格子左上角顶点索引 → row/col）。
        // 球面结构与调色板在两次重建之间不变：缓存到球面对象上，
        // 拖动帧直接复用（每帧重建 3200 格映射纯属浪费）
        let colors = sph._rasterColors;
        if (!sph._rasterCatAt || sph._rasterCatAt.length !== ROWS * COLS || !colors) {
            const catAt = new Int8Array(ROWS * COLS);
            sph.byCat.forEach((cells, ci) => {
                for (let k = 0; k < cells.length; k += 1) {
                    const base = cells[k];
                    catAt[Math.floor(base / COLSP1) * COLS + (base % COLSP1)] = ci;
                }
            });
            sph._rasterCatAt = catAt;
            colors = sph.colors.map(hex => {
                const v = parseInt(hex.slice(1), 16);
                return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
            });
            sph._rasterColors = colors;
        }
        const m = (this.ball && this.ball.m) || IDENTITY_M;
        const twoPi = Math.PI * 2;
        // 平滑类场：边界是 blur+argmax 出来的平滑曲线，逐像素采样它，
        // 并在类别混合处烤入一道暗边（替代缝线，跟随平滑曲线不跟网格）；
        // dominant 类的像素再烤入玻璃扫光（线性渐变按绝对坐标求值，
        // 与 drawGlassPane 同一条渐变——quads 路径的玻璃在 raster 下会
        // 跨过平滑边界漏到邻类上，所以 raster 必须自己烤）。
        const field = sph.smoothField;
        const S_ROWS = sph.smoothRows;
        const S_COLS = sph.smoothCols;
        const dark = this.data.theme === 'dark';
        const sweepStops = dark
            ? [[0, 0.08], [0.20, 0.025], [0.38, 0], [0.50, 0.02], [0.58, 0], [0.84, 0.03], [1, 0]]
            : [[0, 0.15], [0.20, 0.05], [0.38, 0], [0.50, 0.04], [0.58, 0], [0.84, 0.06], [1, 0]];
        const gx0 = CX - R * 1.02, gy0 = CY - R * 0.98;
        const gdx = (CX + R * 1.05) - gx0, gdy = (CY + R * 1.02) - gy0;
        const gLen2 = gdx * gdx + gdy * gdy;
        const sweepAlpha = (pxDev, pyDev) => {
            let t = ((pxDev - gx0) * gdx + (pyDev - gy0) * gdy) / gLen2;
            if (t <= 0) {
                return sweepStops[0][1];
            }
            if (t >= 1) {
                return sweepStops[sweepStops.length - 1][1];
            }
            for (let k = 1; k < sweepStops.length; k += 1) {
                if (t <= sweepStops[k][0]) {
                    const t0 = sweepStops[k - 1][0];
                    const t1 = sweepStops[k][0];
                    const f = t1 > t0 ? (t - t0) / (t1 - t0) : 0;
                    return sweepStops[k - 1][1] + (sweepStops[k][1] - sweepStops[k - 1][1]) * f;
                }
            }
            return 0;
        };
        // 历史 fast 通道（实时拖动 2×2 抽样）已停用，stride 恒为 1：
        // 球现在是静态图，只在数据变化时画一次，画质优先。
        const stride = fast ? 2 : 1;
        for (let j = 0; j < h; j += stride) {
            const ny = -(((y0 + j + 0.5) / dpr) - CY) / R;
            const ny2 = ny * ny;
            const rowH = Math.min(stride, h - j);
            for (let i = 0; i < w; i += stride) {
                const nx = (((x0 + i + 0.5) / dpr) - CX) / R;
                const d2 = nx * nx + ny2;
                const colW = Math.min(stride, w - i);
                let rr = 0;
                let gg = 0;
                let bb = 0;
                let aa = 0;
                if (d2 < 1) {
                const nz = Math.sqrt(1 - d2);
                // 逆旋回球面坐标（旋转矩阵的转置，与 paint 正向一一对应）
                const vx = m[0] * nx + m[3] * ny + m[6] * nz;
                const vy = m[1] * nx + m[4] * ny + m[7] * nz;
                const vz = m[2] * nx + m[5] * ny + m[8] * nz;
                if (field) {
                    // 平滑类场采样：双线性取 4 个 hi-res 格的颜色按距离混合，
                    // 混合权重给出「纯度」——纯度越低越贴边界，烤入暗边
                    let fu = (vy + 1) * 0.5 * S_ROWS - 0.5;
                    if (fu < 0) {
                        fu = 0;
                    }
                    if (fu > S_ROWS - 1) {
                        fu = S_ROWS - 1;
                    }
                    let r0 = Math.floor(fu);
                    let r1 = r0 + 1;
                    const wy = fu - r0;
                    if (r1 > S_ROWS - 1) {
                        r1 = S_ROWS - 1;
                    }
                    let phi = Math.atan2(vx, vz);
                    if (phi < 0) {
                        phi += twoPi;
                    }
                    let fv = (phi / twoPi) * S_COLS - 0.5;
                    let c0 = Math.floor(fv);
                    const wx = fv - c0;
                    const wrap = x2 => ((x2 % S_COLS) + S_COLS) % S_COLS;
                    const c1 = wrap(c0 + 1);
                    c0 = wrap(c0);
                    const s00 = field[r0 * S_COLS + c0];
                    const s01 = field[r0 * S_COLS + c1];
                    const s10 = field[r1 * S_COLS + c0];
                    const s11 = field[r1 * S_COLS + c1];
                    const k00 = (1 - wy) * (1 - wx);
                    const k01 = (1 - wy) * wx;
                    const k10 = wy * (1 - wx);
                    const k11 = wy * wx;
                    const cA = colors[s00];
                    const cB = colors[s01];
                    const cC = colors[s10];
                    const cD = colors[s11];
                    rr = cA[0] * k00 + cB[0] * k01 + cC[0] * k10 + cD[0] * k11;
                    gg = cA[1] * k00 + cB[1] * k01 + cC[1] * k10 + cD[1] * k11;
                    bb = cA[2] * k00 + cB[2] * k01 + cC[2] * k10 + cD[2] * k11;
                    // 暗边：仅当 4 个采样格不全同类（贴边界）才压暗——
                    // 同类内部权重虽然也随亚像素位置波动，但不能跟着波动，
                    // 否则整颗球会出现织物纹理（预览取证 2026-11-19）
                    if (s00 !== s01 || s00 !== s10 || s00 !== s11) {
                        // 主类总权重 = 该类在 4 格中的权重之和。
                        // 零分配分组（每帧上万次调用，per-pixel 建 tallyMap
                        // 对象是 GC 掉帧源）：4 个槽位按首现顺序归组取最大组
                        let w0 = k00;
                        let w1 = -1;
                        let w2 = -1;
                        let w3 = -1;
                        if (s01 === s00) {
                            w0 += k01;
                        } else {
                            w1 = k01;
                        }
                        if (s10 === s00) {
                            w0 += k10;
                        } else if (w1 >= 0 && s10 === s01) {
                            w1 += k10;
                        } else if (w2 < 0) {
                            w2 = k10;
                        } else {
                            w2 += k10;
                        }
                        if (s11 === s00) {
                            w0 += k11;
                        } else if (w1 >= 0 && s11 === s01) {
                            w1 += k11;
                        } else if (w2 >= 0 && s11 === s10) {
                            w2 += k11;
                        } else if (w3 < 0) {
                            w3 = k11;
                        } else {
                            w3 += k11;
                        }
                        let majW = w0;
                        if (w1 > majW) {
                            majW = w1;
                        }
                        if (w2 > majW) {
                            majW = w2;
                        }
                        if (w3 > majW) {
                            majW = w3;
                        }
                        // 球缘（limb）附近投影横向压缩，暗边会退化成锯齿线，
                        // 按 nz（视线深度）衰减：limb 处只保留 30% 暗边
                        const limb = nz < 0.55 ? 0.3 + 0.7 * (nz / 0.55) : 1;
                        const seamK = 1 - (1 - majW) * (dark ? 0.45 : 0.36) * limb;
                        rr *= seamK; gg *= seamK; bb *= seamK;
                    }
                    // 玻璃扫光：dominant 类按绝对坐标求值线性渐变
                    let sweep = 0;
                    if (s00 === sph.dominant || s01 === sph.dominant || s10 === sph.dominant || s11 === sph.dominant) {
                        const share = (s00 === sph.dominant ? k00 : 0) + (s01 === sph.dominant ? k01 : 0)
                            + (s10 === sph.dominant ? k10 : 0) + (s11 === sph.dominant ? k11 : 0);
                        sweep = sweepAlpha(x0 + i, y0 + j) * share;
                    }
                    const inv = 1 - sweep;
                    rr = rr * inv + 255 * sweep;
                    gg = gg * inv + 255 * sweep;
                    bb = bb * inv + 255 * sweep;
                } else {
                    let row = ((vy + 1) * 0.5 * ROWS) | 0;
                    if (row >= ROWS) {
                        row = ROWS - 1;
                    } else if (row < 0) {
                        row = 0;
                    }
                    let phi = Math.atan2(vx, vz);
                    if (phi < 0) {
                        phi += twoPi;
                    }
                    let col = ((phi / twoPi) * COLS) | 0;
                    if (col >= COLS) {
                        col = COLS - 1;
                    }
                    const c = colors[catAt[row * COLS + col]];
                    rr = c[0];
                    gg = c[1];
                    bb = c[2];
                }
                const a = (1 - Math.sqrt(d2)) * R * dpr;    // 圆缘 1 设备像素过渡
                aa = a >= 1 ? 255 : (a <= 0 ? 0 : (a * 255) | 0);
                }
                // 把这一采样写满 stride×stride 块（圆外整块清透明），
                // 保证复用缓冲的每一个像素本帧都被覆盖，不留残帧
                for (let dj = 0; dj < rowH; dj += 1) {
                    const rowBase = (j + dj) * w * 4;
                    for (let di = 0; di < colW; di += 1) {
                        const o = rowBase + (i + di) * 4;
                        data[o] = rr;
                        data[o + 1] = gg;
                        data[o + 2] = bb;
                        data[o + 3] = aa;
                    }
                }
            }
        }
        if (typeof ctx.putImageData === 'function') {
            try {
                ctx.putImageData(this.ballImg, x0, y0);
            } catch (e) {
                // 显示端不接受这块位图不影响 CPU 像素本身可用
            }
        }
        return true;
    },

    /* CPU 像素兜底帧补球面明暗：paintRaster 已经有斑块 / 暗边 / 玻璃扫光，
     * 缺的是 paintInner ② 那两层 ctx 径向渐变。这里按同一套 stops 直接
     * 烤进 RGBA，兜底帧才不会变成「有斑块但发平的圆盘」。只改球内不透
     * 明像素，圆缘那 1 设备像素抗锯齿 alpha 原样保留。 */
    bakeBallShade(data, w, h) {
        const dpr = this.ballFrameK || this.ballDpr || 2;
        const f = this.ballScale || 0.5;
        const R = SPHERE_R * f;
        const CX = SPHERE_CX * f;
        const CY = SPHERE_CY * f;
        const x0 = Math.max(0, Math.floor((CX - R) * dpr));
        const y0 = Math.max(0, Math.floor((CY - R) * dpr));
        const dark = this.data.theme === 'dark';
        // 正数 = 白色高光 alpha，负数 = 黑色暗角 alpha；stop 与 ctx 渐变一致
        const stops = dark
            ? [[0, 0.16], [0.34, 0.04], [0.68, 0], [0.88, -0.12], [1, -0.26]]
            : [[0, 0.24], [0.34, 0.04], [0.68, 0], [0.88, -0.16], [1, -0.34]];
        const hx = CX - R * 0.46;
        const hy = CY - R * 0.52;
        const gx = CX - R * 0.42;
        const gy = CY - R * 0.48;
        const glossA = dark ? 0.14 : 0.22;
        const lerp = t => {
            for (let k = 1; k < stops.length; k += 1) {
                if (t <= stops[k][0]) {
                    const t0 = stops[k - 1][0];
                    const t1 = stops[k][0];
                    const u = t1 > t0 ? (t - t0) / (t1 - t0) : 0;
                    return stops[k - 1][1] + (stops[k][1] - stops[k - 1][1]) * u;
                }
            }
            return stops[stops.length - 1][1];
        };
        for (let j = 0; j < h; j += 1) {
            const py = (y0 + j + 0.5) / dpr;
            for (let i = 0; i < w; i += 1) {
                const o = (j * w + i) * 4;
                if (data[o + 3] < 8) {
                    continue;
                }
                const pxx = (x0 + i + 0.5) / dpr;
                const dx = (pxx - hx) / R;
                const dy = (py - hy) / R;
                const t = Math.sqrt(dx * dx + dy * dy) / 1.02;
                const a = lerp(t > 1 ? 1 : t);
                const gd = Math.sqrt((pxx - gx) * (pxx - gx) + (py - gy) * (py - gy)) / (R * 0.46);
                const ga = gd >= 1 ? 0
                    : (gd <= 0.5 ? glossA + (0.05 - glossA) * (gd / 0.5) : 0.05 * (1 - gd) / 0.5);
                let r = data[o];
                let g = data[o + 1];
                let b = data[o + 2];
                if (a > 0) {
                    r += (255 - r) * a;
                    g += (255 - g) * a;
                    b += (255 - b) * a;
                } else if (a < 0) {
                    r *= 1 + a;
                    g *= 1 + a;
                    b *= 1 + a;
                }
                if (ga > 0) {
                    r += (255 - r) * ga;
                    g += (255 - g) * ga;
                    b += (255 - b) * ga;
                }
                data[o] = r;
                data[o + 1] = g;
                data[o + 2] = b;
            }
        }
    },

    /* 球面斑块绘制。mode：
     * batch  —— 整类一条 path 一次 fill（最快，真机 / 真实浏览器都好）
     * small  —— 每 4 格一次 fill（约 18 条命令，devtools 显示端可显示的量级）
     * chunk  —— 每 48 格一次 fill
     * single —— 每格一次 fill（最慢的兜底） */
    drawPatches(ctx, sph, mode) {
        const f = this.ballScale || 0.5;
        const px = this.ballPx;
        const py = this.ballPy;
        const pz = this.ballPz;
        const qx = this.ballQuadX;
        const qy = this.ballQuadY;
        const idx = this.ballQuadIdx;
        const COLSP1 = sph.colsPlus1;
        const limit = mode === 'batch' ? Infinity
            : mode === 'small' ? 4
            : mode === 'chunk' ? 48 : 1;
        sph.byCat.forEach((cells, ci) => {
            if (!cells.length) {
                return;
            }
            const color = sph.colors[ci];
            let pending = 0;
            const flush = () => {
                ctx.fillStyle = color;
                ctx.fill();
                // 同色描一道极细边：消掉相邻多边形之间的抗锯齿白缝
                ctx.strokeStyle = color;
                ctx.lineWidth = Math.max(0.5, 1 * f);
                ctx.stroke();
                pending = 0;
                ctx.beginPath();
            };
            ctx.beginPath();
            for (let k = 0; k < cells.length; k += 1) {
                const base = cells[k];
                idx[0] = base;
                idx[1] = base + 1;
                idx[2] = base + COLSP1 + 1;
                idx[3] = base + COLSP1;
                let n = 0;
                for (let a = 0; a < 4; a += 1) {
                    const i0 = idx[a];
                    const i1 = idx[(a + 1) & 3];
                    const z0 = pz[i0];
                    const z1v = pz[i1];
                    if (z0 >= 0) {
                        qx[n] = px[i0];
                        qy[n] = py[i0];
                        n += 1;
                    }
                    if ((z0 >= 0) !== (z1v >= 0)) {
                        const t = z0 / (z0 - z1v);
                        qx[n] = px[i0] + (px[i1] - px[i0]) * t;
                        qy[n] = py[i0] + (py[i1] - py[i0]) * t;
                        n += 1;
                    }
                }
                if (n >= 3) {
                    ctx.moveTo(qx[0], qy[0]);
                    for (let a = 1; a < n; a += 1) {
                        ctx.lineTo(qx[a], qy[a]);
                    }
                    ctx.closePath();
                    pending += 1;
                    if (pending >= limit) {
                        flush();
                    }
                }
            }
            if (pending > 0) {
                flush();
            }
        });
    },

    /* 玻璃面板：最大占比那一块做成「嵌在球面上的一块玻璃」。
     * 一条斜向扫光（宽反光带 + 中间一道窄棱光）+ 边界亮棱（glassSeams），
     * 底色仍是该类的冷调色，只在上面叠光——所以面积严格不变、颜色可辨。
     * 路径按 48 格一片分次 fill：同一个渐变在绝对坐标下逐片填充是无缝的，
     * 单条 path 的命令量也留在 devtools 能画的范围里。 */
    drawGlassPane(ctx, sph, dark) {
        const di = sph.dominant;
        if (di === undefined || di < 0) {
            return;
        }
        const cells = sph.byCat[di];
        if (!cells || !cells.length) {
            return;
        }
        const f = this.ballScale || 0.5;
        const CX = SPHERE_CX * f;
        const CY = SPHERE_CY * f;
        const R = SPHERE_R * f;
        const px = this.ballPx;
        const py = this.ballPy;
        const pz = this.ballPz;
        const qx = this.ballQuadX;
        const qy = this.ballQuadY;
        const idx = this.ballQuadIdx;
        const COLSP1 = sph.colsPlus1;
        const glass = ctx.createLinearGradient(CX - R * 1.02, CY - R * 0.98, CX + R * 1.05, CY + R * 1.02);
        // 扫光方向固定（左上 → 右下），球怎么转都像同一块玻璃被同一束光扫过。
        // 强度克制：底色是红/绿族，压太高会把颜色冲淡成「塑料壳」。
        glass.addColorStop(0, 'rgba(255,255,255,' + (dark ? 0.10 : 0.15) + ')');
        glass.addColorStop(0.20, 'rgba(255,255,255,' + (dark ? 0.03 : 0.05) + ')');
        glass.addColorStop(0.38, 'rgba(255,255,255,0)');
        glass.addColorStop(0.50, 'rgba(255,255,255,' + (dark ? 0.03 : 0.04) + ')');
        glass.addColorStop(0.58, 'rgba(255,255,255,0)');
        glass.addColorStop(0.84, 'rgba(255,255,255,' + (dark ? 0.04 : 0.06) + ')');
        glass.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = glass;
        let pending = 0;
        ctx.beginPath();
        for (let k = 0; k < cells.length; k += 1) {
            const base = cells[k];
            idx[0] = base;
            idx[1] = base + 1;
            idx[2] = base + COLSP1 + 1;
            idx[3] = base + COLSP1;
            let n = 0;
            for (let a = 0; a < 4; a += 1) {
                const i0 = idx[a];
                const i1 = idx[(a + 1) & 3];
                const z0 = pz[i0];
                const z1v = pz[i1];
                if (z0 >= 0) {
                    qx[n] = px[i0];
                    qy[n] = py[i0];
                    n += 1;
                }
                if ((z0 >= 0) !== (z1v >= 0)) {
                    const t = z0 / (z0 - z1v);
                    qx[n] = px[i0] + (px[i1] - px[i0]) * t;
                    qy[n] = py[i0] + (py[i1] - py[i0]) * t;
                    n += 1;
                }
            }
            if (n >= 3) {
                ctx.moveTo(qx[0], qy[0]);
                for (let a = 1; a < n; a += 1) {
                    ctx.lineTo(qx[a], qy[a]);
                }
                ctx.closePath();
                pending += 1;
                if (pending >= 48) {
                    ctx.fill();
                    pending = 0;
                    ctx.beginPath();
                }
            }
        }
        if (pending > 0) {
            ctx.fill();
        }
    },

    /* 回读球面区域的不透明像素占比：斑块画成功 ≈ π/4 ≈ 78%，失败 ≈ 0。
     * getImageData 不可用时返回 -1（视为无法自检，直接采用当前策略）。 */
    measureBall() {
        const ctx = this.ballCtx;
        if (!ctx || typeof ctx.getImageData !== 'function') {
            return -1;
        }
        const f = this.ballScale || 0.5;
        const dpr = this.ballFrameK || this.ballDpr || 1;
        const R = SPHERE_R * f;
        const CX = SPHERE_CX * f;
        const CY = SPHERE_CY * f;
        const x = Math.max(0, Math.floor((CX - R) * dpr) - 2);
        const y = Math.max(0, Math.floor((CY - R) * dpr) - 2);
        const w = Math.min(Math.ceil(R * 2 * dpr) + 4, Math.round(this.ballW * dpr) - x);
        const h = Math.min(Math.ceil(R * 2 * dpr) + 4, Math.round(this.ballH * dpr) - y);
        if (w <= 0 || h <= 0) {
            return -1;
        }
        try {
            const data = ctx.getImageData(x, y, w, h).data;
            let solid = 0;
            let total = 0;
            const bins = {};
            let solidN = 0;
            for (let i = 3; i < data.length; i += 16) {
                total += 1;
                if (data[i] > 100) {
                    solid += 1;
                    solidN += 1;
                    // 顺带做调色板校验：近白像素（背景/垃圾白）不计色，
                    // 其余按 8 级/通道量化进色桶——真实球面至少有 2 种
                    // 斑块色占优，纯白垃圾回读一个色桶都没有
                    const r = data[i - 3];
                    const g = data[i - 2];
                    const b = data[i - 1];
                    if (r > 235 && g > 235 && b > 235) {
                        continue;
                    }
                    const key = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
                    bins[key] = (bins[key] || 0) + 1;
                }
            }
            // 主色数：占比 ≥2% 的量化色桶数（存实例供首帧探测判定）
            let colors = 0;
            for (const k in bins) {
                if (bins[k] >= solidN * 0.02) {
                    colors += 1;
                }
            }
            this.probeColors = colors;
            return total ? solid / total : -1;
        } catch (e) {
            this.probeColors = -1;
            return -1;
        }
    },

    /* 回读里找得到真实斑块色（≥2 种主色）才算「有效」；结构只有 1 段时
     * 退回纯覆盖率判定。probeColors 由 measureBall 顺带统计。 */
    probeColorsOk() {
        if ((this.data.structure || []).length < 2) {
            return true;
        }
        return (this.probeColors || 0) >= 2;
    },

    /* 画一帧（外壳）：真机/工具环境里重建链路一旦抛异常，球会停在旧帧
     * 且无任何提示（录屏取证 2026-11-23 21:26：切收入构成后球和标签全停
     * 在支出态 8 秒以上）。异常写进调试徽标，一眼定位。 */
    /* ——— 实时拖动模式（性能分层，取证 2026-11-25 两轮真机「转球非常卡」）———
     * 真机 Skyline 的球由内容流里的 <image> 显示，画板是离屏 canvas：
     * 拨动时**不能**跳过导出，否则屏上那颗球根本不会转（历史上试过，
     * 用户明确反对）。每帧必走：getImageData 回读球区 → 纯 JS PNG 编码
     * → writeFile → <image> 重新解码 → setData 换 src。pixelRatio=3 时单帧
     * 约 0.9MB 未压缩 RGBA，单帧远超 40ms 节流，帧堆积 → 严重不跟手。
     *
     * 分层落在「实时帧的画布几何」：手指按住 + 惯性期间（_liveMode），
     * paintInner 把画布 transform 设成 dpr/LIVE_EXPORT_DIV，球面绘制命令
     * 一字不改而自动落到画板左上角一小块，exportBallImage 只回读那一
     * 小块（回读量 1/div²）；相对上一版还整段省掉遍历 0.9MB RGBA 的
     * 盒式平均循环。松手静止后的 force 帧退出实时模式（endLiveMode 清掉
     * lastExportKey 与写盘在飞标志，保证一定重导），恢复 dpr 全尺寸把球
     * 补清晰。显示层状态、A/B 双缓冲、白圆 / 留屏 / 闪白防护、球面斑块
     * 算法、手势全部不变——<image> 的 CSS 尺寸恒定，转动期只是同一颗球
     * 的一张更小的图。 */
    /* 2026-11-25 改回原本的球：_liveMode 只作「正在交互」的标志，用来在
     * 手指拨动 / 惯性期间跳过球面重建、抑制迟到回调看门狗。显示层恒为
     * 内容流里的 <image>，绝不在这里切状态——显示层一动就会出现
     * 空白 / 两颗球 / 留屏。activateLiveLayer 保留为空操作。 */
    beginLiveMode() {
        this._liveMode = true;
        this.lastExportKey = null;
    },

    activateLiveLayer() {},

    endLiveMode() {
        this._liveMode = false;
        this.lastExportKey = null;
        // 静止补清晰帧是最终态，必须抢到一次导出：清掉实时帧遗留的
        // 写盘在飞标志，否则会被限流丢帧，球会一直停在半分辨率糊图上。
        this._exportBusy = false;
        this.stopBallLoop();
        if (this._settleTimer) {
            clearTimeout(this._settleTimer);
            this._settleTimer = 0;
        }
    },

    paint(force) {
        // force = 首帧 / 重建 / 松手静止 / 重试，都是「最终态要上屏」的帧：
        // 退出实时模式，恢复随页面滚动的 image 覆盖层
        if (force && this._liveMode) {
            this.endLiveMode();
        }
        /* 21:06：顶层恒 A，force 帧不再需要「结算换屏窗口」——顶层永远
         * 不切，也就没有窗口可结算。endLiveMode 已清掉 _exportBusy 与
         * lastExportKey，静止帧照常导出全分辨率补清晰，不会被挡住。 */
        try {
            this.paintInner(force);
        } catch (e) {
            console.error('[stats] paint 异常', e);
            if (this.isDevTools()) {
                this.setData({ ballDebug: 'paint异常:' + (e && e.message || e) });
            }
        }
    },

    paintInner(force) {
        const ctx = this.ballCtx;
        const sph = this.sphere;
        if (!ctx || !sph || !sph.count) {
            return;
        }
        // 一致性哨兵：球面落后于 structure 说明重建链路断过，补一次重建
        // （CSS 兜底模式同样受保护——标签也来自球面）
        if (this.ensureSphereFresh()) {
            return;
        }
        // 绝不显示 CSS 占比圆：用户明确要「原本的 3D 球」（截图 2026-11-24
        // 17:52 的 conic 饼图不是他要的）。热重载可能保留上次的
        // cssBall=true，这里无条件退出饼图态；wxml 摘掉的 canvas 节点要
        // 重新查询，setData 回调里重新挂载后再画 3D 球。
        if (this.data.cssBall || this.cssDonut) {
            this.cssDonut = false;
            this.paintMode = null;
            this.lastExportKey = null;
            this.ballCtx = null;
            this.ballQuerying = false;
            this.ballRetried = false;
            this.setData({
                cssBall: false,
                cssBallStyle: '',
                ballImgA: '',
                ballImgB: '',
                ballImgTop: 'A',
            }, () => {
                this.ensureCanvas(() => this.paint(true));
            });
            return;
        }
        // 改回原本的实时球：手指拨动 / 惯性帧统一由 BALL_FRAME_MS 限频，
        // force 帧（首帧 / 切 tab / 切月 / 松手定帧 / 重试）直通。
        // 滚动期间根本不进 paintInner（零 JS），滑上滑下不受影响。
        const now = Date.now();
        if (!force && this.lastPaintAt && now - this.lastPaintAt < BALL_FRAME_MS) {
            return;
        }
        this.lastPaintAt = now;
        /* 实时帧（导出模式）把整颗球按 1/div 的几何比例画进画板左上角：
         * 只改画布 transform，球面所有坐标 / 命令一字不动，getImageData
         * 的回读面积随之降到 1/div²。静止 force 帧恢复 dpr 全尺寸。
         * 直显模式（devtools / WebView）根本不导出，永远不缩。 */
        const liveDiv = (!this.data.ballDirect && this._liveMode) ? LIVE_EXPORT_DIV : 1;
        const dpr0 = this.ballDpr || 2;
        const k = dpr0 / liveDiv;
        if (typeof ctx.setTransform === 'function') {
            ctx.setTransform(k, 0, 0, k, 0, 0);
            this.ballFrameK = k;
            this.ballFrameDiv = liveDiv;
        } else {
            this.ballFrameK = dpr0;
            this.ballFrameDiv = 1;
        }
        const f = this.ballScale || 0.5;
        const CX = SPHERE_CX * f;
        const CY = SPHERE_CY * f;
        const R = SPHERE_R * f;
        const dark = this.data.theme === 'dark';
        const m = (this.ball && this.ball.m) || IDENTITY_M;
        const m0 = m[0];
        const m1 = m[1];
        const m2 = m[2];
        const m3 = m[3];
        const m4 = m[4];
        const m5 = m[5];
        const m6 = m[6];
        const m7 = m[7];
        const m8 = m[8];
        const verts = sph.verts;
        const px = this.ballPx;
        const py = this.ballPy;
        const pz = this.ballPz;
        const V = sph.vertCount;
        for (let i = 0; i < V; i += 1) {
            const o = i * 3;
            const vx = verts[o];
            const vy = verts[o + 1];
            const vz = verts[o + 2];
            const x1 = m0 * vx + m1 * vy + m2 * vz;
            const y2 = m3 * vx + m4 * vy + m5 * vz;
            px[i] = CX + x1 * R;
            py[i] = CY - y2 * R;
            pz[i] = m6 * vx + m7 * vy + m8 * vz;
        }
        this.clearBallCanvas(ctx, k);

        // ① 球面斑块：策略选择（录像取证结论见 paintModes 注释）。
        //    首次绘制按梯队试探，getImageData 回读兜底灾难性失败
        //    （devtools 显示端丢弃无法用回读检出，但 devtools 梯队首选的
        //    small 与已验证可显示的钉线同命令量级，无需显示端探测）。
        if (!this.paintMode) {
            // 直显模式：不做回读能力探测（那套探测只服务于导出管线），
            // 直接锁定 paintModes() 里已验证能在 canvas 上正常显示的策略。
            // 否则探测结论会把画面强制切成 chunk / raster —— chunk 的长
            // 路径填充在 devtools 被丢弃、raster 的 putImageData 上屏异常，
            // 两种都会退化成「只有光照的纯色球」（2026-11-25 截图）。
            if (this.data.ballDirect) {
                this.clearBallCanvas(ctx, k);
                this.paintMode = this.drawPatchesMode(ctx, sph, this.paintModes()[0]);
            // 真机 Skyline（导出模式）——19:45 录屏取证后不再硬锁 chunk：
            // 球的画面来自回读，chunk 的 GPU 长路径填充没进回读缓冲，
            // 锁 chunk 等于永远只导得出一张近乎透明的图，屏上恒是 CSS
            // 占位纯色球。改用 raster 首选 + 一次回读体检；体检不过也
            // 保持 raster（exportBallImage 会拿 CPU 端像素兜底），绝不
            // 退回 GPU 路径策略，也不试 single 那种逐格 fill 的慢路径。
            } else if (this.isSkyline() && !this.isDevTools()) {
                const modes = this.paintModes();
                this.clearBallCanvas(ctx, k);
                let drawn = this.drawPatchesMode(ctx, sph, modes[0]);
                const cov = this.measureBall();
                const readOk = cov > 0.08 && this.probeColorsOk();
                this.probeCov = cov;
                this.probeOk = readOk;
                if (!readOk) {
                    this.clearBallCanvas(ctx, k);
                    drawn = this.drawPatchesMode(ctx, sph, modes[0]);
                    this._probeRetry = true;
                }
                this.paintMode = drawn;
            } else {
                const modes = this.paintModes();
                const tried = [];
                let drawn = modes[0];
                let cov = -1;
                for (let mi = 0; mi < modes.length; mi += 1) {
                    this.clearBallCanvas(ctx, k);
                    drawn = this.drawPatchesMode(ctx, sph, modes[mi]);
                    cov = this.measureBall();
                    tried.push(drawn + ' ' + (cov < 0 ? '无法回读' : Math.round(cov * 100) + '%'));
                    if ((cov > 0.08 && this.probeColorsOk()) || cov < 0) {
                        break;
                    }
                }
                this.probeCov = cov;
                // 回读「有效」需要双重证明：覆盖率够 + 找得到球面斑块色。
                // 取证 2026-11-23 21:10：Skyline devtools 的 getImageData 返回
                // 不透明白色垃圾——旧判据（只看 alpha 覆盖率）被它骗过，
                // 导出管线把白垃圾编码成 PNG → 白壳覆盖层。白色垃圾与空白
                // 回读 alike 判为「回读无效」。
                const readOk = cov > 0.08 && this.probeColorsOk();
                this.probeOk = readOk;
                // devtools 跑 Skyline（「当前渲染模式 Skyline」取证 2026-11-23）：
                // 回读有效 → 保留 raster 策略，交给已验证的导出管线（纯 JS，
                // 不依赖引擎显示合成）；回读无效（空白/白垃圾/不可用）→
                // GPU 直显可信 → 重画 chunk 让 canvas 直接上屏，不切 CSS 兜底。
                if (this.isDevTools() && this.isSkyline()) {
                    if (readOk) {
                        this.paintMode = drawn;
                    } else {
                        this.clearBallCanvas(ctx, k);
                        this.paintMode = this.drawPatchesMode(ctx, sph, 'chunk');
                    }
                } else if (!readOk && cov >= 0) {
                    // 回读无效（空白/白垃圾/不可用）只说明后备缓冲没写进真实
                    // 内容，不代表 canvas 显示端坏。用户明确要「原本的 3D 球」
                    // （截图 2026-11-24 17:52 显示的是 conic 饼图），所以绝不
                    // 再降级成 CSS 占比圆：保持 canvas 直显 3D 斑块球（无 image
                    // 覆盖层时显示层哨兵不会清画布），后续滚动/重建/连续失效
                    // 时 resetProbe 重探回读，恢复就自动回到随页面滚动的管线。
                    this.paintMode = drawn;
                    this._probeRetry = true;
                } else {
                    this.paintMode = drawn;
                }
            }
        } else {
            this.drawPatchesMode(ctx, sph, this.paintMode, false);
        }

        // 渲染链路诊断只写入 data.ballDebug，页面不渲染这行字（界面干净）。
        if (this.isDevTools()) {
            const eng = this.skylineRuntime === true ? 'sky'
                : (this.skylineRuntime === false ? 'web' : 'web?');
            const st0 = this.data.structure && this.data.structure[0];
            this.setData({ ballDebug: eng
                + ' mode=' + this.paintMode
                + ' cov=' + (this.probeCov == null || this.probeCov < 0 ? 'NA' : Math.round(this.probeCov * 100) + '%')
                + ' col=' + (this.probeColors == null ? '?' : this.probeColors)
                + ' s=' + (this.sphereStamp || 0)
                + ' st0=' + (st0 ? (st0.name || st0.key) : '?') });
        }

        // ①-2 玻璃面板：最大占比块先叠一层斜向扫光，再让光照压在上面——
        //     扫光属于「材质表面」，不该浮在明暗之外，否则像贴了张亮纸。
        // raster 模式下扫光已逐像素烤进类场采样（quads 的玻璃会跨过
        // 平滑边界漏到邻类上），这里只服务 quads 路径
        if (this.paintMode !== 'raster') {
            this.drawGlassPane(ctx, sph, dark);
        }

        // ② 球面光照：save + 圆形 clip 把明暗限制在球面内。
        //    不用 globalCompositeOperation='source-atop'——Skyline 的 canvas 2d
        //    对非 source-over 合成模式支持不完整，实测会把整层画布清空，
        //    球面斑块会整个消失（只剩钉线），clip 在两端内核都稳定。
        ctx.save();
        ctx.beginPath();
        ctx.arc(CX, CY, R, 0, Math.PI * 2);
        ctx.clip();
        // 光照克制一点：高光只做「球是圆的」的暗示，不能把色块冲淡成粉白，
        // 暗角只压到能看出球体轮廓，不能糊掉边缘的颜色。
        const shade = ctx.createRadialGradient(CX - R * 0.46, CY - R * 0.52, R * 0.10, CX, CY, R * 1.02);
        shade.addColorStop(0, 'rgba(255,255,255,' + (dark ? '0.16' : '0.24') + ')');
        shade.addColorStop(0.34, 'rgba(255,255,255,0.04)');
        shade.addColorStop(0.68, 'rgba(0,0,0,0)');
        shade.addColorStop(0.88, 'rgba(0,0,0,' + (dark ? '0.12' : '0.16') + ')');
        shade.addColorStop(1, 'rgba(0,0,0,' + (dark ? '0.26' : '0.34') + ')');
        ctx.fillStyle = shade;
        ctx.fillRect(CX - R, CY - R, R * 2, R * 2);

        const gloss = ctx.createRadialGradient(CX - R * 0.42, CY - R * 0.48, 0, CX - R * 0.42, CY - R * 0.48, R * 0.46);
        gloss.addColorStop(0, 'rgba(255,255,255,' + (dark ? '0.14' : '0.22') + ')');
        gloss.addColorStop(0.5, 'rgba(255,255,255,0.05)');
        gloss.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = gloss;
        ctx.fillRect(CX - R, CY - R, R * 2, R * 2);
        ctx.restore();

        // ②-2 类间缝：不同颜色的交界处描一道极细的暗线，同类内部不画。
        //     一条 path 一次 stroke，顶点只有几百个——远低于 devtools 的
        //     单条 path 命令上限；背面的段（投影 z ≤ 0）直接跳过。
        const seams = sph.seams;
        // raster 模式下暗缝已按「纯度」烤进像素（跟随平滑曲线），
        // canvas 缝线走的是网格几何，会跟平滑边界错位
        if (seams && seams.length && this.paintMode !== 'raster') {
            ctx.strokeStyle = dark ? 'rgba(0,0,0,0.38)' : 'rgba(30,26,36,0.24)';
            ctx.lineWidth = Math.max(1, 1.3 * f);
            ctx.lineCap = 'round';
            ctx.beginPath();
            for (let k = 0; k < seams.length; k += 2) {
                const a = seams[k];
                const b = seams[k + 1];
                if (pz[a] <= 0.02 || pz[b] <= 0.02) {
                    continue;
                }
                ctx.moveTo(px[a], py[a]);
                ctx.lineTo(px[b], py[b]);
            }
            ctx.stroke();
        }

        // ②-3 玻璃棱边：最大占比类的外沿压一条亮线——玻璃的厚度感就靠这一道。
        //     先暗缝后亮线：其他块的边界保持暗（分得清），玻璃那块边界是亮的。
        const glassSeams = sph.glassSeams;
        if (glassSeams && glassSeams.length && this.paintMode !== 'raster') {
            ctx.strokeStyle = dark ? 'rgba(255,255,255,0.20)' : 'rgba(255,255,255,0.40)';
            ctx.lineWidth = Math.max(1, 1.5 * f);
            ctx.lineCap = 'round';
            ctx.beginPath();
            for (let k = 0; k < glassSeams.length; k += 2) {
                const a = glassSeams[k];
                const b = glassSeams[k + 1];
                if (pz[a] <= 0.02 || pz[b] <= 0.02) {
                    continue;
                }
                ctx.moveTo(px[a], py[a]);
                ctx.lineTo(px[b], py[b]);
            }
            ctx.stroke();
        }

        // ③ 球外引线 + 球上锚点 + 标签跟随旋转。
        //    线只画在球外（球缘 → 标签内侧），球面上不铺线，避免把色块割花；
        //    球上的锚点是一个白心圆点，位置就是这块颜色的「重心」，
        //    转动时它跟着色块走，标签的线始终拴在它身上。
        const geom = this.computeLabelGeom();
        this.labelGeom = geom;
        if (geom) {
            ctx.strokeStyle = dark ? 'rgba(255,255,255,0.26)' : 'rgba(50,50,50,0.16)';
            ctx.lineWidth = Math.max(1, 1.4 * f);
            ctx.beginPath();
            geom.forEach(g => {
                if (g.opacity > 0.05) {
                    ctx.moveTo(g.edgeX * f, g.edgeY * f);
                    ctx.lineTo(g.tieX * f, g.tieY * f);
                }
            });
            ctx.stroke();
            geom.forEach(g => {
                if (g.opacity > 0.05) {
                    const ax = g.dotX * f;
                    const ay = g.dotY * f;
                    ctx.beginPath();
                    ctx.arc(ax, ay, 5.6 * f, 0, Math.PI * 2);
                    ctx.fillStyle = dark ? 'rgba(0,0,0,0.38)' : 'rgba(255,255,255,0.94)';
                    ctx.fill();
                    ctx.beginPath();
                    ctx.arc(ax, ay, 3.4 * f, 0, Math.PI * 2);
                    ctx.fillStyle = g.color || '#FFFFFF';
                    ctx.fill();
                }
            });
            // 重建帧（切支出/收入、切月）强制换标签，绕过 100ms 节流——
            // 否则快速连续切换时新球会挂着旧标签。复用本帧已算好的几何，
            // 不再让 syncLabels 重复跑一遍 computeLabelGeom
            this.syncLabels(!!this.ballRebuild, geom);
        }

        // ④ 直显模式：canvas 同层渲染，画完这一帧球就已经在屏幕上，
        //    不需要任何导出；球跟着 <scroll-view> 一起滚。
        //    导出模式（真机 Skyline）：canvas 透明，把球区像素导出成 PNG
        //    交给视图层 <image> 显示，避免原生层留屏。
        const rebuild = !!this.ballRebuild;
        this.ballRebuild = false;
        // 改回原本的球：每一帧（首帧 / 切 tab / 切月 / 主题变化 / 手指
        // 拨动 / 惯性帧）都真的重画。滚动期间不进 paintInner。
        // 显示层状态在这里完全不动，不会白圆 / 闪白 / 两颗球 / 留屏。
        if (this.data.ballDirect) {
            this.lastExportKey = null;
        } else {
            this.exportBallImage(rebuild);
        }
        // 标签兜底：导出被去重 / 回读失效 / 写盘失败时不依赖任何回调，
        // 本帧直接上屏。球由占位球或上一帧托底，绝不出现「球在标签没了」。
        if (this.pendingLabels) {
            this.setData({ donutLabels: this.pendingLabels });
            this.pendingLabels = null;
        }
    },

    /* 实时帧降采样：把 w×h 的 RGBA 按 div×div 盒式平均缩成
     * ceil(w/div)×ceil(h/div)。只在手指按住 / 惯性期间用，目的是把
     * PNG 编码（纯 JS 逐字节 CRC + adler）、写盘、image 解码的数据量
     * 一起降到 1/div²；球仍在同一个 <image> 里按固定 321rpx 拉伸显示，
     * 几何 / 位置 / 标签一分不变。静止 force 帧不走这里，仍全分辨率。
     * 任何异常尺寸（w/h < div、数据残缺）都退回原图，绝不黑屏。 */
    downsampleRgba(data, w, h, div) {
        const dw = Math.max(1, Math.ceil(w / div));
        const dh = Math.max(1, Math.ceil(h / div));
        if (div < 2 || !data || data.length < w * h * 4 || (dw === w && dh === h)) {
            return { data: data, width: w, height: h };
        }
        const out = new Uint8ClampedArray(dw * dh * 4);
        for (let y = 0; y < dh; y += 1) {
            const sy0 = y * div;
            const sy1 = Math.min(sy0 + div, h);
            for (let x = 0; x < dw; x += 1) {
                const sx0 = x * div;
                const sx1 = Math.min(sx0 + div, w);
                let r = 0;
                let g = 0;
                let b = 0;
                let a = 0;
                let n = 0;
                for (let sy = sy0; sy < sy1; sy += 1) {
                    let i = (sy * w + sx0) * 4;
                    for (let sx = sx0; sx < sx1; sx += 1) {
                        r += data[i];
                        g += data[i + 1];
                        b += data[i + 2];
                        a += data[i + 3];
                        n += 1;
                        i += 4;
                    }
                }
                const o = (y * dw + x) * 4;
                out[o] = r / n;
                out[o + 1] = g / n;
                out[o + 2] = b / n;
                out[o + 3] = a / n;
            }
        }
        return { data: out, width: dw, height: dh };
    },

    /* 整帧导出：回读球区 → 编码 PNG → 写盘。
     * 改回原本的球后每一帧（含手指拨动 / 惯性帧）都真的走这里一次；
     * paintInner 的 BALL_FRAME_MS 节流限制了最高帧率，_appliedSeq 保证
     * 异步写盘乱序时只有更新的帧上屏（球不会回跳）。21:06 顶层恒 A：
     * A=当前帧（z-index 2）、B=上一帧（z-index 1，只托底解码空窗），
     * 一次 setData 推进两槽，不再有 A/B 换屏竞态。实时帧（_liveMode）
     * 在编码前降采样到 1/LIVE_EXPORT_DIV²，静止 force 帧（paint(true)
     * 已 endLiveMode）走全分辨率补清晰。 */
    exportBallImage(rebuild) {
        const ctx = this.ballCtx;
        const bail = () => false;
        /* 19:45 真机录屏：真机 Skyline 的离屏 canvas 回读可能压根拿不到
         * 斑块（甚至没有 getImageData），旧实现此时直接 bail → <image>
         * 空白 → 露出静态 CSS 占位纯色球，球永远不转。现在 getImageData
         * 只是「优先路径」，拿不到就改吃 raster 的 CPU 端像素。 */
        if (!ctx || !this.sphere || typeof wx.getFileSystemManager !== 'function') {
            return bail();
        }
        // 姿态与主题都没变就不重复导出（动效重播等场景会反复 paint）；
        // 屏上已有同帧图片，画布清空即可。拨球时姿态每帧都变，不跳过。
        const m = (this.ball && this.ball.m) || IDENTITY_M;
        const key = Array.prototype.join.call(m, ',') + '|' + this.data.theme + '|' + (this.sphereStamp || 0);
        // 21:06：顶层恒 'A'，去重判据不能再拿 ballImgTop 当「已有图」标志
        // （它恒为真）。改判 A 槽是否真有一帧上屏：姿态没变且屏上已有图
        // 才跳过，首帧 / 兜底清空后必导出。
        if (key === this.lastExportKey && this.data.ballImgA) {
            return true;
        }
        /* 21:06「还是在抖动」——结构性收敛，不再给双缓冲打补丁。
         * 只要 ballImgTop 会切换，就有解不开的死结：
         *   串行窗口（等 bindload 再切）→ 真机 bindload 慢/不派发时帧
         *     全被丢 → 「翻不动」；
         *   latest-wins（每帧照常写盘、顶层切最新凭证）→ 顶层切过去前
         *     同一个非顶层槽被连写多帧，src 每 40ms 变一次、解码没完成
         *     就被覆盖，bindload 与当前 src 错配；顶层又在 bindload /
         *     60ms 兜底 / paint(force) 结算三处切换 → 切过去时显示的是
         *     滞后帧 → 两代球姿态来回跳（20:11 录屏取证的同款抖动）。
         * 现在取消顶层切换本身：ballImgTop 恒为 'A' 永不改变。
         *   A（z-index 2 顶层）= 当前帧，每帧换 src 单调前进；
         *   B（z-index 1 底层）= 上一帧，只在 A 换 src 的解码空窗托底。
         * 一次 setData 同时更新 A/B，两个节点内容永远只差一帧、且顶层
         * 恒定 → 屏上物理上不存在「A 旧帧 ↔ B 新帧」交替的可能。
         * bindload 换屏 / 60ms 兜底 / _pendingSlot 凭证 / force 结算
         * 整套机制一并删除（见 applyExport）。 */
        // 上一帧的 writeFile 还在飞：丢掉本帧，不让写盘 / 解码堆积。
        // 超时由 300ms 收到 100ms：真机 227KB PNG 写盘通常 30-80ms，
        // 个别环境 success/fail 永不到来时也只挡 100ms，不会把实时
        // 帧率锁成 3fps（那正是「翻不动」的观感）。
        if (this._exportBusy && Date.now() - (this._exportBusyAt || 0) < 100) {
            return true;
        }
        this.lastExportKey = key;
        // 球区（设备像素），与 paintRaster / 当前帧画布 transform 同几何。
        // 实时帧 ballFrameK = dpr/LIVE_EXPORT_DIV，回读面积只有 1/div²。
        const dpr = this.ballFrameK || this.ballDpr || 2;
        const div = this.ballFrameDiv || 1;
        const f = this.ballScale || 0.5;
        const R = SPHERE_R * f;
        const CX = SPHERE_CX * f;
        const CY = SPHERE_CY * f;
        const x0 = Math.max(0, Math.floor((CX - R) * dpr));
        const y0 = Math.max(0, Math.floor((CY - R) * dpr));
        const w = Math.min(Math.ceil(R * 2 * dpr) + 1, Math.round(this.ballW * dpr) - x0);
        const h = Math.min(Math.ceil(R * 2 * dpr) + 1, Math.round(this.ballH * dpr) - y0);
        if (w <= 0 || h <= 0) {
            return bail();
        }
        let img = null;
        if (typeof ctx.getImageData === 'function') {
            try {
                img = ctx.getImageData(x0, y0, w, h);
            } catch (e) {
                img = null;
            }
        }
        let readUsable = !!(img && img.data && img.data.length >= w * h * 4);
        /* 回读质量体检（真机）：只看「有没有不透明像素」会被光照的半透明
         * 暗角 / 引线骗过——它们让 opaque>0、tinted>0，但整颗球其实只有
         * 底色，编码出去就是一张近乎透明的 PNG（19:45 录屏里球静止不动
         * 的根因）。一颗真斑块球不透明覆盖率约 π/4≈78%，且至少有 2 种
         * 主色；低于 0.30 或主色不足 2 种一律判无效，转 CPU 像素兜底。 */
        if (readUsable && !this.__testHarness) {
            const d = img.data;
            let opaque = 0;
            let sampled = 0;
            const bins = {};
            for (let i = 0; i + 3 < d.length; i += 4 * 41) {
                sampled += 1;
                if (d[i + 3] > 80) {
                    opaque += 1;
                    const r = d[i];
                    const g = d[i + 1];
                    const b = d[i + 2];
                    if (r > 235 && g > 235 && b > 235) {
                        continue;    // 近白：背景 / 白色垃圾回读，不计色
                    }
                    const key = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
                    bins[key] = (bins[key] || 0) + 1;
                }
            }
            let mainColors = 0;
            for (const k in bins) {
                if (bins[k] >= Math.max(1, opaque * 0.02)) {
                    mainColors += 1;
                }
            }
            const coverage = sampled ? opaque / sampled : 0;
            const needPatches = (this.data.structure || []).length >= 2;
            if (coverage < 0.30 || (needPatches && mainColors < 2)) {
                readUsable = false;
            }
        }
        /* CPU 兜底只服务「真机导出模式」：ballDirect=false 本身就是 onLoad
         * 按渲染模式算好的结论，不再二次依赖可能缺失的 renderer 字段。
         * devtools / 直显模式本来由 canvas 直接上屏，回读无效时沿用旧
         * 语义（不导出），历史行为一字不变。 */
        const cpuFallback = !this.data.ballDirect && !this.isDevTools();
        if (!readUsable && cpuFallback) {
            /* 回读缺失 / 空白 / 只有底色：直接拿 raster 逐像素算好的 CPU
             * 端缓冲编码，既不依赖 getImageData，也不依赖 putImageData
             * 有没有写进 GPU 后备缓冲。再烤一层球面明暗，球仍是一整颗
             * 会随姿态转动的 3D 斑块球，绝不会退化成静态占位纯色球。 */
            if (typeof this.paintRaster === 'function'
                && this.paintRaster(ctx, this.sphere, false)
                && this.ballImgW === w && this.ballImgH === h) {
                img = { data: this.ballImg.data };
                this.bakeBallShade(img.data, w, h);
                this._fallbackReason = 'CPU 斑块球';
            } else {
                return bail();    // 连 CPU 像素都算不出来：保留上一帧，不出白圆
            }
        } else if (!readUsable) {
            return bail();
        }
        // 重建帧防陈旧：GPU 双缓冲可能让回读拿到上一帧的旧像素——覆盖层
        // 换上来的就是旧球（取证 2026-11-24 05:48 录屏：收入 tab 停支出球，
        // 数据/球面/画布均已正确，只有显示层滞留）。回读里必须找得到新主色
        // 的红绿倾向，且出现了旧配色的反倾向才判陈旧（纯白/空白不算）。
        if (rebuild) {
            const c0 = this.data.structure && this.data.structure[0];
            const hex = c0 && /^[0-9A-Fa-f]{6}$/.test(String(c0.color || '').slice(1)) ? c0.color : '';
            if (hex) {
                const er = parseInt(hex.slice(1, 3), 16);
                const eg = parseInt(hex.slice(3, 5), 16);
                const wantGreen = eg - er > 24;
                const wantRed = er - eg > 24;
                if (wantGreen || wantRed) {
                    const d = img.data;
                    let match = 0;
                    let opposite = 0;
                    for (let i = 0; i + 3 < d.length; i += 64) {
                        if (d[i + 3] < 100) {
                            continue;
                        }
                        if (wantGreen && d[i + 1] - d[i] > 24) {
                            match += 1;
                        } else if (wantRed && d[i] - d[i + 1] > 24) {
                            match += 1;
                        } else if (wantGreen && d[i] - d[i + 1] > 24) {
                            opposite += 1;
                        } else if (wantRed && d[i + 1] - d[i] > 24) {
                            opposite += 1;
                        }
                    }
                    if (match === 0 && opposite > 0) {
                        // 回读疑似上一帧：不再回退 / 不跳过导出（会停在旧配色
                        // 或切显示层），照常把本帧导出，旧帧在下托底。
                        this._fallbackReason = '回读陈旧(仍导出)';
                    }
                }
            }
        }
        // 实时帧的画布 transform 已经缩到 dpr/div，回读区本身就是
        // 1/div² 的小图：球面绘制 / 回读 / 显示层 / A/B 双缓冲 /
        // 帧序号防回跳全部不变。相对全分辨率链路，回读量 / PNG 编码
        // （纯 JS CRC + adler）/ 写盘 / <image> 解码的数据量一起降到
        // 1/div²；相对上一版「先全尺寸回读再盒式降采样」，真正新省的
        // 是整块 0.9MB 的 GPU→CPU 回读与遍历它的盒式平均循环
        // （写盘 / 解码的 PNG 体积不变）。静止 force 帧由 paint(true)
        // 提前 endLiveMode，这里必走全分辨率把球补清晰。
        // 只有 setTransform 不可用、退化成全尺寸回读的实时帧才走旧的
        // 盒式平均降级路径（不黑屏，性能与上一版持平）。
        let enc = { data: img.data, width: w, height: h };
        if (this._liveMode && div === 1) {
            enc = this.downsampleRgba(enc.data, enc.width, enc.height, LIVE_EXPORT_DIV);
        }
        const png = encodePng(enc.width, enc.height, enc.data);
        const fs = wx.getFileSystemManager();
        // 帧序号：写盘是异步的，实时拨球时上一帧的回调可能晚于下一帧
        // 回来。只让比「已上屏帧」更新的回调生效，乱序旧帧一律丢弃，
        // 球单向前进、绝不回跳（滞后但更新的回调照常上屏，不会停住）。
        this._frameSeq = (this._frameSeq || 0) + 1;
        const seq = this._frameSeq;
        /* 21:59 真机录屏（19.91s / 594×1280 / 30fps，视频本体首次落盘）：
         * 球已是完整 3D 斑块球，但球区逐帧差只有 3~4 个离散台阶且严格
         * 循环（自相关 lag=6 ≈ 200ms 最相似）——屏上在回放几张历史帧，
         * 不是球没画、也不是惯性没停。根因是 21:06 的 4 个固定文件名
         * 轮转：同名文件被覆写后，Skyline 的 <image> 按 src 路径命中上一次
         * 的解码缓存，A 的 src 每隔 4 帧指回同一路径就显示 4 帧前的旧
         * 姿态。改成 seq 递增的唯一文件名 + 会话 tag（跨冷启动也不复用），
         * 每个 src 都是全新路径、文件写完不再被覆写 → 物理上不可能命中
         * 旧解码缓存。写盘发起时同步清理 8 帧前的文件（unlinkSync 优先，
         * 异步 unlink 兜底），磁盘恒 ≤ ~10 张，不依赖异步回调排队、不爆配额。 */
        if (!this._ballFileTag) {
            this._ballFileTag = 'b' + Date.now().toString(36);
        }
        const path = ((wx.env && wx.env.USER_DATA_PATH) || '')
            + '/donut-ball-' + this._ballFileTag + '-' + seq + '.png';
        this._ballFiles = this._ballFiles || [];
        this._ballFiles.push(path);
        while (this._ballFiles.length > 8) {
            const stale = this._ballFiles.shift();
            try {
                if (typeof fs.unlinkSync === 'function') {
                    fs.unlinkSync(stale);
                } else {
                    fs.unlink({ filePath: stale, fail: () => {} });
                }
            } catch (e) { /* 文件被占用 / 已不存在：忽略，绝不阻塞球 */ }
        }
        this._lastExportSlot = 'A';
        this._lastExportPath = path;
        // 标记本次写盘在飞：下一帧若还没等到回调就主动丢帧，避免
        // 慢设备上 writeFile / <image> 解码排队越积越长。
        this._exportBusy = true;
        this._exportBusyAt = Date.now();
        const releaseBusy = () => { this._exportBusy = false; };
        const applyExport = () => {
            releaseBusy();
            /* 只丢「比已上屏帧更旧」的乱序回调：真机 writeFile 常慢于
             * 40ms 帧间隔，滞后但更新的回调必须照常上屏（20:41「翻不动」
             * 的根因就是按「最新发起帧」判据把滞后回调整条丢光）；
             * 真正更旧的回调才丢，保证球单向前进、绝不回跳。 */
            if (seq <= (this._appliedSeq || 0)) {
                return;
            }
            this._appliedSeq = seq;
            /* 21:06 结构性收敛：顶层恒 A，一次 setData 同时推进两槽。
             *   A（z-index 2 顶层）= 当前帧，每帧换 src 单调前进；
             *   B（z-index 1 底层）= 上一帧，A 换 src 的解码空窗托底。
             * 两槽内容永远只差一帧、顶层永不切换 → 屏上物理上不存在
             * 「A 旧帧 ↔ B 新帧」两代姿态交替的可能。bindload 换屏 /
             * 60ms 兜底 / _pendingSlot 凭证 / force 结算整套删除。 */
            const patch = {};
            patch.ballImgA = path;
            patch.ballImgB = this._prevShownPath || path;
            this._prevShownPath = path;
            if (this.data.ballImgTop !== 'A') {
                patch.ballImgTop = 'A';    // 只在首帧 / 兜底重置后钉一次
            }
            // 标签跟着这一帧一起上屏，不依赖 bindload 回调
            if (this.pendingLabels) {
                patch.donutLabels = this.pendingLabels;
                this.pendingLabels = null;
            }
            this.setData(patch);
            this._fallbackStreak = 0;
            this._promotedStamp = this.sphereStamp || 0;
        };
        try {
            fs.writeFile({
                filePath: path,
                data: png,
                success: applyExport,
                fail: () => {
                    releaseBusy();
                    // 偶发失败（文件被占用 / 配额边界）：同路径重试一次，
                    // 仍失败也只保留覆盖层重试，绝不回到 canvas 直显（留屏）
                    if (!this._writeRetry) {
                        this._writeRetry = true;
                        this._exportBusy = true;
                        this._exportBusyAt = Date.now();
                        try {
                            fs.writeFile({
                                filePath: path,
                                data: png,
                                success: () => { this._writeRetry = false; applyExport(); },
                                fail: () => {
                                    this._writeRetry = false;
                                    releaseBusy();
                                    this._pipelineFallback('写盘失败');
                                },
                            });
                            return;
                        } catch (e2) {
                            this._writeRetry = false;
                            releaseBusy();
                        }
                    }
                    this._pipelineFallback('写盘失败');
                },
            });
        } catch (e) {
            releaseBusy();
            // 测试 / 异常环境无 FSM：静默跳过
        }
        // 回调丢失兜底：没有覆盖层时球由常驻同色占位球托底（不会白圆），
        // 2s 后若仍没建立 image 就排一次轻量重试。状态位一概不动。
        // 实时拨球 / 惯性期间帧率高，不逐帧排定时器（静止帧才需要兜底）。
        if (!this.__testHarness && !this._liveMode) {
            setTimeout(() => this._exportCallbackWatchdog(), 2000);
        }
        return true;
    },

    /* 21:06：顶层恒 A，换屏兜底整套删除。保留方法名供旧调用 / 测试
     * 兼容，语义改为「只把顶层钉成 A 并落定凭证」，绝不切换 z-index、
     * 绝不回退 canvas 直显（历史录屏 08:41 留屏的根源）。 */
    _forcePromoteIfStale(slot, seq, path) {
        if (this.data.ballImgTop !== 'A') {
            this.setData({ ballImgTop: 'A' });
        }
        this._promotedStamp = this.sphereStamp || 0;
    },

    /* writeFile 的 success/fail 在工具环境里可能一个都不来。此时不切任何
     * 显示层状态（占位球一直在），只排一次重试。 */
    _exportCallbackWatchdog() {
        if (!this.data.ballImgA && !this.data.ballImgB && !this.data.cssBall) {
            this._pipelineFallback('写盘无回调');
        }
    },

    /* 21:06：顶层恒 A，bindload 不再是「换屏时机」——顶层由 applyExport
     * 一次 setData 直接推进（A=当前帧 / B=上一帧），z-index 永不改变。
     * 这里只做两件与「切层」无关的事：
     *   1. 顶层恒 A：若被兜底路径重置过，钉回 'A'（不产生乒乓）；
     *   2. 落定凭证 / 标签 / 重建帧淡入类（都不改 ballImgTop 的槽位
     *      归属，A 始终在 z-index 2）。
     * 迟到 / 重复 / 任意槽的 bindload 都不可能把顶层抢到 B —— 抖动的
     * 三个切换入口（promote / 60ms 兜底 / force 结算）已全部撤销。 */
    handleBallImgLoad(e) {
        const slot = e.currentTarget.dataset.slot;
        if (!slot || !this.data['ballImg' + slot]) {
            return;
        }
        const patch = {};
        // 这一帧真的解码上屏了：只记凭证，显示层状态恒不变
        this._promotedStamp = this.sphereStamp || 0;
        if (this.data.ballImgTop !== 'A') {
            patch.ballImgTop = 'A';
        }
        if (this.pendingLabels) {
            patch.donutLabels = this.pendingLabels;
            this.pendingLabels = null;
        }
        if (this.ballFadePending) {
            this.ballFadePending = false;
            // 只加类不摘：CSS 动画 fill both 自己从 0 过渡回 1 并保持
            patch['ballFade' + slot] = true;
        }
        if (Object.keys(patch).length) {
            this.setData(patch);
        }
    },

    /* ——— 拖动旋转 ——— */
    /* view 的 touch 事件只有 clientX/clientY（x/y 仅 canvas 事件提供），
     * 两者都兼容，否则 lastX 为 undefined → dx=NaN → 球永久卡死。 */
    touchX(touch) {
        return touch.clientX !== undefined ? touch.clientX : touch.x;
    },

    touchY(touch) {
        return touch.clientY !== undefined ? touch.clientY : touch.y;
    },

    // 姿态变了才重算 3×3：绘制时每顶点只做 9 次乘加
    syncBallMatrix() {
        const ball = this.ball;
        if (!ball) {
            return;
        }
        if (!ball.m) {
            ball.m = new Float32Array(9);
        }
        quatMatrix(ball.quat, ball.m);
    },

    /* 滚动锁死锁看门狗（20:41「还是翻不动」）：ballScrollLock=true 会让
     * scroll-y=false，页面不滚 → bindscroll 根本不触发 → handleScroll
     * 里「热区被摘时主动解锁」的兜底永远执行不到。若 touchend/cancel
     * 丢失（热区被 wx:if 摘掉、Skyline 事件差异），整个页面会永久
     * 滚不动。这里用「最后一次 touch 事件」保活：超过 1500ms 没有任何
     * touch 事件就自动解锁；手指持续拨球会一直 touchmove 刷新，不会
     * 误解锁。21:06 把超时从 900ms 提到 1500ms：真机 Skyline 的
     * catchtouch* 在原生手势下可能长时间不派发 touchmove，900ms 会在
     * 手指仍按着球时误解锁 → scroll-y 反复 true/false，页面跟着抖。
     * 超时判定抽成方法，便于单测直接调用。 */
    _scrollLockWatchdogTick() {
        this._scrollLockTimer = 0;
        if (this.data.ballScrollLock && Date.now() - (this._touchAt || 0) >= 1500) {
            this.setData({ ballScrollLock: false });
        }
    },

    _armScrollLockWatchdog() {
        this._touchAt = Date.now();
        if (this.__testHarness) {
            return;    // 测试里手工调用 _scrollLockWatchdogTick 验证
        }
        clearTimeout(this._scrollLockTimer);
        this._scrollLockTimer = setTimeout(() => this._scrollLockWatchdogTick(), 1500);
    },

    _clearScrollLockWatchdog() {
        if (this._scrollLockTimer) {
            clearTimeout(this._scrollLockTimer);
            this._scrollLockTimer = 0;
        }
    },

    handleBallStart(event) {
        // 一旦开始翻页缩放，球就不可以再被拨动旋转（用户要求）。
        // 热区本身也由 wxml 的 wx:if="{{!ballLocked}}" 摘掉，这里是双保险。
        if (this.data.ballLocked) {
            return;
        }
        const touch = event.touches && event.touches[0];
        if (!touch || !this.sphere) {
            return;
        }
        // 触点落在球上：锁住页面滚动。catchtouch* 已吞掉冒泡，这里再把
        // scroll-view 的 scroll-y 关掉兜住 Skyline 原生手势——双保险，
        // 保证「鼠标 / 手指放在球上时页面不可滑动，只能滑动球」。
        if (!this.data.ballScrollLock) {
            this.setData({ ballScrollLock: true });
        }
        this._armScrollLockWatchdog();
        this.stopBallLoop();
        // 上一次松手的 force 补帧别在新一次拖动中途插进来（会退出实时模式）
        if (this._settleTimer) {
            clearTimeout(this._settleTimer);
            this._settleTimer = 0;
        }
        this.beginLiveMode();
        const x = this.touchX(touch);
        const y = this.touchY(touch);
        this.ball.dragging = true;
        this.ball.moved = false;
        this.ball.touched = true;      // 用户自己转过，切月别再掰回初始视角
        this.ball.lastX = x;
        this.ball.lastY = y;
        // 方向判定整套删除：球上的横 / 纵手势都用来拨球（页面已被锁住）
        this.ball.vx = 0;
        this.ball.vy = 0;
    },

    handleBallMove(event) {
        this._touchAt = Date.now();     // 滚动锁看门狗保活
        const ball = this.ball;
        if (this.data.ballLocked) {
            // 拨球途中页面开始滚动：立刻收手，球姿态一点不再变
            if (ball) { ball.dragging = false; }
            return;
        }
        if (!ball || !ball.dragging) {
            return;
        }
        const touch = event.touches && event.touches[0];
        if (!touch) {
            return;
        }
        const dx = this.touchX(touch) - ball.lastX;
        const dy = this.touchY(touch) - ball.lastY;
        ball.lastX = this.touchX(touch);
        ball.lastY = this.touchY(touch);
        // 球上的手势全部用来拨球：不再做横向 / 纵向方向判定，纵向拖动
        // 就是绕屏幕横轴翻转，页面滚动已在按下时被锁住，不会被带动。
        if (Math.abs(dx) + Math.abs(dy) < 0.4) {
            return;
        }
        // 屏幕横拖 → 绕屏幕竖轴转；竖拖 → 绕屏幕横轴转。
        // 两个轴都在相机坐标系里叠加，所以没有「中轴」：怎么拖就怎么翻
        ball.quat = quatNorm(quatMul(
            quatMul(quatAxis(1, 0, 0, dy * 0.0075), quatAxis(0, 1, 0, dx * 0.0085)),
            ball.quat
        ));
        this.syncBallMatrix();
        ball.vx = dx * 0.0085 * 0.85;
        ball.vy = dy * 0.0075 * 0.85;
        ball.moved = true;
        // 本帧按当前四元数真的重画一帧并导出（BALL_FRAME_MS 限频）
        this.paint();
        this.activateLiveLayer();      // 兼容保留：显示层恒定，空操作
    },

    handleBallEnd() {
        this._clearScrollLockWatchdog();
        // 手势结束：无论缩放态与否，先把滚动锁解开。热区可能在手势中途
        // 被 wx:if 摘掉导致 touchend 收不到，这里必须无条件复位，绝不能
        // 把 scroll-y 卡在 false 让整个页面滚不动。
        if (this.data.ballScrollLock) {
            this.setData({ ballScrollLock: false });
        }
        if (this.data.ballLocked) {
            return;   // 缩放中不允许松手惯性继续转
        }
        const ball = this.ball;
        if (!ball) {
            return;
        }
        ball.dragging = false;
        if (!ball.moved) {
            // 只点了一下：不转球，退出实时模式
            this.endLiveMode();
            return;
        }
        // 松手带惯性：vx/vy 按 0.94 / 0.92 衰减，一帧一帧继续转，
        // 衰减到阈值后 force 定住末帧。恢复最开始那颗球的手感。
        this.startBallLoop();
    },

    requestBallFrame(callback) {
        const canvas = this.ballCanvas;
        if (canvas && typeof canvas.requestAnimationFrame === 'function') {
            return canvas.requestAnimationFrame(callback);
        }
        return setTimeout(callback, 16);
    },

    stopBallLoop() {
        if (!this.ballRaf) {
            return;
        }
        const canvas = this.ballCanvas;
        if (canvas && typeof canvas.cancelAnimationFrame === 'function') {
            canvas.cancelAnimationFrame(this.ballRaf);
        } else {
            clearTimeout(this.ballRaf);
        }
        this.ballRaf = 0;
    },

    handleSegTap(event) {
        const index = Number(event.currentTarget.dataset.index);
        if (index === this.data.segIndex) {
            return;
        }
        const type = index === 1 ? 'income' : 'expense';
        this.setData({ segIndex: index, type });
        this.renderDelta(type, ledger.monthSummary(this.monthRecords));
        this.renderRank(type);
    },

    // 「比上月」涨跌：上月没有同口径记录时不显示，避免出现无意义的百分比
    renderDelta(type, summary) {
        const prev = this.prevTotals || { expense: 0, income: 0 };
        const current = type === 'income' ? summary.income : summary.expense;
        const before = type === 'income' ? prev.income : prev.expense;
        const label = type === 'income' ? '收入' : '支出';
        if (!(before > 0)) {
            this.setData({ deltaVisible: false, deltaText: '', deltaClass: '' });
            return;
        }
        const percent = Math.round(((current - before) / before) * 1000) / 10;
        if (percent === 0) {
            this.setData({ deltaVisible: true, deltaText: label + '与上月持平', deltaClass: 'delta-flat' });
            return;
        }
        // 只用支出上涨做提醒色，其余保持中性，避免页面太吵
        const isExpense = type !== 'income';
        let cls = 'delta-flat';
        if (isExpense) {
            cls = percent > 0 ? 'delta-warn' : 'delta-good';
        }
        this.setData({
            deltaVisible: true,
            deltaText: label + '比上月 ' + (percent > 0 ? '↑' : '↓') + ' ' + Math.abs(percent).toFixed(1) + '%',
            deltaClass: cls,
        });
    },

    // 点按某个月的柱子：弹出金额气泡；再点一次收起
    handleTrendTap(event) {
        const index = Number(event.currentTarget.dataset.index);
        this.setData({
            trendActive: this.data.trendActive === index ? -1 : index,
        });
    },

    // 切回 tab / 切月：播放轻量「落定」动效。节点不销毁，交替 settle / settle-alt 强制重播，无闪帧也不刺眼
    replayEntrance() {
        this.setData({ animClass: this.data.animClass === 'settle' ? 'settle-alt' : 'settle' });
    },

    onHide() {
        this.stopBallLoop();
        this.endLiveMode();
        // 21:06：顶层恒 A，换屏兜底定时器 / 待换屏凭证整套已删除，
        // 后台不会再有东西抢顶层，这里只需清滚动锁看门狗。
        this._clearScrollLockWatchdog();
        // 手指按在球上直接切走时 touchend 收不到：无条件解锁，
        // 回来后页面还能照常上下滚，绝不会卡在滚动锁里。
        if (this.data.ballScrollLock) {
            this.setData({ ballScrollLock: false });
        }
    },

    onUnload() {
        this.stopBallLoop();
        if (this._settleTimer) {
            clearTimeout(this._settleTimer);
            this._settleTimer = 0;
        }
        if (this._retryTimer) {
            clearTimeout(this._retryTimer);
            this._retryTimer = 0;
        }
        this._clearScrollLockWatchdog();
        if (this.data.ballScrollLock) {
            this.setData({ ballScrollLock: false });
        }
        this.endLiveMode();
    },

    /* 历史滚动状态清理：滚动逻辑已移除，保留空壳兼容旧调用。 */
    _clearScrollSettle() {},

    handleRetry() {
        this.loadData();
    },

    handleOpenYear() {
        wx.navigateTo({ url: '/pages/year/year' });
    },
});
