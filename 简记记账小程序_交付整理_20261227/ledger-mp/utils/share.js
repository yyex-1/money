// 页面分享能力：转发给朋友 + 分享到朋友圈。
//
// 2026-11-26 真机截图取证：右上角「…」面板里「转发给朋友」「分享到朋友圈」
// 两项置灰。根因是全项目 11 个页面此前都没有定义 onShareAppMessage /
// onShareTimeline，也没有调用 wx.showShareMenu：
//   · 页面没有 onShareAppMessage → 「转发给朋友」不可用；
//   · 官方《分享到朋友圈》明确「小程序页面默认不可被分享到朋友圈」，
//     需先满足「发送给朋友」，再定义 onShareTimeline 并开启 shareTimeline 菜单。
//
// 注意：菜单能否点亮还受账号/版本层影响（见 README），代码只是必要条件。

/* 是否开放「分享到朋友圈」。朋友圈打开的是「单页模式」：顶部固定导航栏 +
 * 底部固定操作栏，tabBar 与 wx.navigateTo / wx.switchTab 等被禁用，官方也写明
 * 「适用于内容型页面，不适用于有较多交互的页面」。记账工具交互密集，若只想
 * 开放「转发给朋友」，把这个开关改成 false 即可（所有页面同时生效）。 */
const ENABLE_TIMELINE = true;

/* 转发路径。与「小程序码页面路径」格式相反，别混用：
 *   · 小程序码 / getUnlimited 的 page：pages/home/home（不带前导 /）
 *   · onShareAppMessage 的 path：/pages/home/home（必须以 / 开头的完整路径）
 * 无论从哪个页面转发，对方都落到首页，不会被带进「记一笔 / 搜索」等中间态。 */
const SHARE_PATH = '/pages/home/home';
const SHARE_TITLE = '简记 · 记账';

/* 在页面 onLoad / onShow 调用。基础库 ≥ 2.11.3 才认识 menus 里的
 * shareTimeline；本项目最低基础库 3.0.0，无需降级。单页模式下该接口本身
 * 被禁用，try/catch 静默忽略，不能让它抛错影响页面渲染。 */
function enableShareMenu() {
    if (typeof wx === 'undefined' || typeof wx.showShareMenu !== 'function') {
        return;
    }
    try {
        wx.showShareMenu({
            menus: ENABLE_TIMELINE
                ? ['shareAppMessage', 'shareTimeline']
                : ['shareAppMessage'],
        });
    } catch (error) {
        // 老基础库 / 朋友圈单页模式：不支持就保持默认，不阻断页面
    }
}

/* 挂在 Page 顶层。必须 return 对象，返回 undefined 会被基础库静默忽略、按钮仍灰。 */
function shareAppMessage() {
    return {
        title: SHARE_TITLE,
        path: SHARE_PATH,
    };
}

/* 挂在 Page 顶层。朋友圈单页模式不支持自定义页面路径，只能给标题（和可选 query）。 */
function shareTimeline() {
    return {
        title: SHARE_TITLE,
    };
}

module.exports = {
    ENABLE_TIMELINE,
    SHARE_PATH,
    SHARE_TITLE,
    enableShareMenu,
    shareAppMessage,
    shareTimeline,
};
