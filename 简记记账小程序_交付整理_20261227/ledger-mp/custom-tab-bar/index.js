// 自定义 tabBar：三个 tab + 中间凸起的「记一笔」入口。
// Skyline 适配：根节点 position:absolute + pointer-events:auto（官方要求）。

Component({
    data: {
        theme: 'light',
        selected: 0,
    },

    methods: {
        handleTab(event) {
            const index = Number(event.currentTarget.dataset.index);
            if (index === this.data.selected) {
                return;
            }
            const urls = [
                '/pages/home/home',
                '/pages/stats/stats',
                '/pages/mine/mine',
            ];
            if (!urls[index]) {
                return;
            }
            wx.switchTab({
                url: urls[index],
                success: () => {
                    this.setData({ selected: index });
                },
            });
        },

        handleAdd() {
            wx.navigateTo({ url: '/pages/add/add' });
        },
    },
});
