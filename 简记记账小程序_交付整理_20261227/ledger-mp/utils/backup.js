// 云备份：把八个存储键打包成一份快照 JSON。
// 本机永远保留最近 3 份轮换快照（防手滑清除 / 数据写坏）；云端可选——
// wx.cloud 可用才启用，没有云环境时接口全部优雅降级，不报错不打扰。
// 纯函数尽量不碰 wx（pack / validate 可以单测），落盘与云操作用 Promise<{data, error}>。

const storage = require('./storage');
const { STORAGE_KEYS } = require('./constants');

const SNAPSHOT_VERSION = 1;
const BACKUP_SLOTS = ['ledger:backup:v1:slot0', 'ledger:backup:v1:slot1', 'ledger:backup:v1:slot2'];
const CLOUD_PATH = 'ledger-backup/latest.json';

// 参与备份的全部键：流水、分类、预算、周期、目标、草稿、账户基准、上次账户
const BACKUP_KEYS = [
    STORAGE_KEYS.RECORDS,
    STORAGE_KEYS.CATEGORIES,
    STORAGE_KEYS.BUDGET,
    STORAGE_KEYS.RECURRING,
    STORAGE_KEYS.GOALS,
    STORAGE_KEYS.DRAFT,
    STORAGE_KEYS.ACCOUNT_BASELINE,
    STORAGE_KEYS.ACCOUNT_LAST,
];

/* ---------- 快照 ---------- */

function pack() {
    const data = {};
    let count = 0;
    BACKUP_KEYS.forEach(key => {
        try {
            const value = wx.getStorageSync(key);
            // 必须拷贝：wx.getStorageSync 拿到的可能是内部缓存的同一引用，
            // 直接存快照的话，后续写入会顺手改掉快照内容（恢复就错时点了）
            if (Array.isArray(value)) {
                data[key] = value.slice();
                count += value.length;
            } else if (value !== null && typeof value === 'object') {
                data[key] = Object.assign({}, value);
            } else {
                data[key] = value === '' ? null : value;
            }
        } catch (error) {
            data[key] = null;
        }
    });
    return {
        version: SNAPSHOT_VERSION,
        app: 'ledger-mp',
        exportedAt: Date.now(),
        count,
        data,
    };
}

// 恢复前的形状校验：流水是数组。新增键允许缺失，以兼容旧版六键快照。
function validateSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
        return { ok: false, reason: '快照内容不是合法对象' };
    }
    if (snapshot.app !== 'ledger-mp' || !snapshot.data || typeof snapshot.data !== 'object') {
        return { ok: false, reason: '这不是简记的备份快照' };
    }
    const records = snapshot.data[STORAGE_KEYS.RECORDS];
    if (!Array.isArray(records)) {
        return { ok: false, reason: '快照里没有流水数据' };
    }
    return { ok: true, reason: '' };
}

/* ---------- 本机轮换快照 ---------- */

function slotMeta(slot) {
    const read = storage.readObject(slot);
    return read.ok ? read.value : null;
}

// 最新的一份放 slot0，旧的依次后移，最旧的被覆盖——最多留 3 份
function saveLocal() {
    return run(() => {
        const snapshot = pack();
        let lastFail = null;
        for (let i = BACKUP_SLOTS.length - 1; i > 0; i -= 1) {
            const older = storage.readObject(BACKUP_SLOTS[i - 1]);
            const write = storage.writeObject(BACKUP_SLOTS[i], older.ok ? older.value : null);
            if (!write.ok) {
                lastFail = write.message;
            }
        }
        const head = storage.writeObject(BACKUP_SLOTS[0], snapshot);
        if (!head.ok) {
            return fail({ code: 'BACKUP_WRITE_FAIL', message: '快照写入失败：' + (lastFail || head.message) });
        }
        return {
            data: {
                time: snapshot.exportedAt,
                count: snapshot.count,
                total: localCount(),
            },
            error: null,
        };
    });
}

function localCount() {
    return BACKUP_SLOTS.filter(slot => slotMeta(slot) !== null).length;
}

function listLocal() {
    return {
        data: BACKUP_SLOTS.map((slot, index) => {
            const meta = slotMeta(slot);
            return meta
                ? { index, time: meta.exportedAt || 0, count: meta.count || 0 }
                : null;
        }).filter(Boolean),
        error: null,
    };
}

