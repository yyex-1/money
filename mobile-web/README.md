# 简记 Android 第二轮界面

这是 Android 应用加载的本地页面。在第一轮收支、明细、编辑/删除、统计和本地持久化基础上，第二轮增加账户余额/校准、当月预算和备份文件导出/恢复。复用原小程序 record-store、category-store、ledger、budget-store、account-baseline 等 9 个业务模块，加上 4 个移动端入口/适配模块，共 13 个打包输入模块。同步 wx 存储在浏览器适配至 localStorage；Android 通过 LedgerStoragePlugin 适配至应用私有 SharedPreferences，等待 commit 落盘后才返回保存成功。

从仓库根目录运行，不能直接双击本目录的 index.html：

```bash
npm ci
npm run build
npm test
npm run preview
```

浏览器访问 `http://127.0.0.1:4174`。根目录预览脚本会预览当前工作区版本。构建脚本将模块及移动界面输出到 dist。浏览器预览和 APK 的数据各自独立，可用备份文件手动迁移。

Android 构建使用根目录 capacitor.config.json 和 android 工程。`npm run android:sync` 更新原生工程中的本地页面；GitHub Actions 负责生成 APK 和模拟器检查，配置见 `.github/workflows/android-apk.yml`。

首装没有演示账单。截图里的账单来自自动化测试输入，不会内置进 APK。备份沿用原小程序八键版本 1 格式，最多 2 MB；恢复覆盖前需预览确认，自动保留一份本机恢复前快照。Android 文件功能使用系统文档选择器，未申请存储全盘权限。微信专属接口、账单 CSV 导入、目标、周期和分类预算设置 UI 尚未接入，原源码仍保留。
