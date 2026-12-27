// 自定义导航栏：Skyline 不支持原生导航栏，标题与胶囊避让都由组件自己算。

Component({
    options: {
        multipleSlots: true,
    },

    properties: {
        title: {
            type: String,
            value: '',
        },
        showBack: {
            type: Boolean,
            value: false,
        },
    },

    data: {
        statusBarHeight: 20,
        navBarHeight: 44,
        sideGap: 96,
    },

    lifetimes: {
        attached() {
            let windowInfo = {};
            try {
                windowInfo = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
            } catch (error) {
                windowInfo = {};
            }

            let menuRect = null;
            try {
                menuRect = wx.getMenuButtonBoundingClientRect();
            } catch (error) {
                menuRect = null;
            }

            const statusBarHeight = windowInfo.statusBarHeight || 20;
            let navBarHeight = 44;
            let sideGap = 96;

            if (menuRect && menuRect.height > 0 && menuRect.top > 0) {
                navBarHeight = (menuRect.top - statusBarHeight) * 2 + menuRect.height;
                sideGap = (windowInfo.windowWidth || 375) - menuRect.left + 12;
            }

            this.setData({ statusBarHeight, navBarHeight, sideGap });
        },
    },

    methods: {
        handleBack() {
            const pages = getCurrentPages();
            if (pages.length > 1) {
                wx.navigateBack({ delta: 1 });
                return;
            }
            wx.switchTab({ url: '/pages/home/home' });
        },
    },
});