function restoreLocal(index) {
    return run(() => {
        const slot = BACKUP_SLOTS[Number(index)];
        if (!slot) {
            return fail({ code: 'BACKUP_NOT_FOUND', message: '没有这份快照' });
        }
        const read = storage.readObject(slot);
        if (!read.ok || !read.value) {
            return fail({ code: 'BACKUP_NOT_FOUND', message: '快照不存在或已损坏' });
        }
        return applySnapshot(read.value);
    });
}

function applySnapshot(snapshot) {
    const check = validateSnapshot(snapshot);
    if (!check.ok) {
        return fail({ code: 'BACKUP_INVALID', message: check.reason });
    }
    const failed = [];
    BACKUP_KEYS.forEach(key => {
        const value = snapshot.data[key];
        const write = value === undefined || value === null
            ? storage.remove(key)
            : (Array.isArray(value) ? storage.writeArray(key, value) : storage.writeObject(key, value));
        if (!write.ok) {
            failed.push(key);
        }
    });
    if (failed.length > 0) {
        return fail({ code: 'BACKUP_WRITE_FAIL', message: '恢复时写入失败：' + failed.join('、') });
    }
    return { data: { restored: true, count: snapshot.count || 0, time: snapshot.exportedAt || 0 }, error: null };
}

/* ---------- 云端（可选，wx.cloud 可用才启用） ---------- */

function cloudAvailable() {
    return typeof wx !== 'undefined'
        && !!wx.cloud
        && typeof wx.cloud.uploadFile === 'function';
}

function pushCloud() {
    if (!cloudAvailable()) {
        return Promise.resolve(fail({ code: 'CLOUD_UNAVAILABLE', message: '当前没有云环境，只备份到了本机' }));
    }
    return run(() => {
        const snapshot = pack();
        const fs = wx.getFileSystemManager();
        const path = wx.env.USER_DATA_PATH + '/ledger-backup.json';
        try {
            fs.writeFileSync(path, JSON.stringify(snapshot), 'utf8');
        } catch (error) {
            return fail({ code: 'CLOUD_PACK_FAIL', message: '快照文件写不进本机' });
        }
        return new Promise(resolve => {
            try {
                wx.cloud.init({ traceUser: true });
            } catch (error) {
                // init 可能已初始化过，忽略
            }
            wx.cloud.uploadFile({
                cloudPath: CLOUD_PATH,
                filePath: path,
                success: () => resolve({ data: { pushed: true, time: snapshot.exportedAt, count: snapshot.count }, error: null }),
                fail: err => resolve(fail({ code: 'CLOUD_UPLOAD_FAIL', message: cloudMessage(err) })),
            });
        });
    });
}

function pullCloud() {
    if (!cloudAvailable()) {
        return Promise.resolve(fail({ code: 'CLOUD_UNAVAILABLE', message: '当前没有云环境' }));
    }
    return run(() => new Promise(resolve => {
        try {
            wx.cloud.init({ traceUser: true });
        } catch (error) {
            // 已初始化过，忽略
        }
        wx.cloud.downloadFile({
            fileID: 'cloud://' + CLOUD_PATH,
            success: result => {
                const fs = wx.getFileSystemManager();
                fs.readFile({
                    filePath: result.tempFilePath,
                    encoding: 'utf8',
                    success: read => {
                        try {
                            resolve(applySnapshot(JSON.parse(read.data)));
                        } catch (error) {
                            resolve(fail({ code: 'BACKUP_INVALID', message: '云端快照解析失败' }));
                        }
                    },
                    fail: () => resolve(fail({ code: 'CLOUD_READ_FAIL', message: '云端快照读不出来' })),
                });
            },
            fail: err => resolve(fail({ code: 'CLOUD_DOWNLOAD_FAIL', message: cloudMessage(err) })),
        });
    }));
}

function cloudMessage(err) {
    const text = err && err.errMsg ? String(err.errMsg) : '';
    if (text.indexOf('env') !== -1 || text.indexOf('ENV') !== -1) {
        return '云环境没配置（需要在小程序后台开通云开发）';
    }
    return '云端操作失败：' + (text || '未知原因');
}

/* ---------- 通用包装 ---------- */

function run(executor) {
    return Promise.resolve()
        .then(executor)
        .catch(error => fail({ code: 'BACKUP_EXCEPTION', message: (error && error.message) || '备份操作失败' }));
}

function fail(template) {
    return { data: null, error: { code: template.code, message: template.message } };
}

module.exports = {
    SNAPSHOT_VERSION,
    BACKUP_KEYS,
    pack,
    validateSnapshot,
    saveLocal,
    listLocal,
    restoreLocal,
    applySnapshot,
    cloudAvailable,
    pushCloud,
    pullCloud,
};
