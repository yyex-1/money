# 简记 Android 第一轮核心网页

这是第一轮迁移的可运行核心版本，用于验证 Android 外壳之前的移动界面和本地数据主线：

`新增收入/支出 → 查看明细 → 统计 → 刷新页面后数据仍在`

当前版本不依赖构建工具，直接打开 `index.html` 即可运行，也可以在本目录启动静态服务器：

```bash
python -m http.server 4173
```

然后访问 `http://localhost:4173`。数据保存在浏览器 `localStorage` 中。

下一步将用 Android WebView/Capacitor 外壳打包为 APK；微信专属的分享、云备份和原生小程序接口暂不在这一轮迁移。
