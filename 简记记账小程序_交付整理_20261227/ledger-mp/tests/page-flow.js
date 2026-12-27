// 简记 · 统计页流程自测
// 运行：node tests/page-flow.js
// 做的事：mock wx / Page → 灌入 50 条测试数据 → 直接驱动 pages/stats 的页面方法，
// 验证「月份可切换，切换后如实显示对应月份数据」+ 环形图 canvas 绘制与标签数据 + 交互切换。

const path = require('path');
const fs = require('fs');
const zlib = require('zlib');

const store = new Map();

// canvas mock：记录球带填充、钉线与渐变，供绘制断言
const canvasCalls = { rects: [], fills: [], strokes: [], gradients: 0, moveTo: 0, lineTo: 0, clips: 0, transforms: [] };
const putCalls = [];
const canvasCtx = {
    lineWidth: 0,
    strokeStyle: '',
    fillStyle: '',
    globalCompositeOperation: 'source-over',
    scale() {},
    setTransform(a, b, c, d, e, f) {
        canvasCalls.transforms.push([a, b, c, d, e, f]);
    },
    clearRect() {},
    beginPath() {},
    closePath() {},
    arc() {},
    save() {},
    restore() {},
    clip() {
        canvasCalls.clips += 1;
    },
    moveTo() {
        canvasCalls.moveTo += 1;
    },
    lineTo() {
        canvasCalls.lineTo += 1;
    },
    stroke() {
        canvasCalls.strokes.push(this.lineWidth);
    },
    fill() {
        canvasCalls.fills.push(this.fillStyle);
    },
    fillRect(x, y, w, h) {
        canvasCalls.rects.push({ x, y, w, h, color: this.fillStyle });
    },
    createRadialGradient() {
        canvasCalls.gradients += 1;
        return { addColorStop() {} };
    },
    createLinearGradient() {
        canvasCalls.gradients += 1;
        canvasCalls.linears = (canvasCalls.linears || 0) + 1;
        return { addColorStop() {} };
    },
    createImageData(w, h) {
        return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
    },
    putImageData(img, x, y) {
        putCalls.push({ img, x, y });
    },
};
const canvasNode = {
    width: 0,
    height: 0,
    getContext: () => canvasCtx,
};

global.wx = {
    exportCalls: [],
    unlinkCalls: [],
    env: { USER_DATA_PATH: 'wxfile://usr' },
    getFileSystemManager() {
        const self = this;
        return {
            writeFile(options) {
                self.exportCalls.push(options);
                if (options && options.success) {
                    options.success();
                }
            },
            unlink(options) {
                self.unlinkCalls.push(options.filePath);
            },
            unlinkSync(filePath) {
                self.unlinkCalls.push(filePath);
            },
        };
    },
    getStorageSync(key) {
        return store.has(key) ? store.get(key) : '';
    },
    setStorageSync(key, value) {
        store.set(key, value);
    },
    removeStorageSync(key) {
        store.delete(key);
    },
    showToast() {},
    hideToast() {},
    showLoading() {},
    hideLoading() {},
    showModal(options) {
        if (options && options.success) {
            options.success({ confirm: true });
        }
    },
    getAccountInfoSync() {
        return { miniProgram: { envVersion: 'develop' } };
    },
    _platform: 'devtools',
    getSystemInfoSync() {
        return { platform: this._platform, windowWidth: 375, windowHeight: 812, pixelRatio: 2 };
    },
    createSelectorQuery() {
        let sel = '';
        const query = {
            in() {
                return query;
            },
            select(s) {
                sel = s;
                return query;
            },
            fields() {
                return query;
            },
            exec(callback) {
                if (sel === '#sky-probe') {
                    // 引擎探测探针：默认回显 inline-block（WebView 语义），
                    // 测试用 wx._probeDisplay 模拟 Skyline 的回退值/缺失
                    callback([{ display: wx._probeDisplay || 'inline-block' }]);
                    return;
                }
                callback([{ node: canvasNode, width: 375, height: 280 }]);
            },
        };
        return query;
    },
};
global.getApp = () => ({ currentTheme: () => 'light' });

let pageConfig = null;
global.Page = config => {
    pageConfig = config;
};

const root = path.resolve(__dirname, '..');
const format = require(path.join(root, 'utils/format'));
const demoData = require(path.join(root, 'utils/demo-data'));
const recordStore = require(path.join(root, 'utils/record-store'));

require(path.join(root, 'pages/stats/stats.js'));

const lines = [];
let passed = 0;
let failed = 0;

function section(title) {
    lines.push('\n【' + title + '】');
}

function tally(pass, name, detail) {
    if (pass) {
        passed += 1;
        lines.push('  ✓ ' + name);
    } else {
        failed += 1;
        lines.push('  ✗ ' + name + (detail ? ' → ' + detail : ''));
    }
}

function check(name, actual, expected) {
    tally(JSON.stringify(actual) === JSON.stringify(expected), name,
        '实际 ' + JSON.stringify(actual) + '，期望 ' + JSON.stringify(expected));
}

function wait(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function tick(ms) {
    return new Promise(resolve => setTimeout(resolve, ms || 30));
}

/* 读 PNG IHDR 宽（8 签名 + 4 长度 + 4 类型 + 4 宽），用于区分 fast
 * 半分辨率补帧与静止收口帧的全分辨率。encodePng 返回 ArrayBuffer。 */
function pngWidth(data) {
    if (!data) {
        return 0;
    }
    const b = data instanceof ArrayBuffer ? new Uint8Array(data) : data;
    if (b.length < 24) {
        return 0;
    }
    return ((b[16] << 24) | (b[17] << 16) | (b[18] << 8) | b[19]) >>> 0;
}

/* 把 encodePng 的 stored 块解回 RGBA，用来验证「导出的到底是不是一颗
 * 有斑块的球」——只看 PNG 宽高证明不了球没退化成纯色 / 近乎透明。 */
function decodePngPixels(data) {
    const b = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data);
    let o = 8;
    let w = 0;
    let h = 0;
    const parts = [];
    while (o + 8 <= b.length) {
        const len = ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
        const type = String.fromCharCode(b[o + 4], b[o + 5], b[o + 6], b[o + 7]);
        if (type === 'IHDR') {
            w = ((b[o + 8] << 24) | (b[o + 9] << 16) | (b[o + 10] << 8) | b[o + 11]) >>> 0;
            h = ((b[o + 12] << 24) | (b[o + 13] << 16) | (b[o + 14] << 8) | b[o + 15]) >>> 0;
        } else if (type === 'IDAT') {
            parts.push(Buffer.from(b.slice(o + 8, o + 8 + len)));
        }
        o += 12 + len;
        if (type === 'IEND') {
            break;
        }
    }
    const raw = zlib.inflateSync(Buffer.concat(parts));
    const px = new Uint8ClampedArray(w * h * 4);
    let q = 0;
    for (let y = 0; y < h; y += 1) {
        q += 1;    // encodePng 每行 filter 固定 0
        for (let x = 0; x < w * 4; x += 1) {
            px[y * w * 4 + x] = raw[q];
            q += 1;
        }
    }
    return { w, h, px };
}

function pngStats(data) {
    const { w, h, px } = decodePngPixels(data);
    let opaque = 0;
    const bins = {};
    for (let i = 0; i < px.length; i += 4) {
        if (px[i + 3] > 80) {
            opaque += 1;
            const key = ((px[i] >> 5) << 6) | ((px[i + 1] >> 5) << 3) | (px[i + 2] >> 5);
            bins[key] = (bins[key] || 0) + 1;
        }
    }
    let mainColors = 0;
    for (const k in bins) {
        if (bins[k] >= Math.max(1, opaque * 0.02)) {
            mainColors += 1;
        }
    }
    return { w, h, px, coverage: opaque / (w * h), mainColors };
}

function sumText(month, type) {
    const total = demoData.buildFifty(format.currentDate()).records
        .filter(item => item.date.slice(0, 7) === month && item.type === type)
        .reduce((sum, item) => sum + item.amount, 0);
    return format.formatAmount(total);
}

