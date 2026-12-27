// 自定义 tabBar 选中态同步。
// Skyline 下 getTabBar 是回调式签名 this.getTabBar(cb)；WebView 回退时是同步返回实例。
// 两种签名都兼容，避免任一侧失效。

function syncTabBar(page, index) {
    if (!page || typeof page.getTabBar !== 'function') {
        return;
    }
    const apply = tabBar => {
        if (tabBar && typeof tabBar.setData === 'function') {
            tabBar.setData({ selected: index, theme: getApp().currentTheme() });
        }
    };
    try {
        const maybeInstance = page.getTabBar(apply);
        if (maybeInstance && typeof maybeInstance.setData === 'function') {
            apply(maybeInstance);
        }
    } catch (error) {
        // 忽略：拿到不到 tabBar 只是选中态不亮，不影响功能
    }
}

module.exports = {
    syncTabBar,
};
