const { ensureSeed } = require('./utils/category-store');
const recurringStore = require('./utils/recurring-store');
const format = require('./utils/format');

App({
    globalData: {
        appName: '简记',
        theme: 'light',
    },

    onLaunch() {
        // 首次启动写入默认分类，重复调用幂等
        ensureSeed();
        this.initTheme();
    },

    // 深色模式：跟随系统。读不到 theme（旧基础库）时保持 light
    initTheme() {
        try {
            const info = wx.getAppBaseInfo ? wx.getAppBaseInfo() : {};
            if (info && info.theme) {
                this.globalData.theme = info.theme;
            }
        } catch (error) {
            // 保持 light
        }
        if (wx.onThemeChange) {
            wx.onThemeChange(result => {
                const theme = result && result.theme === 'dark' ? 'dark' : 'light';
                if (theme === this.globalData.theme) {
                    return;
                }
                this.globalData.theme = theme;
                // 广播给栈内所有页面：根节点类切换后 CSS 变量整体换肤
                const pages = getCurrentPages() || [];
                pages.forEach(item => {
                    if (item && item.data && item.data.theme !== undefined && item.data.theme !== theme) {
                        item.setData({ theme });
                    }
                });
                // tabBar 是独立渲染层，取栈顶页面的 tabBar 实例单独同步
                const top = pages[pages.length - 1];
                if (top && typeof top.getTabBar === 'function') {
                    const tabBar = top.getTabBar();
                    if (tabBar) {
                        tabBar.setData({ theme });
                    }
                }
            });
        }
    },

    // 页面 onShow 用：取当前主题
    currentTheme() {
        return this.globalData.theme || 'light';
    },

    onShow() {
        // 每次回到前台补一次本月周期账；同月只生成一次，重复调用安全
        this.materializeRecurring();
    },

    materializeRecurring() {
        // 在途复用锁：快速切前后台时多次触发只并发跑一次，避免同月模板被重复生成
        if (this.materializePromise) {
            return this.materializePromise;
        }
        this.materializePromise = recurringStore.materialize(format.currentMonth()).then(result => {
            this.materializePromise = null;
            if (result.error || !result.data) {
                return;
            }
            if (result.data.created > 0) {
                wx.showToast({
                    title: '已自动记 ' + result.data.created + ' 笔周期账',
                    icon: 'none',
                    duration: 1600,
                });
            }
        }).catch(() => {
            this.materializePromise = null;
        });
        return this.materializePromise;
    },
});