async function main() {
    section('准备');
    const seeded = await demoData.seed('fifty');
    tally(!seeded.error && seeded.data.seeded === 50, '灌入 50 条数据', seeded.error && seeded.error.message);
    tally(typeof pageConfig === 'object' && pageConfig !== null, 'stats.js 注册了 Page 配置');

    const page = Object.create(pageConfig);
    page.__testHarness = true;    // 看门狗定时器在测试里禁用（逻辑用手工调用验证）
    // 测试 mock 的 <image> 不会自动派发 bindload，默认关掉「换屏在飞」
    // 窗口，避免挡住后续断言；20:11 抖动回归段会显式打开它验证真机语义。
    page.__pendingWindow = false;
    page.data = JSON.parse(JSON.stringify(pageConfig.data));
    page.setData = function setData(patch, callback) {
        Object.keys(patch).forEach(key => {
            this.data[key] = patch[key];
        });
        if (callback) {
            callback();
        }
    };
    page.onLoad();
    // onLoad 在 devtools 下会把 ballDirect 设成 true（canvas 同层直显）。
    // 下面大半套断言驱动的是「回读 → PNG → image」导出链路，这里显式
    // 切到真机 Skyline 的导出模式；直显模式在后面的专节单独验证。
    page.data.ballDirect = false;
    await tick();

    const month = format.currentMonth();
    const prev = format.shiftMonth(month, -1);

    section('月份切换：切换后如实显示对应月份');
    check('初始月份是当前月', page.data.month, month);
    check('当前月「下一个月」按钮禁用', page.data.nextDisabled, true);
    check('初始显示当月支出', page.data.summary.expenseText, sumText(month, 'expense'));

    page.handlePrevMonth();
    await tick();
    check('‹ 切到上月', page.data.month, prev);
    check('月份标签同步', page.data.monthLabel, format.monthLabel(prev));
    check('上月支出如实更新', page.data.summary.expenseText, sumText(prev, 'expense'));
    check('上月收入如实更新', page.data.summary.incomeText, sumText(prev, 'income'));
    check('分类明细切到上月', page.data.rankRows.length > 0 && page.data.rankTotalText !== '', true);
    check('趋势末月 = 所选月份', page.data.trend[page.data.trend.length - 1].month, prev);

    page.handleNextMonth();
    await tick();
    check('› 切回当月', page.data.month, month);
    check('切回后支出如实更新', page.data.summary.expenseText, sumText(month, 'expense'));
    check('切回后「下一个月」按钮禁用', page.data.nextDisabled, true);
    check('当月总笔数如实更新', page.data.report.recordCount, 26);
    check('球面斑块数据非空', !!page.sphere && page.sphere.count > 0, true);

    section('快速跨月：选择器 / 长按跳年 / 本月胶囊');
    check('maxMonth = 当前月（选择器可选上限）', page.data.maxMonth, month);
    const earliest = format.shiftMonth(month, -5);
    page.handlePickMonth({ detail: { value: earliest } });
    await tick();
    check('年月选择器直达最早月', page.data.month, earliest);
    check('最早月支出如实更新', page.data.summary.expenseText, sumText(earliest, 'expense'));
    check('非本月时「下一个月」可用（本月胶囊出现）', page.data.nextDisabled, false);
    page.handlePickMonth({ detail: { value: '9999-13' } });
    await tick();
    check('选择器非法值被忽略', page.data.month, earliest);
    page.handleJumpPrevYear();
    await tick();
    check('长按 ‹ 一次跳回一年', page.data.month, format.shiftMonth(earliest, -12));
    page.handleJumpNextYear();
    await tick();
    check('长按 › 一次跳回一年', page.data.month, earliest);
    page.handleBackToday();
    await tick();
    check('「本月」胶囊一键回到当前月', page.data.month, month);
    check('回到当月后胶囊隐藏', page.data.nextDisabled, true);

    section('3D 球：不规则斑块、面积、标签');
    const labels = page.data.donutLabels;
    tally(labels.length === 5, '支出构成 5 个标签（前 4 + 其他）', '实际 ' + labels.length);
    tally(labels.every(item => item.name && item.percent && item.color), '每个标签带名称 / 占比 / 颜色');
    tally(labels.every(item => item.left >= 0 && item.left <= 594 && item.top >= 0 && item.top <= 584),
        '标签坐标都在画布内', JSON.stringify(labels.map(item => [item.left, item.top])));
    tally(labels.filter(item => item.right).length >= 1 && labels.filter(item => !item.right).length >= 1,
        '标签左右两侧都有（质心径向分布）', JSON.stringify(labels.map(item => item.right ? 'R' : 'L')));
    tally(labels.every(item => item.opacity >= 0 && item.opacity <= 1),
        '标签带透明度字段（背面淡出用）', JSON.stringify(labels.map(item => item.opacity)));
    const columnGapsOk = [true, false].every(side => {
        const tops = labels.filter(item => item.right === side).map(item => item.top).sort((a, b) => a - b);
        for (let i = 1; i < tops.length; i += 1) {
            if (tops[i] - tops[i - 1] < 43) {
                return false;
            }
        }
        return true;
    });
    tally(columnGapsOk, '同侧标签互不重叠（间距 ≥ 44rpx）', JSON.stringify(labels.map(item => item.top)));
    const sph = page.sphere;
    tally(sph.count === 40 * 80, '等面积网格 40×80 = 3200 格（更细的格子让边界台阶减半）', '实际 ' + sph.count);
    tally(sph.byCat.length === 5, '球面 5 片斑块（一类一片）', '实际 ' + sph.byCat.length);
    const countsOk = sph.byCat.every((cells, ci) => {
        const segPercent = page.data.structure[ci].percent;
        return Math.abs(cells.length - (segPercent / 100) * sph.count) <= 1.5;
    });
    tally(countsOk, '斑块面积正比占比（格数误差 ≤ 1.5）',
        JSON.stringify(sph.byCat.map((cells, ci) => Math.round(cells.length / sph.count * 1000) / 10 + '%')));
    tally(sph.byCat.reduce((sum, cells) => sum + cells.length, 0) === sph.count, '斑块铺满全球面（无未分配格）');
    // 同色聚片：每类格子在网格上 4-连通（轮转扩散保证），边界仍不规则
    const connected = sph.byCat.map((cells, ci) => {
        const cellSet = new Set(cells.map(base => Math.floor(base / sph.colsPlus1) * sph.cols + (base % sph.colsPlus1)));
        const start = Math.floor(cells[0] / sph.colsPlus1) * sph.cols + (cells[0] % sph.colsPlus1);
        const seen = new Set([start]);
        const queue = [start];
        while (queue.length) {
            const cell = queue.pop();
            const row = Math.floor(cell / sph.cols);
            const col = cell % sph.cols;
            [[row - 1, col], [row + 1, col], [row, col - 1], [row, col + 1]].forEach(([nr, nc]) => {
                if (nr < 0 || nr >= sph.rows || nc < 0 || nc >= sph.cols) {
                    return;
                }
                const key = nr * sph.cols + nc;
                if (cellSet.has(key) && !seen.has(key)) {
                    seen.add(key);
                    queue.push(key);
                }
            });
        }
        return seen.size === cells.length;
    });
    tally(connected.every(ok => ok), '同色聚片：每类斑块 4-连通（一片连续，不再多岛）',
        JSON.stringify(connected));
    // 边界不规则：斑块周长明显大于同面积正方形的周长下界
    const perim = cells => {
        const cellSet = new Set(cells.map(base => Math.floor(base / sph.colsPlus1) * sph.cols + (base % sph.colsPlus1)));
        let p = 0;
        cellSet.forEach(cell => {
            const row = Math.floor(cell / sph.cols);
            const col = cell % sph.cols;
            [[row - 1, col], [row + 1, col], [row, col - 1], [row, col + 1]].forEach(([nr, nc]) => {
                if (!cellSet.has(nr * sph.cols + nc)) {
                    p += 1;
                }
            });
        });
        return p;
    };
    // 参照系：同面积的正方形离散周长 = 4√n，圆 ≈ 4.51√n（圆在方格上比正方形更「毛」）。
    // Voronoi 分片比早先的噪声分块更紧凑，故用 1.35 倍下界：既排除完美圆/方，也留出实测余量。
    const n0 = sph.byCat[0].length;
    const p0 = perim(sph.byCat[0]);
    const ratio0 = p0 / Math.sqrt(n0);
    // Lloyd 收圆后斑块自然贴近圆形（4.51），此时「不规则」体现在边界不是
    // 完美的矩形（恰 4.00）也不是碎成细条（周长暴涨）：落在 (4.0, 8) 区间
    tally(ratio0 > 4.05 && ratio0 < 12, '斑块紧凑成片（周长高于矩形下界、又远低于碎条）',
        '周长 ' + p0 + ' / √' + n0 + ' = ' + Math.round(ratio0 * 100) / 100 + '（矩形恰 4.00；40×80 细网格下阶梯边周长比粗网格大）');
    // 确定性：同样输入必须长出同样的斑块（噪声 hash 不能随机）
    const snapshot = JSON.stringify(sph.byCat.map(cells => cells.slice(0, 8)));
    const again = page.buildSphere(page.data.structure);
    tally(JSON.stringify(again.byCat.map(cells => cells.slice(0, 8))) === snapshot, '斑块形状确定性（同输入同形状）');
    // 质心：每类带单位向量，标签跟随旋转用
    tally(sph.centers && sph.centers.length === 5
        && sph.centers.every(c => Math.abs(Math.sqrt(c.x * c.x + c.y * c.y + c.z * c.z) - 1) < 1e-6),
        '每类记录球面质心单位向量（标签跟随旋转）');

    section('3D 球：标签跟随颜色旋转（不再固定两侧站位）');
    const CX = 375;
    const CY = 262;
    const R = 160;
    const project = (vx, vy, vz, yaw, pitch) => {
        const x1 = vx * Math.cos(yaw) + vz * Math.sin(yaw);
        const z1 = vz * Math.cos(yaw) - vx * Math.sin(yaw);
        const y2 = vy * Math.cos(pitch) - z1 * Math.sin(pitch);
        const z2 = vy * Math.sin(pitch) + z1 * Math.cos(pitch);
        return { x: CX + x1 * R, y: CY - y2 * R, z: z2 };
    };
    // 屏幕点 → 球面格 → 该格归属：色点必须落在自己颜色的格子里
    const cellAt = (px, py, ball) => {
        const owner = sph.cellOwner;
        const m = ball.m;
        const x1 = (px - CX) / R;
        const y2 = -(py - CY) / R;
        const z2 = Math.sqrt(Math.max(0, 1 - x1 * x1 - y2 * y2));
        const vx = m[0] * x1 + m[3] * y2 + m[6] * z2;
        const vy = m[1] * x1 + m[4] * y2 + m[7] * z2;
        const vz = m[2] * x1 + m[5] * y2 + m[8] * z2;
        const row = Math.max(0, Math.min(sph.rows - 1, Math.floor((vy + 1) / 2 * sph.rows)));
        let phi = Math.atan2(vx, vz);
        if (phi < 0) {
            phi += Math.PI * 2;
        }
        const col = Math.max(0, Math.min(sph.cols - 1, Math.floor(phi / (Math.PI * 2) * sph.cols)));
        return owner[row * sph.cols + col];
    };
    // 测试里用最小四元数工具改姿态（与页面同一套约定）
    const qAxis = (ax, ay, az, angle) => {
        const h = angle / 2;
        const sn = Math.sin(h);
        return { w: Math.cos(h), x: ax * sn, y: ay * sn, z: az * sn };
    };
    const qMul = (a, b) => ({
        w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
        x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
        y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
        z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    });
    const geom0 = page.computeLabelGeom();
    const offBlob = geom0.filter((g, ci) => g.opacity >= 0.05 && cellAt(g.dotX, g.dotY, page.ball) !== ci);
    tally(offBlob.length === 0, '色点钉在自己颜色的斑块上（反投影回原格同类）',
        JSON.stringify(geom0.map((g, ci) => g.opacity >= 0.05 ? cellAt(g.dotX, g.dotY, page.ball) : 'x')));
    // 转 1.4rad：每个色点都要动，且至少一个从正面转到背面淡出
    const quatKeep = page.ball.quat;
    page.ball.quat = qMul(qAxis(0, 1, 0, 1.4), quatKeep);
    page.syncBallMatrix();
    const geom1 = page.computeLabelGeom();
    page.ball.quat = quatKeep;
    page.syncBallMatrix();
    const deltas = geom0.map((g, i) => Math.round(Math.abs(g.dotX - geom1[i].dotX) + Math.abs(g.dotY - geom1[i].dotY)));
    tally(deltas.every(d => d > 4), '标签随球旋转而移动（色点位移跟手）', JSON.stringify(deltas));
    // 连转 1.4 + 1.4 = 2.8rad：让原本正面的类真正翻到背面去
    page.ball.quat = qMul(qAxis(0, 1, 0, 1.4), qMul(qAxis(0, 1, 0, 1.4), quatKeep));
    page.syncBallMatrix();
    const geom2 = page.computeLabelGeom();
    page.ball.quat = quatKeep;
    page.syncBallMatrix();
    const flipped = geom2.some((g, i) => g.opacity === 0) && geom2.some((g, i) => g.opacity > 0.9);
    tally(flipped, '转到背面的标签淡出（opacity → 0），正面类别仍然清晰',
        JSON.stringify(geom0.map((g, i) => Math.round(g.opacity * 100) + '→' + Math.round(geom1[i].opacity * 100))));
    tally(geom1.every(g => Math.hypot(g.dotX - CX, g.dotY - CY) <= R + 0.6), '色点始终落在球盘内');
    tally(geom0.every(g => g.opacity >= 0.5), '初始姿态下 5 个标签全部可见（每类都露一角）',
        JSON.stringify(geom0.map(g => Math.round(g.opacity * 100))));
    tally(new Set(geom0.map(g => g.right)).size === 2, '标签分列球左右两侧（按色点方位分侧）');
    // 字体不做立体：样式里不能再有 text-shadow，模板也不能内联
    const labelWxss = fs.readFileSync(path.join(root, 'pages/stats/stats.wxss'), 'utf8');
    const labelWxml = fs.readFileSync(path.join(root, 'pages/stats/stats.wxml'), 'utf8');
    const labelRule = (labelWxss.match(/\.donut-label-text\s*\{[\s\S]*?\}/) || [''])[0];
    tally(labelRule.indexOf('text-shadow') < 0 && labelWxml.indexOf('text-shadow') < 0,
        '标签是平面字（不做立体挤出、不挂阴影）');

    section('3D 球：canvas 绘制（斑块 + 光照 + 钉线）');
    // 手动塞入 ensureCanvas 之后才会有的缓存，直接驱动 paint
    page.ballCtx = canvasCtx;
    page.ballCanvas = { requestAnimationFrame: cb => setTimeout(cb, 16), cancelAnimationFrame: () => {} };
    page.ballScale = 0.5;
    page.ballW = 375;
    page.ballH = 310;
    page.ballPx = new Float32Array(sph.vertCount);
    page.ballPy = new Float32Array(sph.vertCount);
    page.ballPz = new Float32Array(sph.vertCount);
    page.ballQuadX = new Float32Array(8);
    page.ballQuadY = new Float32Array(8);
    page.ballQuadIdx = new Int32Array(4);
    page.ballRect = { left: 0, top: 0 };
    page.paintMode = 'batch';       // 本段锁定 batch 路径策略
    const fillsBefore = canvasCalls.fills.length;
    const strokesBefore = canvasCalls.strokes.length;
    const gradBefore = canvasCalls.gradients;
    const clipsBefore = canvasCalls.clips;
    const rectsBefore = canvasCalls.rects.length;
    const moveBefore = canvasCalls.moveTo;
    const lineBefore = canvasCalls.lineTo;
    page.paint(true);
    const fillDelta = canvasCalls.fills.slice(fillsBefore);
    const strokeDelta = canvasCalls.strokes.slice(strokesBefore);
    // 初始姿态下部分类别在球背面（z2≤0 不绘制，转动才进入视野），按可见类数断言
    const visibleCats = sph.byCat.reduce((sum, cells, ci) => {
        let front = 0;
        cells.forEach(base => {
            const row = Math.floor(base / sph.colsPlus1);
            const col = base % sph.colsPlus1;
            const sinPsi = -1 + (2 * row + 1) / sph.rows;
            const cosPsi = Math.sqrt(Math.max(0, 1 - sinPsi * sinPsi));
            const phi = ((col + 0.5) / sph.cols) * Math.PI * 2;
            const x = cosPsi * Math.sin(phi);
            const y = sinPsi;
            const z = cosPsi * Math.cos(phi);
            const mm = page.ball.m;
            if (mm[6] * x + mm[7] * y + mm[8] * z > 0) {
                front += 1;
            }
        });
        return sum + (front > 0 ? 1 : 0);
    }, 0);
    // 类别色会出现两次（斑块一次 + 球上锚点色心一次），按去重集合比较
    const hexFills = new Set(fillDelta.filter(color => /^#[0-9A-Fa-f]{6}$/.test(color)));
    tally(hexFills.size >= visibleCats,
        '可见类别各自填充段色（' + visibleCats + ' 类可见，背面类转动后出现）',
        JSON.stringify(fillDelta.map(color => String(color).slice(0, 9))));
    tally(canvasCalls.gradients - gradBefore === 3, '球面叠两层光照 + 一层玻璃扫光', '实际 ' + (canvasCalls.gradients - gradBefore));
    // 玻璃质感只给最大占比类：dominant 是格数最多的那类，玻璃棱边非空
    const maxCi = sph.counts.indexOf(Math.max.apply(null, Array.from(sph.counts)));
    tally(sph.dominant === maxCi && sph.glassSeams.length > 0,
        '玻璃面板只加在最大占比块上（dominant = 最大类，棱边 ' + (sph.glassSeams.length / 2) + ' 段）',
        'dominant ' + sph.dominant + ' / max ' + maxCi);
    tally((canvasCalls.linears || 0) > 0 && canvasCalls.fills.some(f => f && typeof f === 'object'),
        '玻璃扫光是一条斜向线性渐变（渐变对象进 fill）',
        'linear ' + canvasCalls.linears);
    // 光照层用 save/clip 圆形裁剪实现（Skyline 对 source-atop 支持不完整，会清空画布），
    // 渐变通过 clip 内 fillRect 落到画布上，合成模式全程保持 source-over
    tally(canvasCalls.clips - clipsBefore >= 1, '光照层用圆形 clip 限制在球面内（不用 source-atop）');
    tally(canvasCtx.globalCompositeOperation === 'source-over', '全程未切换合成模式（Skyline 兼容）');
    const rectDelta = canvasCalls.rects.slice(rectsBefore);
    tally(rectDelta.length === 2, '两层光照各填一次球面（clip 内 fillRect，渐变对象）',
        JSON.stringify(rectDelta.map(item => String(item.color).slice(0, 9))));
    // 球块描边 0.5px（消白缝）×可见类数 + 钉线 1px ×1
    tally(strokeDelta.filter(w => Math.abs(w - 0.5) < 0.01).length === visibleCats,
        '斑块同色细描边消白缝（×可见类数 ' + visibleCats + '）',
        JSON.stringify(strokeDelta));
    tally(strokeDelta.filter(w => w === 1).length === 3, '三条 1px 细线：类间缝 + 玻璃棱边 + 球外引线',
        JSON.stringify(strokeDelta));
    tally(canvasCalls.moveTo - moveBefore >= 300 && canvasCalls.lineTo - lineBefore >= 900,
        '球面画了大量格子多边形（3200 格可见约半）',
        'move ' + (canvasCalls.moveTo - moveBefore) + ' / line ' + (canvasCalls.lineTo - lineBefore));
    // 顶点投影都落在球圆内（rpx：球心 (375,262) 半径 160；px：×0.5）
    let maxR = 0;
    for (let i = 0; i < sph.vertCount; i += 1) {
        const dx = page.ballPx[i] - 187.5;
        const dy = page.ballPy[i] - 131;
        maxR = Math.max(maxR, Math.sqrt(dx * dx + dy * dy));
    }
    tally(maxR <= 80.6, '所有顶点投影都在球圆内', '最大半径 ' + maxR.toFixed(2) + 'px');

    section('回读无效：保留 3D 球 canvas 直显，绝不降级成 CSS 占比圆');
    // 截图 2026-11-24 17:52：自动降级出来的 conic 饼图不是用户要的
    // 「原本的球」。回读空白/白垃圾只说明后备缓冲没写进内容，canvas
    // 显示端仍要继续画 3D 斑块球；probeOk=false 时显示层哨兵保持
    // canvas 可见，滚动/重建会 resetProbe 重探回读能力。
    page.paintMode = null;
    page.cssDonut = false;
    page.data.cssBall = false;
    page.data.ballGhost = false;
    canvasCtx.getImageData = () => ({ data: new Uint8ClampedArray(4) });
    const fillsAtFallback = canvasCalls.fills.length;
    page.paint(true);
    tally(canvasCalls.fills.length > fillsAtFallback + 100, '各策略依次尝试重画（fill 次数大增）',
        String(canvasCalls.fills.length - fillsAtFallback));
    tally(page.cssDonut === false && page.data.cssBall === false,
        '回读全空白 → 不切 CSS 占比圆（用户要的是 3D 球）',
        String(page.cssDonut) + '/' + String(page.data.cssBall));
    tally(page.probeOk === false, '回读无效时 probeOk=false（本轮不走导出管线）',
        String(page.probeOk));
    tally(page.data.ballGhost === false,
        'canvas 保持可见：3D 球由 canvas 直显（不是白圆、也不是饼图）');
    // 后续 paint 仍继续画 3D 球，标签照常跟数据换
    const fillsAtCssPaint = canvasCalls.fills.length;
    page.ballRebuild = true;
    page.paint(true);
    tally(canvasCalls.fills.length > fillsAtCssPaint,
        '回读无效时后续 paint 继续画 3D 球（不是一张静态饼图）',
        String(canvasCalls.fills.length - fillsAtCssPaint));
    tally(page.data.donutLabels.length === page.data.structure.length, '标签照常跟数据换',
        String(page.data.donutLabels.length));
    // 恢复：无可回读能力时直接采用首选策略（devtools 下首选 raster 光栅化）
    page.cssDonut = false;
    page.data.cssBall = false;
    delete canvasCtx.getImageData;
    page.paintMode = null;
    page.paint(true);
    tally(page.paintMode === 'raster', '无法回读像素时直接采用首选策略（devtools 首选 raster）', String(page.paintMode));

    section('devtools（回读有效）：raster + 导出管线，与引擎无关照常工作');
    // 回读有真实斑块色时后备缓冲可用，继续走已验证的「回读→PNG→image」
    // 管线（纯 JS，不依赖引擎显示合成）——球不会冻结在首帧。
    // mock 回读混入红/绿两类像素：新判据要求回读里找得到 ≥2 种主色，
    // 纯白垃圾（Skyline devtools 实测，取证 2026-11-23 21:10）必须被拒。
    canvasCtx.getImageData = (x, y, w, h) => {
        const d = new Uint8ClampedArray(w * h * 4).fill(255);
        for (let p = 0; p < d.length; p += 4) {
            // 每 4 像素一组交替红/绿（measureBall 每 4 像素抽样一次，
            // 组内一致保证抽样同时命中两种主色）
            if (Math.floor(p / 16) % 2 === 0) {
                d[p] = 190; d[p + 1] = 52; d[p + 2] = 68;
            } else {
                d[p] = 54; d[p + 1] = 150; d[p + 2] = 92;
            }
        }
        return { width: w, height: h, data: d };
    };
    page.renderer = 'skyline';      // renderer 字段在 devtools 不可信，仅保留字段
    page.skylineRuntime = false;    // 探测结论：WebView
    page.paintMode = null;
    page.data.ballGhost = false;
    page.lastPaintAt = 0;
    const exportsAtMismatch = wx.exportCalls.length;
    page.paint(true);
    tally(page.paintMode === 'raster', '回读有效（含 ≥2 主色）：走首选 raster', String(page.paintMode));
    await wait(30);
    tally(wx.exportCalls.length > exportsAtMismatch, '回读有效：导出管线照常接管（球不会冻结在首帧）',
        String(wx.exportCalls.length - exportsAtMismatch));

    section('devtools 跑 Skyline（探测判定，回读无效）：GPU 直显 chunk，不切 CSS 兜底');
    // 取证 2026-11-23 21:10：模拟器徽标「当前渲染模式 Skyline」但 renderer
    // 字段未标识（CSS 兜底圆出现 → 实际走的是 WebView 路径），且回读是
    // 不透明白色垃圾——旧判据（只看 alpha 覆盖率）被骗过，导出白 PNG。
    // 现在：引擎由 CSS 能力探测判定；回读无效 → GPU 直显 chunk。
    canvasCtx.getImageData = () => ({ data: new Uint8ClampedArray(4) });
    page.skylineRuntime = true;
    page.paintMode = null;
    page.cssDonut = false;
    page.data.cssBall = false;
    page.data.ballGhost = false;
    page.lastPaintAt = 0;
    const exportsAtSkyDev = wx.exportCalls.length;
    page.paint(true);
    tally(page.paintMode === 'chunk', '回读无效 → 转 chunk GPU 直显，不走探测降级链', String(page.paintMode));
    tally(page.cssDonut === false && page.data.cssBall === false, '不切 CSS 兜底圆（Skyline 下 canvas 可用）');
    tally(wx.exportCalls.length === exportsAtSkyDev, '回读无效不导出 PNG 覆盖层',
        String(wx.exportCalls.length - exportsAtSkyDev));
    tally(page.data.ballGhost === false, 'canvas 保持可见（GPU 直显）', String(page.data.ballGhost));

    section('引擎探测翻转：CSS 兜底已切入时，探测出 Skyline 要退兜底转直显');
    // 模拟真实时序：首帧探测（按 WebView）先行 → 回读无效切了兜底圆 →
    // 探测结论回来说引擎是 Skyline → 退掉兜底、重画 chunk 直显
    page.cssDonut = true;
    page.data.cssBall = true;
    page.data.ballDebug = 'css-donut 兜底';
    page.resolveSkylineRuntime(true);
    tally(page.cssDonut === false && page.data.cssBall === false, '探测出 Skyline：CSS 兜底圆已退掉');
    tally(page.paintMode === 'chunk', '探测出 Skyline：重画 chunk 直显', String(page.paintMode));
    tally(page.probeOk === false, '导出闸门关闭（Skyline 回读无效）');
    canvasCtx.getImageData = (x, y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4).fill(255) });
    page.probeOk = true;
    page.renderer = undefined;
    page.data.ballGhost = false;
    page.lastExportKey = null;    // 不让误判段的导出去重挡住后面双缓冲段的导出

    section('Skyline 真机渲染：球也走视图层 <image>（canvas 永不直显）');
    // 真机 Skyline 的 canvas 是原生层，不跟 <scroll-view> 滚动 —— 球留屏
    // 的总根源。现在所有运行时统一：离屏画板只画 + 回读，PNG 交给 <image>。
    wx._platform = 'android';
    page.renderer = 'skyline';
    // sysInfo() 是模块级缓存，只改 wx._platform 并不会让 isDevTools() 变
    // false ——旧断言其实一直在测 devtools 分支。显式覆盖实例方法，才能
    // 真正走进「真机 Skyline 导出」这条链路。
    page.isDevTools = () => false;
    page.paintMode = null;
    page.data.ballGhost = true;
    page.lastExportKey = null;
    const exportsBeforeSky = wx.exportCalls.length;
    page.lastPaintAt = 0;
    page.paint(true);
    tally(page.paintMode === 'raster', 'Skyline 真机改用 raster 逐像素斑块（不再锁 chunk → 不再露占位纯色球）', String(page.paintMode));
    delete page.isDevTools;    // 恢复原型方法，后续段落仍按 devtools 语义
    tally(wx.exportCalls.length > exportsBeforeSky, 'Skyline 真机同样导出 PNG 覆盖层（球才跟着页面滚）',
        String(wx.exportCalls.length - exportsBeforeSky));
    tally(page.data.ballGhost === true, 'ballGhost 恒 true：canvas 原生层永远不上屏', String(page.data.ballGhost));
    page.renderer = undefined;
    wx._platform = 'devtools';
    page.paintMode = 'raster';

    section('19:45 真机录屏回归：回读只有底色也必须导出完整 3D 斑块球（不再露占位纯色球）');
    /* 取证：真机 Skyline 的 chunk 长路径填充没写进 getImageData 回读缓冲，
     * 旧代码把「只有光照暗角」的稀疏像素当成有效回读编码出去 → PNG 近乎
     * 透明 → <image> 看不见 → 露出 CSS 占位纯色球；6 秒录屏里球区像素
     * 全程零变化，用户拨球时球根本不转。这里把那条坏回读复现出来。 */
    page.isDevTools = () => false;    // sysInfo 有模块级缓存，必须覆盖实例方法
    page.renderer = 'skyline';
    page.data.ballDirect = false;
    page.data.ballImgA = '';
    page.data.ballImgB = '';
    page.data.ballImgTop = '';
    page.__testHarness = false;       // 打开真机才跑的回读质量体检
    page.paintMode = 'raster';
    page.ballRebuild = false;
    page.lastExportKey = null;
    page.lastPaintAt = 0;
    const savedRead = canvasCtx.getImageData;
    canvasCtx.getImageData = (x, y, w, h) => {
        const d = new Uint8ClampedArray(w * h * 4);
        // 只有零星半透明暗角：覆盖率 ≈14%、单色，正是旧判据被骗过的形态
        for (let p = 0; p < d.length; p += 4 * 7) {
            d[p] = 40; d[p + 1] = 30; d[p + 2] = 40; d[p + 3] = 90;
        }
        return { width: w, height: h, data: d };
    };
    const exportsBeforeCpu = wx.exportCalls.length;
    page.paint(true);
    await wait(30);
    const cpuExport = wx.exportCalls[wx.exportCalls.length - 1];
    tally(wx.exportCalls.length > exportsBeforeCpu,
        '回读只有底色也照常导出（旧实现会 bail → 露出静态占位球）');
    const cpuStat = pngStats(cpuExport.data);
    tally(cpuStat.coverage > 0.5,
        '导出图是一整颗不透明的球（覆盖率 ' + Math.round(cpuStat.coverage * 100) + '%，不是近乎透明的空图）',
        String(cpuStat.coverage));
    tally(cpuStat.mainColors >= 2,
        '导出图含 ≥2 种斑块主色（不是纯色球）', String(cpuStat.mainColors));
    tally(page._fallbackReason === 'CPU 斑块球',
        '记录 CPU 像素兜底（诊断可追）', String(page._fallbackReason));
    // ② 换一个旋转矩阵，球面斑块必须真的变（球会转，不再是静止占位球）
    const mBeforeCpu = Array.from(page.ball.m);
    page.ball.m = [0, 0, -1, 0, 1, 0, 1, 0, 0];
    page.lastPaintAt = 0;
    page.paint(true);
    await wait(30);
    const spinStat = pngStats(wx.exportCalls[wx.exportCalls.length - 1].data);
    let pxDiff = 0;
    for (let i = 0; i < spinStat.px.length; i += 4) {
        if (Math.abs(spinStat.px[i] - cpuStat.px[i]) > 12) {
            pxDiff += 1;
        }
    }
    tally(pxDiff > spinStat.w * spinStat.h * 0.1,
        '换姿态后球面斑块真的变了（球会转，不是静止占位球）', String(pxDiff));
    page.ball.m = mBeforeCpu;
    // ③ 连 getImageData 都没有，也要出一颗完整斑块球
    delete canvasCtx.getImageData;
    page.lastExportKey = null;
    page.lastPaintAt = 0;
    const exportsBeforeNoRead = wx.exportCalls.length;
    page.paint(true);
    await wait(30);
    tally(wx.exportCalls.length > exportsBeforeNoRead,
        'getImageData 完全不可用也导出 CPU 斑块球（不依赖任何 GPU 回读）');
    const noReadStat = pngStats(wx.exportCalls[wx.exportCalls.length - 1].data);
    tally(noReadStat.coverage > 0.5 && noReadStat.mainColors >= 2,
        '无回读帧同样是完整斑块球');
    // 复位：后续段落按 devtools 语义继续
    canvasCtx.getImageData = (x, y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) });
    page.__testHarness = true;
    delete page.isDevTools;
    page.renderer = undefined;
    page.paintMode = 'raster';
    page.lastExportKey = null;

    section('小路径模式：devtools 显示端兼容（每 4 格一次 fill）');
    const fillsAtSmall = canvasCalls.fills.length;
    page.paintMode = 'small';
    page.paint(true);
    const smallFills = canvasCalls.fills.length - fillsAtSmall;
    const fillsAtSingle = canvasCalls.fills.length;
    page.paintMode = 'single';
    page.paint(true);
    const singleFills = canvasCalls.fills.length - fillsAtSingle;
    tally(smallFills > 150 && smallFills < singleFills, 'small 模式 fill 次数介于批量与逐格之间',
        'small ' + smallFills + ' / single ' + singleFills);

    section('devtools 图片覆盖：双缓冲导出（canvas 清空后屏上永远有一帧球托底）');
    // 前面的降级测试删掉了回读能力，这里恢复（exportBallImage 依赖 getImageData）
    page.probeOk = true;    // 恢复「首帧回读有效」语义（导出管线闸门）
    canvasCtx.getImageData = (x, y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) });
    // 前面误判回归段已经导出过帧：重置双缓冲状态，还原「首帧导出」语义
    page.lastExportKey = null;
    page.data.ballImgA = '';
    page.data.ballImgB = '';
    page.data.ballImgTop = '';
    // 2026-11-25 修复：ballDirect 在 onLoad 一次定死，devtools / WebView
    // 走 canvas 同层直显（原本的球），真机 Skyline 走 image 导出。
    const ghostAtBoot = page.data.ballGhost;
    tally(/setData\(\{\s*ballGhost:\s*true,\s*ballDirect:\s*direct\s*\}\)/.test(
        fs.readFileSync(path.join(root, 'pages/stats/stats.js'), 'utf8')),
        'onLoad 一次设定显示层（ballGhost 恒 true + ballDirect 按运行时定死）');
    const exportBefore = wx.exportCalls.length;
    page.paintMode = 'batch';
    page.lastPaintAt = 0;
    page.paint(true);
    await wait(30);    // 导出随 paint 同步发起，等写盘 success 回调跑完
    tally(wx.exportCalls.length > exportBefore, 'paint 同步导出 PNG 写盘',
        String(wx.exportCalls.length - exportBefore));
    tally(page.data.ballGhost === ghostAtBoot, '导出前后 ballGhost 不变（显示层状态机静止）',
        String(page.data.ballGhost));
    const lastExport = wx.exportCalls[wx.exportCalls.length - 1];
    tally(lastExport && /^wxfile:\/\/usr\/donut-ball-[a-z0-9]+-\d+\.png$/.test(String(lastExport.filePath)),
        '写盘路径为唯一文件名（会话 tag + 帧序号：src 永不复用 → 不命中旧解码缓存）',
        lastExport && lastExport.filePath);
    tally(page.data.ballImgTop === 'A'
        && String(page.data.ballImgA) === String(lastExport.filePath),
        '21:06 首帧：顶层恒 A，A 显示当前帧（顶层永不切换）', page.data.ballImgTop);
    tally(/^wxfile:\/\/usr\/donut-ball-[a-z0-9]+-\d+\.png$/.test(String(page.data.ballImgB)),
        'B 槽始终有一帧有效图托底（A 换 src 的解码空窗不露占位纯色球）',
        'A=' + page.data.ballImgA + ' B=' + page.data.ballImgB);
    // PNG 头与 IHDR 尺寸校验：球区应为 2R+1 设备像素见方
    const pngBytes = new Uint8Array(lastExport.data);
    const sigOk = pngBytes[0] === 137 && pngBytes[1] === 80 && pngBytes[2] === 78 && pngBytes[3] === 71;
    tally(sigOk, '写盘数据是合法 PNG（签名头）', sigOk ? '8 字节签名正确' : '签名错误');
    const ihdrW = (pngBytes[16] << 24) | (pngBytes[17] << 16) | (pngBytes[18] << 8) | pngBytes[19];
    const ihdrH = (pngBytes[20] << 24) | (pngBytes[21] << 16) | (pngBytes[22] << 8) | pngBytes[23];
    const expectedSpan = Math.ceil(160 * page.ballScale * 2 * page.ballDpr) + 1;    // SPHERE_R=160
    tally(ihdrW === expectedSpan && ihdrH === expectedSpan,
        'PNG 尺寸 = 球区设备像素 (' + expectedSpan + '×' + expectedSpan + ')',
        ihdrW + '×' + ihdrH);
    // image 覆盖层必须对齐球区 bbox，而不是铺满整个画布
    const wxss = fs.readFileSync(path.join(root, 'pages/stats/stats.wxss'), 'utf8');
    const imgBlock = wxss.slice(wxss.indexOf('.donut-ball-img'), wxss.indexOf('}', wxss.indexOf('.donut-ball-img')));
    tally(imgBlock.includes('left: 215rpx') && imgBlock.includes('top: 102rpx')
        && imgBlock.includes('width: 321rpx') && imgBlock.includes('height: 321rpx'),
        'image 覆盖层对齐球区 bbox（215,102,321×321rpx）', imgBlock.replace(/\s+/g, ' ').trim().slice(0, 80));
    // 2026-11-25 16:00：触点落在球上时页面不可滑动、只能拨球。热区用
    // catchtouch* 吞掉冒泡，scroll-view 的 scroll-y 由 ballScrollLock 锁死。
    const statsWxmlBoot = fs.readFileSync(path.join(root, 'pages/stats/stats.wxml'), 'utf8');
    tally(/class="ball-touch"/.test(statsWxmlBoot)
        && /catchtouchmove="handleBallMove"/.test(statsWxmlBoot)
        && !/bindtouchmove/.test(statsWxmlBoot)
        && /scroll-y="\{\{!ballScrollLock\}\}"/.test(statsWxmlBoot),
        '球上触点吞手势 + scroll-y 动态锁（页面不可滑动，只能滑动球）');
    // 21:06 第二帧：顶层恒 A，A=当前帧、B=上一帧，一次 setData 推进两槽
    const firstFramePath = String(page.data.ballImgA);
    page.ball.quat = qMul(qAxis(0, 1, 0, 0.3), page.ball.quat);
    page.syncBallMatrix();
    page.lastPaintAt = 0;
    page.paint(true);
    await wait(30);
    const secondExport = wx.exportCalls[wx.exportCalls.length - 1];
    tally(page.data.ballImgTop === 'A',
        '第二帧顶层仍是 A（永不切换 → 物理上无 A/B 乒乓）', page.data.ballImgTop);
    tally(String(page.data.ballImgA) === String(secondExport.filePath),
        'A 槽前进到当前帧（球跟着转）', String(page.data.ballImgA));
    tally(String(page.data.ballImgB) === firstFramePath,
        'B 槽只落后一帧（仅在 A 解码空窗托底，两槽内容永远相邻）',
        'B=' + page.data.ballImgB + ' first=' + firstFramePath);
    page.handleBallImgLoad({ currentTarget: { dataset: { slot: 'A' } } });
    page.handleBallImgLoad({ currentTarget: { dataset: { slot: 'B' } } });
    tally(page.data.ballImgTop === 'A',
        '顶层槽与底层槽的 bindload 都不改顶层（bindload 不再是换屏时机）',
        page.data.ballImgTop);
    // 姿态没变时重复 paint 不再写盘（动效重播不产生文件堆积）；此时仍清空画布
    const exportsBeforeIdle = wx.exportCalls.length;
    page.lastPaintAt = 0;
    page.paint(true);
    tally(wx.exportCalls.length === exportsBeforeIdle, '姿态与主题未变的重复 paint 跳过导出',
        String(wx.exportCalls.length - exportsBeforeIdle));
    // 第三帧：再转动——唯一文件名，绝不复用 / 覆写，同步清理 8 帧前的旧图
    page.ball.quat = qMul(qAxis(0, 1, 0, 0.3), page.ball.quat);
    page.syncBallMatrix();
    page.lastPaintAt = 0;
    page.paint(true);
    await wait(30);
    const thirdExport = wx.exportCalls[wx.exportCalls.length - 1];
    tally(/^wxfile:\/\/usr\/donut-ball-[a-z0-9]+-\d+\.png$/.test(String(thirdExport.filePath)),
        '第三帧仍是全新路径（唯一文件名，不复用 / 不覆写 A/B 正占用的图）', thirdExport.filePath);
    const uniquePaths = Array.from(new Set(wx.exportCalls.map(c => String(c.filePath))));
    tally(uniquePaths.length === wx.exportCalls.length,
        '21:59：全程每帧路径唯一、无一次覆写（Skyline <image> 不会命中旧解码缓存回放历史姿态）',
        'exports=' + wx.exportCalls.length + ' unique=' + uniquePaths.length);
    tally(page._ballFiles && page._ballFiles.length <= 8 && wx.unlinkCalls.length >= 1,
        '21:59：同步清理 8 帧前的旧图，磁盘恒 ≤8 张（不依赖异步 unlink 排队、不爆配额）',
        'live=' + (page._ballFiles ? page._ballFiles.length : -1) + ' unlinks=' + wx.unlinkCalls.length);
    page.paintMode = null;

    section('斑块光栅化：raster 用 putImageData 绕开路径系统');
    page.paintMode = 'raster';
    const putsBefore = putCalls.length;
    page.paint(true);
    tally(putCalls.length - putsBefore === 1, 'raster 模式一次 putImageData 落到画布', String(putCalls.length - putsBefore));
    const img0 = putCalls[0].img;
    tally(img0.width === 321 && img0.height === 321 && putCalls[0].x === 215 && putCalls[0].y === 102,
        '光栅覆盖球面外接方（dpr=2、R=80：321×321 @215,102）',
        img0.width + 'x' + img0.height + ' @' + putCalls[0].x + ',' + putCalls[0].y);
    const paletteRgb = page.sphere.colors.map(hex => {
        const v = parseInt(hex.slice(1), 16);
        return [v >> 16 & 255, v >> 8 & 255, v & 255];
    });
    const cx0 = Math.round(375 - 215);
    const cy0 = Math.round(262 - 102);
    const po = (cy0 * img0.width + cx0) * 4;
    tally(img0.data[po + 3] === 255 && paletteRgb.some(c => c[0] === img0.data[po] && c[1] === img0.data[po + 1] && c[2] === img0.data[po + 2]),
        '球心像素是某类斑块色（不透明）', JSON.stringify(Array.prototype.slice.call(img0.data, po, po + 4)));
    let solidPx = 0;
    for (let i = 3; i < img0.data.length; i += 4) {
        if (img0.data[i] === 255) solidPx += 1;
    }
    tally(solidPx > 75000, '圆内像素不透明（π×160²≈80400）', String(solidPx));
    const snap0 = Array.prototype.slice.call(img0.data, 0, 4000).join(',');
    page.paint(true);
    tally(Array.prototype.slice.call(putCalls[putCalls.length - 1].img.data, 0, 4000).join(',') === snap0,
        '光栅化确定性（同姿态同缓冲）');
    // 圆外像素应透明
    const edge = (0 * img0.width + 0) * 4;
    tally(img0.data[edge + 3] === 0, '外接方圆外像素透明');

    section('球体旋转：任意方向拖动（无中轴，view 触摸事件用 clientX/clientY）');
    page.lastPaintAt = 0;   // 拖动帧节流窗口外
    // 世界 +z（正对观众那点）投影到屏幕的位置：拖哪边它就往哪边走，就是「跟手」
    const frontX = () => 375 + page.ball.m[2] * 160;
    const frontY = () => 262 - page.ball.m[5] * 160;
    const fx0 = frontX();
    const fy0 = frontY();
    page.handleBallStart({ touches: [{ clientX: 187, clientY: 150 }] });
    tally(page.ball.dragging === true, '按住球开始拖动');
    tally(Number.isFinite(page.ball.lastX), 'lastX 取自 clientX（view 事件无 x/y，NaN 会让球永久卡死）',
        String(page.ball.lastX));
    page.handleBallMove({ touches: [{ clientX: 237, clientY: 172 }] });
    tally(frontX() > fx0, '向右拖 → 球面跟着往右走（跟手）', fx0.toFixed(1) + ' → ' + frontX().toFixed(1));
    tally(frontY() > fy0, '向下拖 → 球面跟着往下走（跟手）', fy0.toFixed(1) + ' → ' + frontY().toFixed(1));
    const fillsAtDrag = canvasCalls.fills.length;
    const putsAtDrag = putCalls.length;
    page.lastPaintAt = 0;   // 第二次拖动帧移出节流窗口
    page.handleBallMove({ touches: [{ clientX: 267, clientY: 120 }] });
    tally(canvasCalls.fills.length > fillsAtDrag || putCalls.length > putsAtDrag, '拖动过程中重绘球面');
    // 没有中轴：一直往同一个方向竖拖，球会一路翻过去（旧实现会被 ±1.2 夹角卡住）
    const flipTrace = [];
    for (let i = 0; i < 12; i += 1) {
        page.lastPaintAt = 0;
        page.handleBallMove({ touches: [{ clientX: 267, clientY: 120 + i * 160 }] });
        flipTrace.push(Math.round(frontY()));
    }
    const q0 = page.ball.quat;
    const qLen = Math.sqrt(q0.w * q0.w + q0.x * q0.x + q0.y * q0.y + q0.z * q0.z);
    tally(Math.abs(qLen - 1) < 1e-9, '四元数始终保持单位长度（长时间拖动不漂移）', qLen.toFixed(12));
    tally(new Set(flipTrace).size >= 5, '连续竖拖 12 次仍一路翻（四元数无夹角，frontY 周期性扫过即健康）', JSON.stringify(flipTrace));
    const mBefore = Array.from(page.ball.m).join(',');
    page.lastPaintAt = 0;
    page.handleBallMove({ touches: [{ clientX: 330, clientY: 120 + 11 * 160 }] });
    tally(Array.from(page.ball.m).join(',') !== mBefore, '翻到任意角度后仍能继续转');
    const qBeforeEnd = JSON.stringify(page.ball.quat);
    const mBeforeEnd = Array.from(page.ball.m).join(',');
    page.handleBallEnd();
    tally(page.ball.dragging === false, '松手结束拖动');
    tally(Math.abs(page.ball.vx) + Math.abs(page.ball.vy) > 0,
        '松手保留惯性速度（原本的球会继续缓转）',
        String(page.ball.vx) + ' / ' + String(page.ball.vy));
    tally(!!page.ballRaf, '松手排上惯性 raf 循环（逐帧真的重画）');
    await wait(120);
    tally(JSON.stringify(page.ball.quat) !== qBeforeEnd
        || Array.from(page.ball.m).join(',') !== mBeforeEnd,
        '松手后球靠惯性继续转（不是立刻定住）');
    page.stopBallLoop();
    page.lastExportKey = null;
    page.lastPaintAt = 0;
    page.paint(true);
    tally(page._liveMode === false, '惯性结束后 force 帧退出实时模式');
    // 兼容 canvas 风格的 x/y 触摸（回退路径）
    page.handleBallStart({ touches: [{ x: 200, y: 140 }] });
    tally(Number.isFinite(page.ball.lastX) && page.ball.lastX === 200, 'x/y 触摸事件兼容（回退）',
        String(page.ball.lastX));

    section('devtools 帧节流：拖动帧限频，force 直通');
    page.paintMode = 'batch';
    page.lastPaintAt = Date.now();
    const fillsAtThrottle = canvasCalls.fills.length;
    page.paint();               // 120ms 内的非 force 调用应被跳过
    tally(canvasCalls.fills.length === fillsAtThrottle, '节流窗口内的普通 paint 被跳过',
        String(canvasCalls.fills.length - fillsAtThrottle));
    page.paint(true);           // force 不受节流限制
    tally(canvasCalls.fills.length > fillsAtThrottle, 'force paint 不受节流限制');
    page.lastPaintAt = 0;
    page.paint();               // 窗口外（lastPaintAt=0）恢复绘制
    tally(canvasCalls.fills.length > fillsAtThrottle + 1, '节流窗口外 paint 正常执行');

    section('支出 / 收入切换');
    page.handleSegTap({ currentTarget: { dataset: { index: 1 } } });
    await tick();
    // devtools 图片管线：新帧直接切顶层，顶层槽的 bindload 把标签/淡入落定
    await wait(30);
    page.handleBallImgLoad({ currentTarget: { dataset: { slot: page.data.ballImgTop } } });
    await tick();
    check('切到收入构成', page.data.type, 'income');
    check('收入合计如实显示', page.data.rankTotalText, sumText(month, 'income'));
    check('收入标签含「工资」', page.data.donutLabels.some(item => item.name === '工资'), true);
    check('收入标签 = 结构段数（小的并入「其他」）', page.data.donutLabels.length, 3);
    tally(page.data.donutLabels.every(item => item.left >= 0 && item.top >= 0),
        '重建后标签带几何坐标（跟帧落定，不再先换标签后换球）');
    // 重建帧交叉淡入：bindload 加淡入类跑 CSS 动画（fill both 自行完成），
    // 类名不再用定时器摘除——定时器延迟/丢失会让球卡在半透明糊态
    page.ballFadePending = true;
    const fadeSlot = page.data.ballImgTop;
    page.handleBallImgLoad({ currentTarget: { dataset: { slot: fadeSlot } } });
    await tick();
    tally(page.data['ballFade' + fadeSlot] === true, '重建帧 bindload 时进入交叉淡入（CSS 动画自行完成）',
        'ballFade' + fadeSlot + '=' + page.data['ballFade' + fadeSlot]);
    await wait(90);
    tally(page.data['ballFade' + fadeSlot] === true, '淡入类名保持挂载（不依赖定时器摘除，动画 fill both 收尾）',
        'ballFade' + fadeSlot + '=' + page.data['ballFade' + fadeSlot]);
    const incomeSph = page.sphere;
    // 收入用绿族色阶（1E6E54 祖母绿主色 + 苔绿/浅苔/淡苔/深松绿，五档全绿），
    // 「其他」固定燕麦米——颜色按占比从大到小领，主色永远给最大类
    const incomeSwatch = ['#1E6E54', '#4C9273', '#7FB79C', '#B4D4C2', '#0F3D2E', '#C9C2B8'];
    const fromSwatch = (hex, list) => list.indexOf(String(hex).toUpperCase()) >= 0 || list.indexOf(String(hex)) >= 0;
    tally(incomeSph.colors.every(hex => fromSwatch(hex, incomeSwatch)),
        '收入斑块全部来自收入色板（绿族五档，按占比定色）', JSON.stringify(incomeSph.colors));
    tally(!incomeSph.colors.some(hex => String(hex).toUpperCase() === '#9E2B25'),
        '收入球不出现支出主色（红绿两族互斥）', JSON.stringify(incomeSph.colors));
    // 主色永远给最大类：结构里占比最高的段必须拿主绿（层级不倒挂）
    const topSeg = page.data.structure.filter(s => s.key !== 'seg-other')
        .slice().sort((a, b2) => (b2.percent || 0) - (a.percent || 0))[0];
    tally(topSeg && String(topSeg.color).toUpperCase() === '#1E6E54',
        '收入主色给最大占比类（层级不倒挂）', topSeg ? topSeg.name + '=' + topSeg.color : '');
    // 回归（录屏 2026-11-19 取证）：切支出/收入时旋转矩阵不变——导出去重
    // key 若只含矩阵+主题，新配色帧会被当重复帧跳过，球停在旧配色直到用户
    // 再拖球才换。key 必须含球面版本号（sphereStamp）。球体固定后视角不再
    // 自动重置，矩阵更是恒定不变，这条回归依然成立。
    const exportsAtStamp = wx.exportCalls.length;
    const quatBeforeSeg = JSON.stringify(page.ball.quat);
    page.handleSegTap({ currentTarget: { dataset: { index: 0 } } });
    await tick();
    await wait(30);
    check('切回支出构成', page.data.type, 'expense');
    check('支出合计如实显示', page.data.rankTotalText, sumText(month, 'expense'));
    tally(wx.exportCalls.length > exportsAtStamp,
        '矩阵不变的切族仍立即导出新配色帧（去重 key 含球面版本号，切换不被去重吞掉）',
        String(wx.exportCalls.length - exportsAtStamp) + ' 次导出');
    tally(JSON.stringify(page.ball.quat) === quatBeforeSeg,
        '切支出/收入后姿态固定（不再自动重置 homeQuat）');
    const expenseTop = page.data.structure.filter(s => s.key !== 'seg-other')
        .slice().sort((a, b2) => (b2.percent || 0) - (a.percent || 0))[0];
    tally(expenseTop && String(expenseTop.color).toUpperCase() === '#9E2B25',
        '支出主色给最大占比类', expenseTop ? expenseTop.name + '=' + expenseTop.color : '');

    section('一致性哨兵：球面落后于 structure 时自动补重建');
    // 取证 2026-11-23 22:21 截图：支出 tab 停着收入球（徽标 s=7/st0=购物）
    // ——structure 已换新而球面重建从未完成，页面无任何自愈手段。哨兵在
    // paint/loadData 比对球面第一类指纹（key@占比），落后即强制补重建。
    const stampBeforeGuard = page.sphereStamp;
    page.sphere.st0Key = 'seg-stale@0';    // 伪造「重建链路断掉」的终态
    page.paint(true);
    tally(page.sphereStamp === stampBeforeGuard + 1, 'paint 发现球面落后 → 强制补重建（版本号递增）',
        's=' + page.sphereStamp);
    await wait(30);    // 重建回调落定：球面指纹与新数据对齐
    tally(page._rebuilding === false, '重建完成后窗口关闭');
    const freshKey = page.sphere.st0Key;
    tally(!!freshKey && freshKey !== 'seg-stale@0', '重建后球面指纹与新数据对齐', String(freshKey));
    const stampAligned = page.sphereStamp;
    page.paint(true);
    tally(page.sphereStamp === stampAligned, '球面与数据一致时 paint 不触发重建（无循环）');
    page.sphere.st0Key = 'seg-stale@0';
    page._guardAt = Date.now();    // 模拟刚触发过
    page.paint(true);
    tally(page.sphereStamp === stampAligned, '1.5s 冷却期内不连环触发');
    page._guardAt = 0;
    page.paint(true);
    tally(page.sphereStamp === stampAligned + 1, '冷却窗口外可再次触发重建');
    await wait(30);
    const savedKey = page.sphere.st0Key;
    page.sphere.st0Key = null;    // 兼容旧构建（无指纹）：哨兵不误伤
    const stampNoFp = page.sphereStamp;
    page.paint(true);
    tally(page.sphereStamp === stampNoFp, '球面无指纹（旧构建）时不误触发');
    page.sphere.st0Key = savedKey;

    section('管线守卫：失效时保留 image 覆盖层（绝不回退 canvas 直显 → 球随页面滚动）');
    // 取证 2026-11-24 08:41 录屏：页面滚动发生在 <scroll-view> 里，canvas
    // 原生层不跟随滚动。旧实现一遇写盘失败 / 换屏超时 / 回读陈旧就摘掉
    // <image> 覆盖层回退 canvas 直显 → 球永久「留在屏幕上」盖住下方内容。
    // 现在只要建立过覆盖层，任何失效都保留覆盖层与旧帧托底，只清导出
    // 去重键并排一次受控重试；页面级 onPageScroll 在 scroll-view 里不触发，
    // 恢复改由导出回调看门狗兜底，滚动事件完全不参与。
    // ① 陈旧回读：重建帧回读里只有旧配色（绿），没有新主色（支出红）
    const mixedRead = (x, y, w, h) => {
        const d = new Uint8ClampedArray(w * h * 4).fill(255);
        for (let p = 0; p < d.length; p += 4) {
            if ((p >> 2) % 2 === 0) {
                d[p] = 190; d[p + 1] = 52; d[p + 2] = 68;      // 红
            } else {
                d[p] = 54; d[p + 1] = 150; d[p + 2] = 92;     // 绿
            }
        }
        return { width: w, height: h, data: d };
    };
    const staleRead = (x, y, w, h) => ({ width: w, height: h,
        data: new Uint8ClampedArray(w * h * 4).fill(0).map((_, i) => (i % 4 === 0 ? 54 : (i % 4 === 1 ? 150 : (i % 4 === 2 ? 92 : 255))) ) });
    page.data.ballGhost = true;
    page.data.ballImgA = 'a.png';
    page.data.ballImgB = 'b.png';
    page.data.ballImgTop = 'A';
    page.lastExportKey = null;
    page._directStamp = null;
    canvasCtx.getImageData = staleRead;
    const exportedStale = page.exportBallImage(true, false);
    tally(exportedStale === true, '重建帧回读只有旧配色 → 仍照常导出（不回退 / 不跳过，球不停在旧配色）');
    tally(page.data.ballGhost === true, '陈旧回读 → 显示层状态不变（canvas 恒隐形）');
    tally(!!page.data.ballImgA && !!page.data.ballImgB && !!page.data.ballImgTop,
        '覆盖层 A/B 双帧都在，旧帧托底不摘除');
    tally(String(page._fallbackReason).indexOf('回读陈旧') >= 0,
        '记录陈旧回读（仅诊断，不影响导出）', page._fallbackReason);
    // ② 失效后不锁死，换回有效回读就能重新导出
    canvasCtx.getImageData = mixedRead;
    page.lastExportKey = null;
    page._directStamp = null;
    tally(page.exportBallImage(true, false) === true, '失效后仍能重新导出（不横跳、不锁死）');
    // ③ 换屏看门狗：bindload 丢失时只补标签/淡入，绝不回退直显
    page.data.ballGhost = true;
    page.data.ballImgA = 'a.png';
    page.data.ballImgB = 'b.png';
    page.data.ballImgTop = 'A';
    page._lastExportSlot = 'B';
    page.pendingLabels = [{ name: '工资' }];
    page.ballFadePending = true;
    page._promotedStamp = (page.sphereStamp || 0) - 1;
    page._promoteWatchdog(page.sphereStamp || 0);
    tally(page.data.ballGhost === true, '1.2s 换屏未完成 → 看门狗不回退直显（不留屏）');
    tally(page.data.ballFadeB === true, '看门狗补上淡入类');
    tally(Array.isArray(page.data.donutLabels) && page.data.donutLabels.length === 1,
        '看门狗补上本帧标签');
    tally((page._promotedStamp || 0) === (page.sphereStamp || 0), '换屏完成凭证已落定');
    // 已换屏（bindload 正常）时看门狗不误伤
    page._promotedStamp = page.sphereStamp || 0;
    page.data.ballFadeB = false;
    page._promoteWatchdog(page.sphereStamp || 0);
    tally(page.data.ballFadeB === false, '换屏已完成时看门狗不动作');
    // ④ 写盘失败：writeFile.fail 不再静默，也不回退直显
    const realFS = wx.getFileSystemManager;
    wx.getFileSystemManager = () => ({
        writeFile(options) {
            if (options && options.fail) {
                options.fail(new Error('quota'));
            }
        },
        unlink() {},
    });
    page.data.ballGhost = true;
    page.data.ballImgA = 'a.png';
    page.data.ballImgB = 'b.png';
    page.data.ballImgTop = 'A';
    page.lastExportKey = null;
    page._directStamp = null;
    canvasCtx.getImageData = mixedRead;
    page.exportBallImage(true, false);
    wx.getFileSystemManager = realFS;
    tally(page.data.ballGhost === true, '写盘失败 → 保留 image 覆盖层（球不留屏）');
    tally(String(page.data.ballDebug).indexOf('写盘失败') >= 0, '徽标标注写盘失败', page.data.ballDebug);
    // ⑤ 正常路径回归：混色回读（含新主色）照常导出
    page.data.ballGhost = true;
    page.data.ballImgA = 'a.png';
    page.data.ballImgB = '';
    page.data.ballImgTop = 'A';
    page.lastExportKey = null;
    page._directStamp = null;
    canvasCtx.getImageData = mixedRead;
    tally(page.exportBallImage(true, false) === true, '回读含新主色 → 照常导出');
    tally(String(page.data.ballImgA || page.data.ballImgB).indexOf('.png') >= 0, '新帧已写入槽位', String(page.data.ballImgA));
    page.ballFadePending = false;
    canvasCtx.getImageData = mixedRead;    // 恢复混色回读供后续段落使用

    section('系统信息缓存：不再每帧刷 getSystemInfoSync 弃用警告');
    // 录屏取证 2026-11-24：统计页每帧 paint 多次问 isDevTools()，旧实现每次
    // 都调已废弃的 wx.getSystemInfoSync，Console 警告计数一路涨到 5000+
    // （模拟器左侧感叹号一直飘）。模块级缓存后整个进程只读一次。
    let sysCalls = 0;
    const realSys = wx.getSystemInfoSync;
    wx.getSystemInfoSync = function () {
        sysCalls += 1;
        return realSys.call(this);
    };
    for (let i = 0; i < 20; i += 1) {
        page.isDevTools();
        page.isDevTools();
    }
    wx.getSystemInfoSync = realSys;
    tally(sysCalls === 0, '连续 40 次 isDevTools() 不再触发已弃用接口（Console 不再飘感叹号）',
        String(sysCalls));

    section('失效顺序：保留覆盖层不摘除（既不闪白也不留屏）');
    // 旧实现先 setData 摘掉 <image>、后重画，导出成功后 canvas 已被
    // clearRect 清空 → 中间露一帧空白；更糟的是摘层后球回到不随滚动的
    // canvas 原生层（录屏 08:41 的留屏）。现在 spy setData 验证：整个
    // 失效过程里根本没有 ballGhost=false / ballImg*='' 这类摘层写入。
    page.cssDonut = false;
    page.data.cssBall = false;
    page.paintMode = 'raster';
    page._directStamp = null;
    page.data.ballGhost = true;
    page.data.ballImgA = 'a.png';
    page.data.ballImgB = 'b.png';
    page.data.ballImgTop = 'A';
    const st0Fresh = page.data.structure && page.data.structure[0];
    if (st0Fresh && page.sphere) {
        page.sphere.st0Key = st0Fresh.key + '@' + Math.round((st0Fresh.percent || 0) * 10);
    }
    canvasCtx.getImageData = mixedRead;
    let unveil = 0;
    const realSetData = page.setData;
    page.setData = function (patch, cb) {
        if (patch && (patch.ballGhost === false || patch.ballImgA === '' || patch.ballImgB === '')) {
            unveil += 1;
        }
        return realSetData.call(this, patch, cb);
    };
    page._pipelineFallback('测试');
    page.setData = realSetData;
    tally(unveil === 0, '失效过程完全没有摘层写入（不闪白、不退回 canvas 直显）', String(unveil));
    tally(page.data.ballGhost === true && page.data.ballImgA !== '' && page.data.ballImgB !== '',
        '覆盖层与幽灵态保持，球继续由 image 显示（随页面划上去）');
    page.ballFadePending = false;

    section('写盘偶发失败：同路径重试一次成功，不回退 canvas 直显');
    // 文件被占用 / 配额边界常是单次抖动，重试成功就继续走 image 覆盖，
    // 球才不会退回「不随页面滚动」的 canvas 原生层
    let retryAttempt = 0;
    wx.getFileSystemManager = () => ({
        writeFile(options) {
            retryAttempt += 1;
            if (retryAttempt === 1 && options.fail) {
                options.fail(new Error('busy'));
            } else if (options.success) {
                wx.exportCalls.push(options);
                options.success();
            }
        },
        unlink() {},
    });
    page.data.ballGhost = true;
    page.data.ballImgA = 'a.png';
    page.data.ballImgB = '';
    page.data.ballImgTop = 'A';
    page._directStamp = null;
    page._writeRetry = false;
    page.lastExportKey = null;
    canvasCtx.getImageData = mixedRead;
    page.exportBallImage(false, false);
    wx.getFileSystemManager = realFS;
    tally(retryAttempt === 2, '偶发失败只重试一次（不无限重画）', String(retryAttempt));
    tally(page.data.ballGhost === true && page.data.ballImgB !== '',
        '重试成功 → 不回退 canvas 直显，球继续由 image 覆盖（随页面滚动）',
        'ghost=' + page.data.ballGhost + ' B=' + page.data.ballImgB);
    page.ballFadePending = false;

    section('翻页缩放（2026-11-25）：球渐渐缩小，完全翻过缩成一个颜色点');
    // 以前每次 scroll 都重画 / 换 src / 锁帧 / 补帧 / 切状态位，是
    // 「滑上滑下卡」和「球留屏 / 穿模 / 空白帧」的总根源。现在 bindscroll
    // 只把 scrollTop 映射成两个纯 CSS 数值（scale / opacity，GPU 合成），
    // 球一帧都不重画；球（image / 同层 canvas）仍跟 <scroll-view> 一起走。
    page.cssDonut = false;
    page.data.cssBall = false;
    page.paintMode = 'raster';
    page.probeOk = true;
    page.lastExportKey = null;
    canvasCtx.getImageData = mixedRead;
    const ghostBeforeScroll = page.data.ballGhost;
    const exportsBeforeScroll = wx.exportCalls.length;
    page.handleScroll({ detail: { scrollTop: 120 } });
    page.onPageScroll({ scrollTop: 200 });
    page._onScrollActivity();
    page._settleAfterScroll();
    page._recoverFromDirect();
    await wait(30);
    tally(wx.exportCalls.length === exportsBeforeScroll,
        '滚动入口零导出（不重画、不换 src、不进解码空窗）',
        String(wx.exportCalls.length - exportsBeforeScroll));
    tally(page.data.ballGhost === ghostBeforeScroll,
        '滚动不切任何显示层状态位（不出现空白 / 两颗球 / 留屏）');
    const statsWxml = fs.readFileSync(path.join(root, 'pages/stats/stats.wxml'), 'utf8')
        .replace(/<!--[\s\S]*?-->/g, '');
    const scrollBody1 = (fs.readFileSync(path.join(root, 'pages/stats/stats.js'), 'utf8')
        .match(/handleScroll\(e\)\s*\{[\s\S]*?\n    \},/) || [''])[0];
    tally(/bindscroll="handleScroll"/.test(statsWxml)
        && /ballScale:/.test(scrollBody1) && /ballDot:/.test(scrollBody1)
        && !/this\.paint\(|exportBallImage|ballGhost|ballImg|ballDirect/.test(scrollBody1),
        'wxml 绑 bindscroll，handleScroll 只 setData CSS 缩放 / 几何 / 淡出数值（零重画 / 零导出 / 零换 src）');
    tally(/class="donut-canvas \{\{ballDirect \? '' : 'donut-canvas-ghost'\}\}"/.test(statsWxml),
        '球区唯一一块 canvas 由一次设定的 ballDirect 决定直显 / 透明');
    tally(/class="donut-ball-shadow" style="transform: translateY\(-\{\{ballLift\}\}rpx\) scale\(\{\{ballScale\}\}\); background-color: \{\{ballBaseColor\}\}; opacity: \{\{ballInk\}\};"/.test(statsWxml)
        && !/class="donut-ball-shadow"[^>]*ballFrame/.test(statsWxml),
        '占位球只占球体本身、用 ballLift+ballScale 上移缩放，不套 ballFrame（球后面没有一大片主色）');
    const scrollBlock = statsWxml.slice(statsWxml.indexOf('<scroll-view'), statsWxml.indexOf('</scroll-view>'));
    tally(/<canvas[^>]*id="donut-canvas"/.test(scrollBlock),
        '直显 canvas 在 scroll-view 内容流里（同层渲染，跟着页面滚）');
    tally(/<image[^>]*class="donut-ball-img"[^>]*src="\{\{ballImgA\}\}"/.test(scrollBlock),
        '球由 scroll-view 内容流里的 <image> 显示（必然跟着页面上下滚）');
    tally(/wx\.createOffscreenCanvas/.test(
        fs.readFileSync(path.join(root, 'pages/stats/stats.js'), 'utf8')),
        '优先使用离屏 canvas 画球（不依赖页面内原生层）');
    tally(/class="ball-touch"/.test(statsWxml)
        && /catchtouchmove/.test(statsWxml)
        && !/bindtouchmove/.test(statsWxml),
        '球区热区用 catchtouch* 吞掉冒泡（球上页面不滑动，手势全给球）');

    section('导出失效：显示层状态恒不变，占位球托底不白圆');
    page.cssDonut = false;
    page.data.cssBall = false;
    const ghostBeforeFail = page.data.ballGhost;
    const imgBeforeFail = page.data.ballImgA;
    page._fallbackStreak = 0;
    canvasCtx.getImageData = () => ({ data: new Uint8ClampedArray(4) });   // 回读残缺
    page._pipelineFallback('写盘失败');
    page._pipelineFallback('写盘失败');
    page._pipelineFallback('写盘失败');
    tally(page.data.cssBall === false && page.cssDonut === false,
        '连续 3 次失败 → 不切 CSS 占比圆（3D 球优先）');
    tally(page.data.ballGhost === ghostBeforeFail && page.data.ballImgA === imgBeforeFail,
        '连续失败 → 显示层状态与覆盖层一概不动（占位球托底，不白圆 / 不留屏）');
    tally(page.lastExportKey === null, '失效只清导出去重键，下一帧可重试');
    // 回读能力恢复后，重探让导出管线重新接管
    page.probeOk = false;
    page.paintMode = 'raster';
    page.resetProbe();
    tally(page.paintMode === null, 'resetProbe 清掉旧策略，下一帧重新探测回读能力');
    // 恢复现场，避免影响后续段落
    page.cssDonut = false;
    page.data.cssBall = false;
    page.data.ballImgA = 'a.png';
    page.data.ballImgB = 'b.png';
    page.data.ballImgTop = 'A';
    page._fallbackStreak = 0;
    canvasCtx.getImageData = mixedRead;

    section('白圆防护（2026-11-24 重构）：显示层状态恒定，占位球常驻托底');
    // 以前靠 ballGhost 在 canvas 直显 / image 覆盖之间来回切，一旦写盘
    // 回调丢失或拖动中途翻位，三层全空 → 白圆 / 球整颗消失。现在
    // ballGhost 一次设定后永不改变：canvas 恒隐形（devtools），image
    // 未解码时露出的是常驻同色占位球，任何时刻都是完整一颗球。
    page.cssDonut = false;
    page.data.cssBall = false;
    page.paintMode = 'raster';
    page.probeOk = true;
    page.ballRebuild = false;
    page._rebuilding = true;    // 本段不让一致性哨兵插手
    page._fallbackStreak = 0;
    page.lastExportKey = null;
    page.lastPaintAt = 0;
    page.data.ballImgA = '';
    page.data.ballImgB = '';
    page.data.ballImgTop = '';
    const ghostFixed = page.data.ballGhost;
    canvasCtx.getImageData = mixedRead;
    // 静态锁：全文件只有 onLoad 一处写 ballGhost
    const statsJs = fs.readFileSync(path.join(root, 'pages/stats/stats.js'), 'utf8');
    const ghostWrites = (statsJs.match(/setData\(\{\s*ballGhost/g) || []).length;
    tally(ghostWrites === 1, 'stats.js 只有 onLoad 一处写 ballGhost（显示层状态机静止）',
        String(ghostWrites));
    // 模拟「writeFile 异步、success/fail 一个都不回调」的工具环境
    const realFSM = wx.getFileSystemManager;
    wx.getFileSystemManager = () => ({
        writeFile(options) { wx.exportCalls.push(options); },
        unlink() {},
    });
    page.paint(true);
    tally(page.data.ballGhost === ghostFixed,
        '首次导出发起但 image 未挂上 → ballGhost 不变（占位球托底，不白圆）',
        String(page.data.ballGhost));
    page._pipelineFallback('写盘失败');
    tally(page.data.ballGhost === ghostFixed, '_pipelineFallback 不切显示层');
    page._exportCallbackWatchdog();
    tally(page.data.ballGhost === ghostFixed, '写盘无回调看门狗不切显示层');
    page.data.ballImgA = 'a.png';
    page.data.ballImgB = 'b.png';
    page.data.ballImgTop = 'A';
    page.handleBallImgLoad({ currentTarget: { dataset: { slot: 'A' } } });
    tally(page.data.ballGhost === ghostFixed, 'bindload 也不切显示层（无两颗球 / 无留屏）');
    // 恢复现场
    wx.getFileSystemManager = realFSM;
    page._rebuilding = false;
    page._fallbackStreak = 0;
    page.lastExportKey = null;

    section('热重载残留饼图态：下一次 paint 强制退回原本的 3D 球');
    // 截图 2026-11-24 17:52：页面停在 conic 饼图（提示「占比环随记账
    // 自动更新」）。重新编译若未重跑 onLoad，cssBall 可能残留为 true，
    // paint 必须无条件退出饼图态并重新挂载 canvas 画 3D 球。
    page.ballCtx = canvasCtx;
    page.data.cssBall = true;
    page.cssDonut = true;
    page.data.cssBallStyle = 'background-color: #B23A32; background-image: conic-gradient(#B23A32 0% 100%);';
    page.paintMode = 'raster';
    canvasCtx.getImageData = mixedRead;
    const fillsAtExit = canvasCalls.fills.length;
    const ghostAtCssExit = page.data.ballGhost;
    page.paint(true);
    tally(page.data.cssBall === false && page.cssDonut === false,
        'cssBall 残留 → 强制退出饼图态（回到原本的球）');
    tally(page.data.ballGhost === ghostAtCssExit,
        '退出饼图态后 ballGhost 恒定（canvas 永不上屏，球由 image 显示）');
    tally(page.data.cssBallStyle === '',
        '饼图态的 conic 样式已清空，立刻重画 3D 斑块球');
    tally(canvasCalls.fills.length > fillsAtExit,
        '重新挂载 canvas 后立即重画 3D 斑块球', String(canvasCalls.fills.length - fillsAtExit));
    // 恢复现场
    page.data.ballGhost = true;
    page.data.ballImgA = 'a.png';
    page.data.ballImgB = 'b.png';
    page.data.ballImgTop = 'A';
    page._noOverlayFails = 0;
    page._directStamp = null;

    section('明细表折叠');
    check('默认收起（rankExpanded=false）', page.data.rankExpanded, false);
    page.handleToggleRank();
    check('点开关后展开', page.data.rankExpanded, true);
    page.handleToggleRank();
    check('再点收起', page.data.rankExpanded, false);
    tally(page.data.rankRows.length > 3, '支出构成超过 3 类（折叠有意义）', '实际 ' + page.data.rankRows.length + ' 类');

    section('回归：球体几何');
    tally(typeof page.drawSphere === 'function' && typeof page.paint === 'function', 'drawSphere / paint 已就位');
    tally(typeof page.handleBallStart === 'function'
        && /catchtouchmove="handleBallMove"/.test(fs.readFileSync(path.join(root, 'pages/stats/stats.wxml'), 'utf8'))
        && !/bindtouchmove/.test(fs.readFileSync(path.join(root, 'pages/stats/stats.wxml'), 'utf8')),
        '四元数手势方法绑在 catchtouch 热区上（球上只拨球、页面不滑动）');
    tally(page.data.donutGradient === undefined && page.data.donutLines === undefined, 'conic 渐变 / rotate 引导线字段已移除');
    tally(page.data.donutLabels !== undefined, '标签字段已就位');
    tally(page.sphere.vertCount === (40 + 1) * (80 + 1), '顶点数 = (40+1)×(80+1)', String(page.sphere.vertCount));
    let vertOk = true;
    for (let i = 0; i < page.sphere.vertCount; i += 1) {
        const o = i * 3;
        const len = Math.sqrt(page.sphere.verts[o] ** 2 + page.sphere.verts[o + 1] ** 2 + page.sphere.verts[o + 2] ** 2);
        if (Math.abs(len - 1) > 0.001) {
            vertOk = false;
            break;
        }
    }
    tally(vertOk, '全部顶点都在单位球面上');

    section('改回原本的球（2026-11-25）：实时 3D 重画 + 翻页 CSS 缩放');
    // 用户诉求：改回最开始那颗能拨着转、带惯性、有入场动效的 3D 球。
    // 显示载体仍保留刚修好的架构：canvas 在视口外离屏、球由内容流
    // <image> 显示，所以跟着页面滚、不穿模、不留屏；滚动只更新缩放数值。
    const wxmlStatic = fs.readFileSync(path.join(root, 'pages/stats/stats.wxml'), 'utf8')
        .replace(/<!--[\s\S]*?-->/g, '');
    const wxssStatic = fs.readFileSync(path.join(root, 'pages/stats/stats.wxss'), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '');
    const jsStatic = fs.readFileSync(path.join(root, 'pages/stats/stats.js'), 'utf8');
    const scrollBody2 = (fs.readFileSync(path.join(root, 'pages/stats/stats.js'), 'utf8')
        .match(/handleScroll\(e\)\s*\{[\s\S]*?\n    \},/) || [''])[0];
    tally(/bindscroll="handleScroll"/.test(wxmlStatic)
        && /scrollTop/.test(scrollBody2) && /ballScale/.test(scrollBody2)
        && !/this\.paint\(|exportBallImage|ballImg|ballGhost/.test(scrollBody2),
        'scroll-view 绑 bindscroll：滚动只算缩放进 CSS，不重画不导出不换 src');
    tally(/class="ball-touch"/.test(wxmlStatic) && /catchtouchmove/.test(wxmlStatic)
        && !/bindtouchmove/.test(wxmlStatic),
        '球区热区吞手势（球上不滚动页面，只拨球）');
    tally(!/ballLive/.test(wxmlStatic), 'wxml 没有实时拖动覆盖层切换类');
    tally(/class="donut-canvas \{\{ballDirect \? '' : 'donut-canvas-ghost'\}\}"/.test(wxmlStatic)
        && /<canvas[^>]*id="donut-canvas"/.test(wxmlStatic.slice(wxmlStatic.indexOf('<scroll-view'), wxmlStatic.indexOf('</scroll-view>'))),
        '球区一块 canvas 在内容流里（直显同层上屏 / 导出模式透明）');
    tally(/<view class="donut-ball-shadow" style="transform: translateY\(-\{\{ballLift\}\}rpx\) scale\(\{\{ballScale\}\}\); background-color: \{\{ballBaseColor\}\}; opacity: \{\{ballInk\}\};"/.test(wxmlStatic)
        && !/class="donut-ball-shadow"[^>]*ballFrame/.test(wxmlStatic),
        '占位球用 ballLift+ballScale 上移缩放 + ink 淡出，不套画板尺寸（不白圆 / 不 ∪ 弧 / 无大片底色）');
    tally(/this\.exportBallImage\(rebuild\);/.test(jsStatic)
        && !/if \(this\.isDevTools\(\) && this\.probeOk\)/.test(jsStatic),
        '每帧都导出 PNG（真机 Skyline 也不走 canvas 直显）');
    tally(/wx\.createOffscreenCanvas/.test(jsStatic),
        '确保离屏画板优先（球不依赖页面内原生层）');
    tally(/\.donut-canvas\s*\{[^}]*width:\s*750rpx[^}]*height:\s*620rpx/.test(wxssStatic)
        && /\.donut-canvas-ghost\s*\{[^}]*opacity:\s*0/.test(wxssStatic),
        '画板与球区同位；导出模式透明化（不会两颗球 / 留屏）');
    tally(/\.donut-ball-shadow[^}]*background-image:\s*radial-gradient/.test(wxssStatic),
        '占位球带径向明暗渐变，空窗里看起来仍是一颗球');
    tally(/\.donut-ball-shadow\s*\{[^}]*left:\s*215rpx[^}]*top:\s*142rpx[^}]*width:\s*321rpx[^}]*height:\s*321rpx[^}]*border-radius:\s*50%[^}]*transform-origin:\s*50% 50%/.test(wxssStatic),
        '占位球固定 321rpx 球体尺寸、绝对球心 (375,302)rpx，只盖球体不铺整屏底色');
    tally(wxssStatic.indexOf('/ *') === -1 && wxssStatic.indexOf('* /') === -1,
        'stats.wxss 注释定界符合法（整份 WXSS 不会因为 "/ *" 编译失败 / 样式全丢）');
    tally(/\.ball-touch\s*\{/.test(wxssStatic) && !/\.donut-ball-live\s*\{/.test(wxssStatic),
        'wxss 恢复球区热区规则（仍无实时覆盖层切换类）');
    tally((jsStatic.match(/setData\(\{\s*ballGhost/g) || []).length === 1,
        'stats.js 只有 onLoad 一处写 ballGhost（显示层状态机静止）');
    const scrollBody3 = (jsStatic.match(/handleScroll\(e\)\s*\{[\s\S]*?\n    \},/) || [''])[0];
    tally(/onPageScroll\(\) \{\}/.test(jsStatic) && /_onScrollActivity\(\) \{\}/.test(jsStatic)
        && /_settleAfterScroll\(\) \{\}/.test(jsStatic) && /_recoverFromDirect\(\) \{\}/.test(jsStatic)
        && /scrollTop/.test(scrollBody3) && /ballScale/.test(scrollBody3)
        && !/this\.paint\(|exportBallImage|ballImg|ballGhost/.test(scrollBody3),
        '只有 bindscroll→handleScroll 算缩放；其余滚动入口全空壳（零重画 / 零导出）');
    tally(/activateLiveLayer\(\) \{\}/.test(jsStatic),
        '显示层恒为 <image>，不再临时把 canvas 原生层放上屏（不穿模）');

    // 运行时：连续滚动入口零导出、零光栅化、零状态变化
    page.__testHarness = true;
    page.cssDonut = false;
    page.data.cssBall = false;
    page.probeOk = true;
    page.paintMode = 'raster';
    page.lastPaintAt = 0;
    page.lastExportKey = null;
    page._rebuilding = false;
    page.data.ballImgA = 'a.png';
    page.data.ballImgB = 'b.png';
    page.data.ballImgTop = 'A';
    canvasCtx.getImageData = mixedRead;
    const ghostBefore = page.data.ballGhost;
    const exportsBefore = wx.exportCalls.length;
    const putsAtScroll = putCalls.length;
    for (let k = 0; k < 5; k += 1) {
        page.handleScroll({ detail: { scrollTop: 40 * (k + 1) } });
        page.onPageScroll({ scrollTop: 40 * (k + 1) });
        page._onScrollActivity();
        page._settleAfterScroll();
        page._recoverFromDirect();
    }
    await wait(30);
    tally(wx.exportCalls.length === exportsBefore,
        '连续滚动零导出（不换 src、不进解码空窗）',
        '新增 ' + (wx.exportCalls.length - exportsBefore));
    tally(putCalls.length === putsAtScroll, '连续滚动零光栅化（滚动纯渲染层，丝滑）');
    tally(page.data.ballGhost === ghostBefore, '连续滚动显示层状态恒定');
    tally(page.data.ballLive === false, 'ballLive 恒 false（没有覆盖层让位）');

    // 切 tab：静止态唯一一次重画 + 导出新帧，占位色跟随主色，姿态不变
    const quatBeforeSwitch = JSON.stringify(page.ball.quat);
    page.handleSegTap({ currentTarget: { dataset: { index: 1 } } });
    await tick();
    tally(page.data.ballBaseColor === '#1E6E54', '切收入 → 占位色同步为绿色主色',
        String(page.data.ballBaseColor));
    tally(JSON.stringify(page.ball.quat) === quatBeforeSwitch, '切 tab 不动球体姿态');
    tally(wx.exportCalls.length > exportsBefore, '切 tab 才导出一次新球帧（静止态唯一重画）');
    page.handleSegTap({ currentTarget: { dataset: { index: 0 } } });
    await tick();
    tally(page.data.ballBaseColor === '#9E2B25', '切回支出 → 占位色回到红色主色');
    tally(!!page.data.ballImgA && !!page.data.ballImgB && !!page.data.ballImgTop,
        'A/B 双缓冲旧帧托底，换帧不闪白');

    // 标签不依赖任何回调（导出链路整体失效时也本帧上屏）
    const realExportForLabels = page.exportBallImage;
    page.exportBallImage = () => false;
    page.lastPaintAt = 0;
    page.lastExportKey = null;
    page.data.donutLabels = [];
    page.paint(true);
    page.exportBallImage = realExportForLabels;
    tally(page.data.donutLabels.length > 0,
        '导出链路整体失效时标签仍本帧上屏（不依赖 bindload / 写盘回调）');
    page.data.donutLabels = labels;

    section('失效路径：不切显示层、不摘覆盖层（2026-11-24 重构）');
    // 旧实现失效时会翻 ballGhost / 摘 image / 回退 canvas 直显，正是
    // 白圆 / 空白 / 球留屏的来源。现在只清导出去重键并排一次轻量重试。
    const ghostOnFail = page.data.ballGhost;
    const imgAOnFail = page.data.ballImgA;
    const imgBOnFail = page.data.ballImgB;
    page._exportCallbackWatchdog();
    page._pipelineFallback('写盘失败');
    page._promoteWatchdog(page.sphereStamp || 0);
    tally(page.data.ballGhost === ghostOnFail,
        '看门狗 / 失效重试都不写 ballGhost（空窗由占位球托底）');
    tally(page.data.ballImgA === imgAOnFail && page.data.ballImgB === imgBOnFail,
        '失效不摘 image 覆盖层（旧帧继续托底，球始终随页面滚动）');
    const jsNoScroll = fs.readFileSync(path.join(root, 'pages/stats/stats.js'), 'utf8');
    tally(!/_scrolling\b/.test(jsNoScroll) && !/_scrollFast\b/.test(jsNoScroll),
        '滚动锁帧 / fast 补帧状态已彻底移除（滚动期零重画）');
    const scrollBody4 = (jsNoScroll.match(/handleScroll\(e\)\s*\{[\s\S]*?\n    \},/) || [''])[0];
    tally(/bindscroll="handleScroll"/.test(
        fs.readFileSync(path.join(root, 'pages/stats/stats.wxml'), 'utf8'))
        && /ballScale/.test(scrollBody4)
        && !/this\.paint\(|exportBallImage|ballImg|ballGhost/.test(scrollBody4),
        'wxml 的 bindscroll 只驱动 CSS 缩放，滚动本身仍完全交给渲染层');

    section('改回原本的球：可拨动 / 松手惯性 / 入场动效，不再自己傻转');
    tally(page.ball.viewFixed === true,
        '首次建球后 viewFixed 置位（初始视角只选一次）');
    const jsFixed = fs.readFileSync(path.join(root, 'pages/stats/stats.js'), 'utf8');
    const wxmlFixed = fs.readFileSync(path.join(root, 'pages/stats/stats.wxml'), 'utf8');
    tally(/class="ball-touch"/.test(wxmlFixed)
        && /catchtouchstart="handleBallStart"/.test(wxmlFixed)
        && /catchtouchmove="handleBallMove"/.test(wxmlFixed)
        && /catchtouchend="handleBallEnd"/.test(wxmlFixed)
        && /catchtouchcancel="handleBallEnd"/.test(wxmlFixed)
        && !/bindtouchmove/.test(wxmlFixed) && !/bindtouchstart/.test(wxmlFixed),
        '球区四件套手势用 catchtouch* 全吞（球上页面不可滑动，横纵都转球）');
    tally(/class="chart-hero \{\{animClass\}\} rd1"/.test(wxmlFixed),
        '球区恢复入场 / 落定动效（进页面 / 切 tab / 切月跟整页一起浮起淡入）');
    tally(/const INERTIA_DECAY_X = 0\.94;/.test(jsFixed)
        && /const INERTIA_DECAY_Y = 0\.92;/.test(jsFixed),
        '松手惯性按 0.94 / 0.92 衰减（原本手感）');
    tally(/this\.startBallLoop\(\);/.test(jsFixed)
        && /requestBallFrame\(step\)/.test(jsFixed),
        'handleBallEnd 启动惯性 raf，逐帧按四元数真的重画');
    tally(/requestBallFrame\(step\)/.test(jsFixed)
        && /if \(this\.ball && !this\.ball\.viewFixed && sphere\.homeQuat\)/.test(jsFixed),
        '惯性 raf 循环恢复、初始视角只选一次');
    tally(!/SPIN_FRAMES|startSpinBuild|showSpinFrame|startSpinLoop/.test(jsFixed),
        '预渲染自转帧序列整套删除（球不再自己傻转幻灯片）');

    // 切族 / 切月都不再自动掰回当月搜索出的 homeQuat
    const quatFixed = JSON.stringify(page.ball.quat);
    page.handleSegTap({ currentTarget: { dataset: { index: 1 } } });
    await tick();
    await wait(30);
    tally(JSON.stringify(page.ball.quat) === quatFixed,
        '切支出/收入后姿态固定（不再自动重置初始视角）');
    page.handlePrevMonth();
    await tick();
    await wait(30);
    tally(JSON.stringify(page.ball.quat) === quatFixed,
        '切月后姿态固定（不再自动重置初始视角）');

    section('原本的球运行时：拨动真的重画、惯性缓停、球上锁住页面滚动');
    const jsBall = jsFixed;
    tally(/const BALL_FRAME_MS = 40;/.test(jsBall), '实时帧 40ms 限频（拨球最多 25fps）');
    tally(/seq <= \(this\._appliedSeq \|\| 0\)/.test(jsBall)
        && /this\._appliedSeq = seq;/.test(jsBall)
        && !/seq !== this\._frameSeq/.test(jsBall),
        '滞后写盘回调按「已接受帧序号」放行（不再被 _frameSeq 全丢 → 球不会停住），更旧的乱序帧仍丢弃防回跳');
    tally(!/ball\.axis|\.startX|\.startY/.test(jsBall),
        '方向判定整套删除（球上横 / 纵手势都用来转球）');
    tally(/setData\(\{\s*ballScrollLock:\s*true\s*\}\)/.test(jsBall)
        && /setData\(\{\s*ballScrollLock:\s*false\s*\}\)/.test(jsBall),
        '按下锁 scroll-y、抬手解锁（球上页面不滑动，离开立刻恢复滚动）');
    tally(!/startSpinBuild|showSpinFrame|setInterval/.test(jsBall),
        '无预渲染帧序列 / 无自动转定时器（只有手拨与惯性）');

    // 运行时：真的拨一次球，验证姿态变化 + 重新光栅化 + 重新导出
    // 前面的滚动测试把球锁在缩放态了，先回到顶部解锁旋转
    page._shrinkStep = -1;
    page.handleScroll({ detail: { scrollTop: 0 } });
    page.__testHarness = false;
    page.cssDonut = false;
    page.data.cssBall = false;
    page.data.rankEmpty = false;
    page.probeOk = true;
    page.paintMode = 'raster';
    page.lastExportKey = null;
    page.lastPaintAt = 0;
    page._rebuilding = false;
    canvasCtx.getImageData = mixedRead;
    const exportsBeforeDrag = wx.exportCalls.length;
    const putsBeforeDrag = putCalls.length;
    const quatBeforeDrag = JSON.stringify(page.ball.quat);
    page.handleBallStart({ touches: [{ clientX: 300, clientY: 200 }] });
    page.handleBallMove({ touches: [{ clientX: 360, clientY: 205 }] });
    tally(JSON.stringify(page.ball.quat) !== quatBeforeDrag,
        '横向拨动改变四元数姿态（球真的转了）');
    tally(wx.exportCalls.length > exportsBeforeDrag && putCalls.length > putsBeforeDrag,
        '拨动帧真的重画 + 导出新 PNG（不是换预渲染帧）',
        'exports=' + (wx.exportCalls.length - exportsBeforeDrag));
    page.handleBallEnd();
    tally(!!page.ballRaf, '松手排上惯性循环（继续转）');
    page.stopBallLoop();
    // 纵向手势：方向判定已删，纵向拖动同样拨球（绕屏幕横轴翻转）
    const quatBeforeVertical = JSON.stringify(page.ball.quat);
    page.handleBallStart({ touches: [{ clientX: 300, clientY: 200 }] });
    tally(page.data.ballScrollLock === true,
        '触点落在球上：立刻锁住页面滚动（scroll-y=false）');
    page.handleBallMove({ touches: [{ clientX: 302, clientY: 280 }] });
    tally(JSON.stringify(page.ball.quat) !== quatBeforeVertical,
        '纵向滑动也把球转起来（球上只能滑动球，页面不跟着滚）');
    page.handleBallEnd();
    tally(page.data.ballScrollLock === false,
        '抬手解锁滚动（球区以外照常上下翻页）');
    page.__testHarness = true;

    section('真机转球性能分层：实时帧半分辨率导出、静止帧补全分辨率');
    // 取证 2026-11-25 18:00 真机反馈「球体转动时非常卡」：导出链路每帧
    // 回读约 0.9MB RGBA → 纯 JS PNG 编码 → 写盘 → image 解码，单帧远超
    // 40ms 节流。分层只动导出图分辨率，球面算法 / 显示层 / 手势全不变。
    page.stopBallLoop();
    if (page.ball) {
        page.ball.vx = 0;
        page.ball.vy = 0;
        page.ball.dragging = false;
    }
    const perfJs = fs.readFileSync(path.join(root, 'pages/stats/stats.js'), 'utf8');
    tally(/const LIVE_EXPORT_DIV = 2;/.test(perfJs),
        '实时帧缩放倍数独立成常量（改一个数即可调清晰度 / 流畅度）');
    tally(/ctx\.setTransform\(k, 0, 0, k, 0, 0\)/.test(perfJs)
        && /const k = dpr0 \/ liveDiv;/.test(perfJs)
        && /const liveDiv = \(!this\.data\.ballDirect && this\._liveMode\) \? LIVE_EXPORT_DIV : 1;/.test(perfJs),
        '实时帧把画布 transform 缩到 dpr/div，球面绘制命令一字不改');
    tally(/const dpr = this\.ballFrameK \|\| this\.ballDpr \|\| 2;/.test(perfJs)
        && /const div = this\.ballFrameDiv \|\| 1;/.test(perfJs),
        '回读区 / raster 兜底随 transform 用同一个 ballFrameK，几何严格一致');
    tally(/clearBallCanvas\(ctx, k\)/.test(perfJs)
        && /ctx\.setTransform\(1, 0, 0, 1, 0, 0\)/.test(perfJs),
        '缩放帧也擦满整块物理画布（右下角不留上一帧残影）');
    tally(/if \(this\._liveMode && div === 1\) \{\s*enc = this\.downsampleRgba/.test(perfJs)
        && /encodePng\(enc\.width, enc\.height, enc\.data\)/.test(perfJs)
        && /downsampleRgba\(data, w, h, div\)/.test(perfJs)
        && /new Uint8ClampedArray\(dw \* dh \* 4\)/.test(perfJs),
        '缩放绘制成功时直接编码小回读图（省掉遍历 0.9MB 的盒式平均）；仅 setTransform 不可用时降级回盒式平均');
    tally(/this\._exportBusy && Date\.now\(\) - \(this\._exportBusyAt \|\| 0\) < 100/.test(perfJs)
        && /const releaseBusy = \(\) => \{ this\._exportBusy = false; \};/.test(perfJs),
        '写盘在飞时丢帧 + 100ms 超时兜底（慢设备不堆积，也不会把实时帧率锁成 3fps）');
    tally(/endLiveMode\(\) \{[\s\S]*?this\._exportBusy = false;/.test(perfJs),
        '退出实时模式清掉写盘在飞标志，静止补清晰帧一定抢得到一次导出');
    tally(/if \(force && this\._liveMode\) \{\s*this\.endLiveMode\(\);/.test(perfJs)
        && /endLiveMode\(\) \{[\s\S]*?this\.lastExportKey = null;/.test(perfJs),
        '静止 force 帧先退出实时模式并清导出去重键（保证一定补一帧全分辨率）');
    tally(!/downsampleRgba|LIVE_EXPORT_DIV|ballFrameK/.test(
        fs.readFileSync(path.join(root, 'pages/stats/stats.wxml'), 'utf8')),
        'wxml 一个字没改（显示层恒定，不会闪白 / 留屏 / 两颗球）');

    // 运行时：同一个 page、同一姿态，只切 _liveMode，比较写盘 PNG 的 IHDR 宽
    page.__testHarness = false;
    page.data.ballDirect = false;
    page.data.cssBall = false;
    page.cssDonut = false;
    page.probeOk = true;
    page.paintMode = 'raster';
    page._rebuilding = false;
    page._guardAt = Date.now();      // 抑制一致性哨兵重画，保证本帧真的走到导出
    page.data.rankEmpty = false;
    page.data.viewState = 'ready';
    page.data.ballImgTop = 'A';
    page.data.ballImgA = 'a.png';
    page.data.ballImgB = 'b.png';
    const readSizes = [];
    canvasCtx.getImageData = (x, y, w, h) => {
        readSizes.push([w, h]);
        return mixedRead(x, y, w, h);
    };
    const fullSpan = Math.ceil(160 * page.ballScale * 2 * page.ballDpr) + 1;   // 321
    const halfSpan = Math.ceil(fullSpan / 2);                                  // 161

    // ① 实时帧（手指按住 / 惯性）：画布几何缩到 1/2，回读 / 编码 /
    //    写盘 / 解码一起降到 1/4，且不再逐像素盒式平均
    page.beginLiveMode();
    page.lastPaintAt = 0;
    page.paint();
    await wait(30);
    const liveExport = wx.exportCalls[wx.exportCalls.length - 1];
    tally(pngWidth(liveExport.data) === halfSpan,
        '实时帧导出半分辨率 PNG（' + halfSpan + 'px，转球不再被 PNG 管线拖住）',
        String(pngWidth(liveExport.data)));
    tally(readSizes.length > 0 && readSizes[readSizes.length - 1][0] === halfSpan
        && readSizes[readSizes.length - 1][1] === halfSpan,
        '实时帧 getImageData 只回读 ' + halfSpan + '×' + halfSpan + '（面积 1/4，不再回读 0.9MB）',
        JSON.stringify(readSizes[readSizes.length - 1]));
    tally(page.ballFrameK === page.ballDpr / 2 && page.ballFrameDiv === 2,
        '实时帧 ballFrameK = dpr/div、ballFrameDiv = 2（缩放绘制而非导出降采样）',
        String(page.ballFrameK) + '/' + String(page.ballFrameDiv));

    // ② 静止 force 帧：退出实时模式 → 全分辨率把球补清晰
    page.lastPaintAt = 0;
    page.paint(true);
    await wait(30);
    const stillExport = wx.exportCalls[wx.exportCalls.length - 1];
    tally(pngWidth(stillExport.data) === fullSpan,
        '松手静止的 force 帧导出全分辨率 PNG（' + fullSpan + 'px，球恢复清晰）',
        String(pngWidth(stillExport.data)));
    tally(stillExport.filePath !== liveExport.filePath,
        '补清晰帧换了 src（A/B 轮转，image 必然重新解码）');
    tally(page._liveMode === false, '静止帧后实时模式已退出（下一帧不会一直糊着）');
    tally(readSizes[readSizes.length - 1][0] === fullSpan
        && readSizes[readSizes.length - 1][1] === fullSpan,
        '静止帧回读恢复全尺寸 ' + fullSpan + '×' + fullSpan,
        JSON.stringify(readSizes[readSizes.length - 1]));
    tally(page.ballFrameK === page.ballDpr && page.ballFrameDiv === 1,
        '静止帧 transform 恢复 dpr、ballFrameDiv 归 1（球补回清晰）');

    // ③ 降采样数值正确性
    const solid = new Uint8ClampedArray(16);
    for (let i = 0; i < 16; i += 4) {
        solid[i] = 200; solid[i + 1] = 100; solid[i + 2] = 50; solid[i + 3] = 255;
    }
    const d2 = page.downsampleRgba(solid, 2, 2, 2);
    tally(d2.width === 1 && d2.height === 1 && d2.data[0] === 200
        && d2.data[1] === 100 && d2.data[2] === 50 && d2.data[3] === 255,
        '2×2 同色块降采样后颜色 / alpha 不变（不会把球洗白）');
    const checker = new Uint8ClampedArray(4 * 4 * 4);
    for (let y = 0; y < 4; y += 1) {
        for (let x = 0; x < 4; x += 1) {
            const o = (y * 4 + x) * 4;
            const v = ((x + y) % 2) ? 255 : 0;
            checker[o] = v; checker[o + 1] = v; checker[o + 2] = v; checker[o + 3] = 255;
        }
    }
    const d4 = page.downsampleRgba(checker, 4, 4, 2);
    tally(d4.width === 2 && d4.height === 2 && d4.data[0] === 128,
        '4×4 棋盘 2×2 盒式平均 → 2×2 灰（真平均，不是抽点）', String(d4.data[0]));
    const tiny = page.downsampleRgba(new Uint8ClampedArray(4), 1, 1, 2);
    tally(tiny.width === 1 && tiny.height === 1 && tiny.data.length === 4,
        '极小 / 残缺尺寸安全退回原图（绝不黑屏）');
    page.__testHarness = true;

    section('直显模式（开发者工具 WebView）：canvas 同层上屏，绕开失效的导出链路');
    // 取证 2026-11-25 13:50 截图：开发者工具 WebView 下「回读 → PNG →
    // 写盘 → image」整条链路不通，屏幕上只剩 .donut-ball-shadow 的纯色
    // 占位球（球区像素零边界）。修法：devtools / WebView 让 canvas 同层
    // 直显，画完即上屏；只有真机 Skyline 才走 image 导出（原生层留屏）。
    const jsDirect = fs.readFileSync(path.join(root, 'pages/stats/stats.js'), 'utf8');
    const wxmlDirect = fs.readFileSync(path.join(root, 'pages/stats/stats.wxml'), 'utf8');
    tally(/const direct = this\.isDevTools\(\) \|\| !this\.isSkyline\(\);/.test(jsDirect)
        && /setData\(\{\s*ballGhost:\s*true,\s*ballDirect:\s*direct\s*\}\)/.test(jsDirect),
        'onLoad：devtools / WebView 一律直显，真机 Skyline 才导出（一次定死）');
    tally(/if \(this\.data\.ballDirect\) \{\s*this\.lastExportKey = null;\s*\} else \{\s*this\.exportBallImage\(rebuild\);/.test(jsDirect),
        '直显模式 paint 不导出（不回读 / 不编码 / 不写盘，拨球才跟手）');
    tally(/if \(!this\.data\.ballDirect && typeof wx\.createOffscreenCanvas/.test(jsDirect),
        '直显模式 ensureCanvas 用页面内 canvas（离屏画板画了屏幕上也看不见）');
    tally(/<canvas type="2d" id="donut-canvas" class="donut-canvas \{\{ballDirect/.test(wxmlDirect)
        && /wx:if="\{\{!ballDirect && ballImgA\}\}"/.test(wxmlDirect),
        'wxml：canvas 常驻球区，image 层只在导出模式渲染（不会两颗球）');
    // 运行时：切到直显，真的画一帧 + 拨一次球，验证零导出与姿态变化
    page.data.ballDirect = true;
    page.paintMode = null;
    page.lastExportKey = null;
    page.lastPaintAt = 0;
    page.data.ballImgA = '';
    page.data.ballImgB = '';
    page.data.ballImgTop = '';
    const exportsBeforeDirect = wx.exportCalls.length;
    page.paint(true);
    tally(wx.exportCalls.length === exportsBeforeDirect,
        '直显首帧零导出（球由 canvas 直接上屏，不再退化成纯色占位球）',
        String(wx.exportCalls.length - exportsBeforeDirect));
    tally(page.paintMode === 'small',
        '直显锁定 small 策略（避开 devtools 的 putImageData / 长路径缺陷）', String(page.paintMode));
    const quatBeforeDirect = JSON.stringify(page.ball.quat);
    page.lastPaintAt = 0;
    page.handleBallStart({ touches: [{ clientX: 300, clientY: 200 }] });
    page.handleBallMove({ touches: [{ clientX: 360, clientY: 205 }] });
    tally(JSON.stringify(page.ball.quat) !== quatBeforeDirect,
        '直显模式下手指拨动真的改变姿态（球会转）');
    tally(wx.exportCalls.length === exportsBeforeDirect,
        '直显拨球全程零导出（无 PNG 管线，不会卡）');
    page.handleBallEnd();
    page.stopBallLoop();
    page.data.ballDirect = false;

    section('翻页缩放运行时：渐渐缩小 → 缩成一个颜色点 → 往回滑放大回来');
    // travel = SHRINK_TRAVEL_RPX(520) * windowWidth(375) / 750 = 260px
    const shrinkWxml = fs.readFileSync(path.join(root, 'pages/stats/stats.wxml'), 'utf8')
        .replace(/<!--[\s\S]*?-->/g, '');
    const shrinkWxss = fs.readFileSync(path.join(root, 'pages/stats/stats.wxss'), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '');
    const shrinkJs = fs.readFileSync(path.join(root, 'pages/stats/stats.js'), 'utf8');
    tally(/<view class="ball-scale" style="transform: translateY\(-\{\{ballLift\}\}rpx\) scale\(\{\{ballScale\}\}\); opacity: \{\{ballInk\}\};">/.test(shrinkWxml)
        && /<canvas[^>]*style="\{\{ballFrame\}\}; opacity: \{\{ballDirect \? ballInk : 0\}\};"/.test(shrinkWxml)
        && /<view class="donut-ball-shadow" style="transform: translateY\(-\{\{ballLift\}\}rpx\) scale\(\{\{ballScale\}\}\);/.test(shrinkWxml)
        && !/class="donut-ball-shadow"[^>]*ballFrame/.test(shrinkWxml),
        '画板走 ballFrame 几何上移缩放，占位球 / image / 标签走 ballLift+ballScale（同心收拢，无大片底色）');
    tally(/\.ball-scale\s*\{[^}]*position:\s*absolute[^}]*width:\s*100%[^}]*height:\s*100%/.test(shrinkWxss)
        && /\.ball-scale\s*\{[^}]*transform-origin:\s*375rpx 262rpx/.test(shrinkWxss)
        && /\.ball-dot\s*\{[^}]*left:\s*365rpx[^}]*top:\s*10rpx/.test(shrinkWxss),
        '缩放层同位同尺寸，transform-origin 钉在本层球心 262，颜色点在统计标题下方 (375,20)rpx');
    // 17:32 上移 100rpx：下移量只由 BALL_LAYER_TOP_RPX 一个常量决定，
    // WXSS 三处派生值（占位球 102+X、视图层 X、提示 6+X）动态校验联动，
    // 以后再调位置漏改任何一处都会在这里直接失败。
    const layerM = /const BALL_LAYER_TOP_RPX = (\d+);/.exec(shrinkJs);
    const layerTop = layerM ? Number(layerM[1]) : 0;
    const shadowRe = new RegExp('\\.donut-ball-shadow\\s*\\{[^}]*top:\\s*' + (102 + layerTop) + 'rpx');
    const scaleRe = new RegExp('\\.ball-scale\\s*\\{[^}]*top:\\s*' + layerTop + 'rpx');
    const hintRe = new RegExp('\\.donut-hint\\s*\\{[^}]*bottom:\\s*' + (6 + layerTop) + 'rpx');
    tally(layerTop === 40
        && /\.ball-dot\s*\{[^}]*top:\s*10rpx/.test(shrinkWxss)
        && /const SHRINK_END_Y_RPX = 20;/.test(shrinkJs)
        && /const BALL_CY_RPX = SHRINK_ANCHOR_Y \+ BALL_LAYER_TOP_RPX;/.test(shrinkJs)
        && /top:' \+ BALL_LAYER_TOP_RPX \+ 'rpx/.test(shrinkJs)
        && shadowRe.test(shrinkWxss) && scaleRe.test(shrinkWxss) && hintRe.test(shrinkWxss),
        '17:32 上移 100rpx：下移量 40rpx（球心 302），画板 / 占位球 / 视图层 / 提示四处由常量联动一致');
    tally(/<view class="ball-dot" style="background-color: \{\{ballBaseColor\}\}; opacity: \{\{ballDot\}\};">/.test(shrinkWxml)
        && /\.ball-dot\s*\{[^}]*border-radius:\s*50%/.test(shrinkWxss),
        '完全翻过时由一颗当前主色的纯色点接住（不随缩放一起消失）');
    tally(/const SHRINK_TRAVEL_RPX = 520;/.test(shrinkJs)
        && /const SHRINK_MIN_SCALE = 0\.06;/.test(shrinkJs)
        && /const SHRINK_DOT_FROM = 0\.72;/.test(shrinkJs),
        '行程 / 最小缩放 / 色点起点都是常量（纯函数，无状态机）');

    // 真实驱动：从顶部一路滑到底，再滑回来
    page.__testHarness = true;
    page._shrinkStep = -1;
    const exportsAtShrink = wx.exportCalls.length;
    const putsAtShrink = putCalls.length;
    const ghostAtShrink = page.data.ballGhost;
    const imgTopAtShrink = page.data.ballImgTop;
    const imgAAtShrink = page.data.ballImgA;
    const imgBAtShrink = page.data.ballImgB;
    page.handleScroll({ detail: { scrollTop: 0 } });
    tally(page.data.ballScale === 1 && page.data.ballDot === 0,
        '顶部：球完整、色点不可见',
        'scale=' + page.data.ballScale + ' dot=' + page.data.ballDot);
    const scales = [];
    for (let k = 1; k <= 10; k += 1) {
        page.handleScroll({ detail: { scrollTop: 26 * k } });
        scales.push(page.data.ballScale);
    }
    let monotonic = true;
    for (let i = 1; i < scales.length; i += 1) {
        if (scales[i] > scales[i - 1]) { monotonic = false; }
    }
    tally(monotonic && scales[4] < 1 && scales[4] > 0.06,
        '往下翻：球单调渐渐缩小（不是一步跳到点）',
        'mid=' + scales[4]);
    tally(page.data.ballScale === 0.06 && page.data.ballDot === 1,
        '完全翻过：球缩成一个颜色点（scale 0.06 + 色点全显）',
        'scale=' + page.data.ballScale + ' dot=' + page.data.ballDot);
    page.handleScroll({ detail: { scrollTop: 99999 } });
    tally(page.data.ballScale === 0.06 && page.data.ballDot === 1,
        '继续往下滚到底：保持那个颜色点，不回弹 / 不空白');
    const midBack = [];
    for (let k = 9; k >= 0; k -= 1) {
        page.handleScroll({ detail: { scrollTop: 26 * k } });
        midBack.push(page.data.ballScale);
    }
    let backOk = true;
    for (let i = 1; i < midBack.length; i += 1) {
        if (midBack[i] < midBack[i - 1]) { backOk = false; }
    }
    tally(backOk && page.data.ballScale === 1 && page.data.ballDot === 0,
        '往回滑：球单调放大回来，色点淡出',
        'scale=' + page.data.ballScale + ' dot=' + page.data.ballDot);
    tally(wx.exportCalls.length === exportsAtShrink && putCalls.length === putsAtShrink,
        '整趟翻页零导出 / 零光栅化（只改 CSS 缩放 / 几何 / 淡出数值，滑上滑下不卡）');
    tally(page.data.ballGhost === ghostAtShrink
        && page.data.ballImgTop === imgTopAtShrink
        && page.data.ballImgA === imgAAtShrink
        && page.data.ballImgB === imgBAtShrink,
        '整趟翻页不切任何显示层状态位（不白圆 / 不两颗球 / 不留屏）');

    // 切月 / 切支出收入：不触发缩放，球保持当前状态
    page.handleScroll({ detail: { scrollTop: 130 } });
    const scaleBeforeSwitch = page.data.ballScale;
    const dotBeforeSwitch = page.data.ballDot;
    page.handleSegTap({ currentTarget: { dataset: { index: 1 } } });
    await tick();
    await wait(30);
    tally(page.data.ballScale === scaleBeforeSwitch && page.data.ballDot === dotBeforeSwitch,
        '切支出 / 收入不触发翻页缩放（球不变）',
        'scale=' + page.data.ballScale);
    page.handlePrevMonth();
    await tick();
    await wait(30);
    tally(page.data.ballScale === scaleBeforeSwitch && page.data.ballDot === dotBeforeSwitch,
        '切月不触发翻页缩放（球不变）',
        'scale=' + page.data.ballScale);
    page.handleScroll({ detail: { scrollTop: 0 } });

    section('15:41 修正：球缩到颜色点上；一旦开始缩就不可以旋转');
    const shrinkWxml2 = fs.readFileSync(path.join(root, 'pages/stats/stats.wxml'), 'utf8')
        .replace(/<!--[\s\S]*?-->/g, '');
    const jsShrink2 = fs.readFileSync(path.join(root, 'pages/stats/stats.js'), 'utf8');
    tally(/<view wx:if="\{\{!ballLocked\}\}" class="ball-touch"/.test(shrinkWxml2)
        && /<text wx:if="\{\{!ballLocked\}\}" class="donut-hint"/.test(shrinkWxml2),
        '缩放时热区与「拖动球体可旋转」提示一起摘掉（界面上球不可拨）');
    tally(/if \(this\.data\.ballLocked\)/.test(jsShrink2)
        && /const SHRINK_ANCHOR_X = 375;/.test(jsShrink2)
        && /const SHRINK_ANCHOR_Y = 262;/.test(jsShrink2),
        '手势三个入口都有 ballLocked 守卫，canvas 内球心锚点仍是 (375,262)rpx（球面算法不动）');

    // 运行时：滚到中途 → 球心从 (375,302) 往统计标题下方 (375,20) 收拢，
    // x 恒 375，视图层 ballLift 与画板上移量严格一致（两路全程同心）
    page._shrinkStep = -1;
    page.handleScroll({ detail: { scrollTop: 130 } });
    const fm = /left:([\d.]+)rpx;top:([\d.]+)rpx;width:([\d.]+)rpx;height:([\d.]+)rpx/.exec(page.data.ballFrame);
    const cx = fm ? parseFloat(fm[1]) + parseFloat(fm[3]) / 2 : -1;
    const cy = fm ? parseFloat(fm[2]) + parseFloat(fm[4]) * (262 / 620) : -1;
    tally(!!fm && Math.abs(cx - 375) < 0.1 && cy > 20 && cy < 302,
        '球心一路从 (375,302) 往统计标题下方 (375,20) 收拢，x 始终 375',
        'cx=' + cx + ' cy=' + cy);
    // frame.top 按 0.1rpx 量化，反解球心有 ≤0.05rpx 误差，容差据此放宽
    tally(Math.abs(page.data.ballLift - (302 - cy)) < 0.15,
        '视图层 ballLift 与画板球心上移量一致（canvas / image / 标签全程同心）',
        'lift=' + page.data.ballLift);
    tally(parseFloat(/top:([\d.]+)rpx/.exec(page.data.ballFrame)[1]) < 40,
        '滚动中画板 top 随球一起上移（球往统计二字下方收，不是原地缩）');
    tally(page.data.ballLocked === true,
        '一旦开始缩（滚一点）：旋转立刻锁上');
    page.handleScroll({ detail: { scrollTop: 170 } });
    tally(page.data.ballInk < 1 && page.data.ballInk > 0,
        '翻页后段球面 ink 渐渐淡出（原生层不缩放也绝不留大球）',
        'ink=' + page.data.ballInk);
    const quatLocked = JSON.stringify(page.ball.quat);
    const exportsLocked = wx.exportCalls.length;
    page.handleBallStart({ touches: [{ clientX: 300, clientY: 200 }] });
    page.handleBallMove({ touches: [{ clientX: 360, clientY: 205 }] });
    page.handleBallEnd();
    tally(JSON.stringify(page.ball.quat) === quatLocked,
        '缩放中拨球完全不转（四元数一点不变）');
    tally(!page.ballRaf && wx.exportCalls.length === exportsLocked,
        '缩放中松手不排惯性循环、不重画不导出');
    // 翻到底：只剩颜色点，且球心正好收在「统计」二字下方的终点 (375,20)
    page.handleScroll({ detail: { scrollTop: 99999 } });
    tally(page.data.ballInk === 0 && page.data.ballDot === 1
        && /width:45\.0rpx/.test(page.data.ballFrame),
        '完全翻过：球缩到 6%（45rpx 宽）且 ink 归零，只剩颜色点，绝不留大球');
    const fmEnd = /top:([\d.]+)rpx;width:([\d.]+)rpx;height:([\d.]+)rpx/.exec(page.data.ballFrame);
    const cyEnd = fmEnd ? parseFloat(fmEnd[1]) + parseFloat(fmEnd[3]) * (262 / 620) : -1;
    tally(Math.abs(cyEnd - 20) < 0.1 && Math.abs(page.data.ballLift - 282) < 0.1,
        '完全翻过：球心收在 (375,20)rpx = 统计二字下方的颜色点（不是原地 302）',
        'cyEnd=' + cyEnd + ' lift=' + page.data.ballLift);
    // 回顶解锁（只 start/end，不 move，避免触发重画）
    page.handleScroll({ detail: { scrollTop: 0 } });
    tally(page.data.ballLocked === false && page.data.ballInk === 1
        && page.data.ballScale === 1 && page.data.ballDot === 0
        && page.data.ballLift === 0,
        '回顶：球原样长回来、上移归零、ink 复原、旋转解锁');
    tally(/top:40\.0rpx/.test(page.data.ballFrame),
        '回顶画板 top 回到 40rpx（球平时仍在页头下一层，一个像素没动）');
    page.handleBallStart({ touches: [{ clientX: 300, clientY: 200 }] });
    tally(page.ball.dragging === true, '解锁后又能拨着转（原本的球手感不受影响）');
    page.handleBallEnd();
    page.stopBallLoop();

    section('21:59 真机录屏（视频本体首次落盘）：4 文件轮转回放历史帧 → 改唯一文件名');
    /* 取证：19.91s / 594×1280 / 30fps。40 帧时间轴 + 4~8s 30fps 逐帧量化：
     * 球是完整 3D 斑块球（引线 / 锚点 / 不规则浅色斑块俱在），19:45 的
     * 静态占位纯色球未复发；14.0/14.5s 球消失是切「收入构成」空态，正常。
     * 但球区与首帧的差只有 0.7 / 1.4 / 2.8 三个离散台阶严格循环，台阶内
     * dPrev 精确为 0、自相关 lag=6(200ms) 最相似 → 屏上在回放几张历史帧，
     * 不是球面连续旋转。根因：21:06 的 4 个固定文件名被覆写后，Skyline
     * <image> 按 src 路径命中上一次解码缓存。修复：会话 tag + seq 唯一路径，
     * 同步清理 8 帧前旧图；顶层恒 A / A=当前帧 / B=上一帧 全部保持。 */
    const vJs = fs.readFileSync(path.join(root, 'pages/stats/stats.js'), 'utf8');
    tally(/donut-ball-' \+ this\._ballFileTag \+ '-' \+ seq \+ '\.png'/.test(vJs),
        '写盘路径由会话 tag + 帧序号组成，永不复用（跨冷启动也不撞名）');
    tally(!/donut-ball-' \+ \(bag < 2 \? 'A' : 'B'\)/.test(vJs)
        && !/this\._writeSeq = \(this\._writeSeq \|\| 0\) \+ 1;/.test(vJs),
        '4 文件轮转 / _writeSeq 整套删除（不再覆写同名文件 → 无旧解码缓存）');
    tally(/this\._ballFiles\.push\(path\);/.test(vJs)
        && /while \(this\._ballFiles\.length > 8\)/.test(vJs)
        && /fs\.unlinkSync\(stale\)/.test(vJs),
        '写盘发起时同步清理 8 帧前旧图（unlinkSync 优先，磁盘恒 ≤ ~10 张）');
    // 运行时：连续 12 帧路径全唯一、清理量随帧数增长、顶层恒 A、A/B 相邻
    const vSaved = {
        seq: page._frameSeq, applied: page._appliedSeq, tag: page._ballFileTag,
        files: page._ballFiles, prev: page._prevShownPath, key: page.lastExportKey,
        busy: page._exportBusy, probe: page.probeOk, mode: page.paintMode,
    };
    page.__testHarness = true;
    page.data.ballDirect = false;
    page.data.cssBall = false;
    page.cssDonut = false;
    page.data.ballImgTop = 'A';
    page.data.ballImgA = 'seed-a.png';
    page.data.ballImgB = 'seed-b.png';
    page._prevShownPath = 'seed-a.png';
    page._ballFileTag = null;
    page._ballFiles = [];
    page._frameSeq = 0;
    page._appliedSeq = 0;
    page.lastExportKey = null;
    page._exportBusy = false;
    page.probeOk = true;
    page.paintMode = 'raster';
    canvasCtx.getImageData = mixedRead;
    const vBefore = wx.exportCalls.length;
    const vUnlinkBefore = wx.unlinkCalls.length;
    let vTopOk = true;
    for (let i = 0; i < 12; i++) {
        page.ball.quat = qMul(qAxis(0, 1, 0, 0.004), page.ball.quat);
        page.syncBallMatrix();
        page.lastExportKey = null;
        page.exportBallImage(false);
        if (page.data.ballImgTop !== 'A') { vTopOk = false; }
    }
    const vPaths = wx.exportCalls.slice(vBefore).map(c => String(c.filePath));
    tally(vTopOk && vPaths.length === 12 && new Set(vPaths).size === 12,
        '连续 12 帧拨球：顶层恒 A、12 个 src 全唯一（无复用 → 无历史帧回放）',
        'frames=' + vPaths.length + ' unique=' + new Set(vPaths).size);
    tally(page._ballFiles.length === 8,
        '磁盘活跃文件恒 8 张（窗口有界，不爆配额）', String(page._ballFiles.length));
    tally(wx.unlinkCalls.length - vUnlinkBefore === 4,
        '12 帧只同步清理 4 张 8 帧前的旧图（不依赖异步 unlink 排队）',
        String(wx.unlinkCalls.length - vUnlinkBefore));
    tally(String(page.data.ballImgA) === vPaths[11]
        && String(page.data.ballImgB) === vPaths[10],
        'A=当前帧、B=上一帧（两槽仍只差一帧，空窗托底不露占位球）',
        'A=' + page.data.ballImgA + ' B=' + page.data.ballImgB);
    page._frameSeq = vSaved.seq;
    page._appliedSeq = vSaved.applied;
    page._ballFileTag = vSaved.tag;
    page._ballFiles = vSaved.files;
    page._prevShownPath = vSaved.prev;
    page.lastExportKey = vSaved.key;
    page._exportBusy = vSaved.busy;
    page.probeOk = vSaved.probe;
    page.paintMode = vSaved.mode;

    section('21:06 真机录屏：还是在抖动（结构性收敛，取消顶层切换）');
    /* 取证链：20:11 录屏（133 帧量化）确认「两张固定球图 12.5Hz 交替」；
     * 20:41 修「翻不动」放开 latest-wins 后，同一个非顶层槽在顶层切过去
     * 之前被连写多帧、src 每 40ms 变一次、解码没完成就被覆盖，bindload
     * 与当前 src 错配；顶层又在 bindload / 60ms 兜底 / force 结算三处切换
     * → 21:06 反馈「还是在抖动」。串行窗口会压死帧率、latest-wins 会抖，
     * 是死结。这次取消顶层切换本身：
     *   ballImgTop 恒 'A'；A（z-index 2）=当前帧、B（z-index 1）=上一帧，
     *   一次 setData 推进两槽；bindload 换屏 / 60ms 兜底 / _pendingSlot /
     *   force 结算整套删除。屏上物理上不存在两代球姿态交替。
     * 注：21:06 的 mp4 本体第三次未落盘（只有明细页封面），本段按代码
     * 结构性缺陷取证，真机复验仍需一次录屏。 */
    const shJs = fs.readFileSync(path.join(root, 'pages/stats/stats.js'), 'utf8');
    tally(/ballImgTop: 'A'/.test(shJs)
        && /if \(this\.data\.ballImgTop !== 'A'\) \{[\s\S]{0,140}patch\.ballImgTop = 'A';/.test(shJs),
        'ballImgTop 初始值恒 A，applyExport 也只在偏离时钉回 A（顶层永不切换）');
    tally(!/patch\.ballImgTop = slot;/.test(shJs)
        && !/setData\(\{ ballImgTop: slot \}\)/.test(shJs)
        && !/const promote = isPending/.test(shJs),
        '顶层三处切换全部撤销：bindload promote / 写盘硬切 / 兜底强制切都不存在');
    tally(!/this\._pendingSlot\s*=/.test(shJs)
        && !/this\._promoteTimer = setTimeout/.test(shJs)
        && !/force && this\._pendingSlot/.test(shJs),
        '换屏状态机整套删除：无 pending 凭证 / 无 60ms 兜底定时器 / 无 force 结算');
    const shLoadFn = shJs.slice(shJs.indexOf('handleBallImgLoad(e)'),
        shJs.indexOf('/* ——— 拖动旋转'));
    tally(!/patch\.ballImgTop = slot/.test(shLoadFn)
        && !/const promote/.test(shLoadFn)
        && !/if \(this\._liveMode\)\s*\{\s*return;/.test(shLoadFn),
        'handleBallImgLoad 只落定凭证 / 标签 / 淡入，绝不切顶层（实时模式也不屏蔽）');
    tally(/patch\.ballImgA = path;/.test(shJs)
        && /patch\.ballImgB = this\._prevShownPath \|\| path;/.test(shJs),
        '一次 setData 同时推进两槽：A=当前帧、B=上一帧（顶层恒 A 的单向帧流）');

    // —— 运行时：连续拨球逐帧验证「顶层不动、A 单调前进、B 只落后一帧」 ——
    page.__testHarness = true;
    page.data.ballDirect = false;
    page.data.cssBall = false;
    page.cssDonut = false;
    page.data.ballImgTop = 'A';
    page.data.ballImgA = 'a.png';
    page.data.ballImgB = 'b.png';
    page._prevShownPath = 'a.png';
    page.lastExportKey = null;
    page._exportBusy = false;
    page.probeOk = true;
    page.paintMode = 'raster';
    canvasCtx.getImageData = mixedRead;
    const shExpBefore = wx.exportCalls.length;
    page.exportBallImage(false);
    const shExp1 = wx.exportCalls[wx.exportCalls.length - 1];
    tally(wx.exportCalls.length === shExpBefore + 1, '抖动场景第 1 帧正常写盘',
        String(wx.exportCalls.length - shExpBefore));
    tally(page.data.ballImgTop === 'A'
        && String(page.data.ballImgA) === String(shExp1.filePath)
        && String(page.data.ballImgB) === 'a.png',
        '第 1 帧：顶层恒 A，A=当前帧、B=上一帧（两槽只差一帧）',
        'A=' + page.data.ballImgA + ' B=' + page.data.ballImgB);
    const shA1 = String(page.data.ballImgA);
    // 手指亚像素抖动 → 姿态微变 → 下一帧照常导出：顶层不动、A 前进、B 顺延
    page.ball.quat = qMul(qAxis(0, 1, 0, 0.004), page.ball.quat);
    page.syncBallMatrix();
    page.exportBallImage(false);
    const shExp2 = wx.exportCalls[wx.exportCalls.length - 1];
    tally(wx.exportCalls.length === shExpBefore + 2
        && page.data.ballImgTop === 'A'
        && String(page.data.ballImgA) === String(shExp2.filePath)
        && String(page.data.ballImgB) === shA1,
        '第 2 帧：A 单调前进、B 顺延上一帧、顶层纹丝不动（无乒乓 / 不停住）',
        'A=' + page.data.ballImgA + ' B=' + page.data.ballImgB + ' top=' + page.data.ballImgTop);
    // 21:59：唯一文件名，本帧写入的文件既不是 A/B 正占用的，也不与任何历史帧重复
    const shOccupied = [String(page.data.ballImgA), String(page.data.ballImgB)];
    page.ball.quat = qMul(qAxis(0, 1, 0, 0.004), page.ball.quat);
    page.syncBallMatrix();
    page.exportBallImage(false);
    const shExp3 = wx.exportCalls[wx.exportCalls.length - 1];
    tally(wx.exportCalls.length === shExpBefore + 3
        && shOccupied.indexOf(String(shExp3.filePath)) === -1,
        '第 3 帧仍是全新路径（唯一文件名，无复用 → 无解码缓存回放）',
        String(shExp3.filePath) + ' occupied=' + JSON.stringify(shOccupied));
    // 任意槽 / 迟到 / 重复 / 实时模式的 bindload 都不改顶层 → 抖动三入口已死
    page.beginLiveMode();
    page.handleBallImgLoad({ currentTarget: { dataset: { slot: 'A' } } });
    page.handleBallImgLoad({ currentTarget: { dataset: { slot: 'B' } } });
    page.handleBallImgLoad({ currentTarget: { dataset: { slot: 'B' } } });
    tally(page.data.ballImgTop === 'A',
        '实时拨球期间任意槽的迟到 / 重复 bindload 都不抢顶层（无 A/B 回跳）',
        page.data.ballImgTop);
    page.endLiveMode();
    // bindload 全丢：兜底只把顶层钉回 A，绝不回退 canvas 直显（历史留屏根因）
    const shGhost = page.data.ballGhost;
    page.data.ballImgTop = 'B';
    page._frameSeq = 999;
    page._forcePromoteIfStale('A', 5, page.data.ballImgA);
    tally(page.data.ballImgTop === 'A' && page.data.ballGhost === shGhost,
        '兜底把顶层钉回 A 且不回退 canvas 直显（不留屏 / 不再被 _frameSeq 挡死）');
    // 静止 force 定帧：不被任何窗口挡住，一定补上全分辨率清晰帧
    page.lastExportKey = null;
    page.lastPaintAt = 0;
    page._guardAt = Date.now();
    const shExpBeforeForce = wx.exportCalls.length;
    page.paint(true);
    const shForceExport = wx.exportCalls[wx.exportCalls.length - 1];
    const shFullSpan = Math.ceil(160 * page.ballScale * 2 * page.ballDpr) + 1;
    tally(wx.exportCalls.length > shExpBeforeForce
        && pngWidth(shForceExport.data) === shFullSpan
        && page.data.ballImgTop === 'A',
        '静止 force 帧照常导出全分辨率、顶层仍恒 A（球不会停在半分辨率糊图）',
        'exp+' + (wx.exportCalls.length - shExpBeforeForce)
        + ' w=' + pngWidth(shForceExport.data) + '/' + shFullSpan);
    // 复位，别影响后续段落
    page.stopBallLoop();

    section('20:41 真机「还是翻不动」：滞后写盘回调与滚动锁死锁');
    const realFS3 = wx.getFileSystemManager;
    const heldWrites = [];
    wx.getFileSystemManager = () => ({
        writeFile(options) {
            wx.exportCalls.push(options);
            heldWrites.push(options);     // 故意不回调，模拟真机慢 IO
        },
        unlink() {},
    });
    page.__testHarness = true;
    page.data.ballDirect = false;
    page.data.cssBall = false;
    page.cssDonut = false;
    page.data.ballImgTop = 'A';
    page.data.ballImgA = 'a.png';
    page.data.ballImgB = 'b.png';
    page._exportBusy = false;
    page.lastExportKey = null;
    page.probeOk = true;
    page.paintMode = 'raster';
    canvasCtx.getImageData = mixedRead;

    const seqBeforeLag = page._frameSeq || 0;
    const lagBefore = wx.exportCalls.length;
    for (let i = 0; i < 3; i += 1) {
        page.ball.quat = qMul(qAxis(0, 1, 0, 0.02), page.ball.quat);
        page.syncBallMatrix();
        page.lastExportKey = null;
        page._exportBusy = false;      // 模拟真机 100ms 超时放行
        page.exportBallImage(false);
    }
    tally(wx.exportCalls.length === lagBefore + 3
        && page._frameSeq === seqBeforeLag + 3,
        '三帧连续发起写盘且帧序号递增（不被换屏 / 写盘窗口丢成静止）',
        'exp+' + (wx.exportCalls.length - lagBefore) + ' seq+' + (page._frameSeq - seqBeforeLag));
    tally(page.data.ballImgTop === 'A', '写盘回调未回来前顶层稳定显示旧帧（不闪白）');
    // 真机写盘慢：三帧回调全部滞后到达，且最新帧先完成
    heldWrites[2].success();
    const appliedAfterNewest = page._appliedSeq;
    const newestPath = String(heldWrites[2].filePath);
    tally(appliedAfterNewest === seqBeforeLag + 3
        && String(page.data.ballImgA) === newestPath,
        '最新帧的滞后回调照常把 A 槽推进到本帧（球会继续往前转，不会停住）',
        'applied=' + appliedAfterNewest + ' A=' + page.data.ballImgA);
    heldWrites[0].success();     // 最慢的旧帧最后才到：必须被丢，防回跳
    tally(page._appliedSeq === appliedAfterNewest
        && String(page.data.ballImgA) === newestPath,
        '更旧的乱序回调被丢弃，A 槽仍是最新帧（球不回跳到旧姿态）',
        String(page._appliedSeq) + ' A=' + page.data.ballImgA);
    heldWrites[1].success();
    tally(page._appliedSeq === appliedAfterNewest
        && String(page.data.ballImgA) === newestPath,
        '介于其后的旧帧同样被丢弃（单向前进）');
    page.handleBallImgLoad({ currentTarget: { dataset: { slot: 'B' } } });
    tally(page.data.ballImgTop === 'A'
        && String(page.data.ballImgA) === newestPath,
        '滞后回调建立的帧已直接上屏，bindload 不再需要切顶层（球真的动了）',
        page.data.ballImgTop);
    wx.getFileSystemManager = realFS3;

    section('滚动锁死锁看门狗：touchend 丢失也能自己解开');
    page.data.ballLocked = false;
    page.data.ballScrollLock = false;
    page._shrinkStep = -1;
    page.handleBallStart({ touches: [{ clientX: 300, clientY: 200 }] });
    tally(page.data.ballScrollLock === true, '按下球时锁住页面滚动（用户要求）');
    page._touchAt = Date.now() - 1200;
    page.handleBallMove({ touches: [{ clientX: 302, clientY: 204 }] });
    page._scrollLockWatchdogTick();
    tally(page.data.ballScrollLock === true, '持续 touchmove 保活，看门狗不误解锁');
    page._touchAt = Date.now() - 1560;
    page._scrollLockWatchdogTick();
    tally(page.data.ballScrollLock === false,
        'touchend 丢失 1500ms 后自动解锁（页面不会永久翻不动；较 900ms 更不易在真机误解锁致抖）');
    page.data.ballScrollLock = true;
    page.handleBallEnd();
    tally(page.data.ballScrollLock === false && !page._scrollLockTimer,
        '正常 touchend 解锁并清掉看门狗定时器');
    page.stopBallLoop();
    page.endLiveMode();

    section('滚动锁兜底：热区被摘掉 / 切走页面时一定解锁');
    // 场景①：手指按在球上，页面开始缩放 → 热区被 wx:if 摘掉，
    // touchend 收不到，handleScroll 必须主动把 scroll-y 解锁。
    page.handleBallStart({ touches: [{ clientX: 300, clientY: 200 }] });
    tally(page.data.ballScrollLock === true, '球上按下：滚动锁置位');
    page._shrinkStep = -1;
    page.handleScroll({ detail: { scrollTop: 130 } });
    tally(page.data.ballScrollLock === false && page.data.ballLocked === true,
        '热区中途被摘掉：缩放开始自动解锁滚动（页面不会被永久锁死）');
    // 场景②：按着球直接切 tab / 切页面，onHide 收不到 touchend。
    page.handleScroll({ detail: { scrollTop: 0 } });
    page.handleBallStart({ touches: [{ clientX: 300, clientY: 200 }] });
    page.onHide();
    tally(page.data.ballScrollLock === false, '按着球切走页面：onHide 强制解锁滚动');
    page.handleBallEnd();
    page.stopBallLoop();

    console.log(lines.join('\n'));
    console.log('\n通过 ' + passed + ' 项，失败 ' + failed + ' 项');
    if (failed > 0) {
        process.exitCode = 1;
    }
}

main().catch(error => {
    console.error('页面流程自测异常：', error);
    process.exitCode = 1;
});
