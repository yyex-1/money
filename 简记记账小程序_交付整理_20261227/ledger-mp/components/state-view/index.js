// 三态视图：loading / empty / error（error 带重试）
// 页面只传 state，文案可按需覆盖。

Component({
    properties: {
        state: {
            type: String,
            value: 'loading',
        },
        title: {
            type: String,
            value: '',
        },
        desc: {
            type: String,
            value: '',
        },
        actionText: {
            type: String,
            value: '重试',
        },
        // empty 态默认不给按钮，个别页面需要引导用户动手时打开
        showAction: {
            type: Boolean,
            value: false,
        },
    },

    methods: {
        handleAction() {
            this.triggerEvent('action');
        },
    },
});
