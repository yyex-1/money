# 简记 Android 第一轮界面

这是 Android 应用加载的本地页面，包含新增收入/支出、明细、编辑/删除、按月统计和本地持久化。页面直接调用原小程序的 record-store、category-store、ledger、format、constants。同步 wx 存储在浏览器适配至 localStorage；Android 则通过 LedgerStoragePlugin 适配至应用私有 SharedPreferences，等待 commit 落盘后才返回保存成功。

从仓库根目录运行，不能直接双击本目录的 index.html：

```bash
npm ci
npm run build
npm test
npm run preview
```

浏览器访问 `http://127.0.0.1:4174`。也可双击根目录的 `预览第一轮.cmd`。构建脚本将原项目 8 个模块及移动界面输出到 dist。浏览器预览和 APK 的数据各自独立。

Android 构建使用根目录 capacitor.config.json 和 android 工程。`npm run android:sync` 更新原生工程中的本地页面；GitHub Actions 负责生成 APK 和模拟器检查，配置见 `.github/workflows/android-apk.yml`。

首装没有演示账单。截图里的账单来自自动化测试输入，不会内置进 APK。微信专属接口及预算、目标、导入导出等尚未接入 Android 第一轮界面，原小程序源码仍完整保留。
