# 简记记账 Android 作业

第一轮已经生成可安装 APK：本机 `交付/第一轮/简记-第一轮.apk`。版本 0.1.0，包名 com.yyex.jianji，最低 Android 7.0（API 24）。这是课程预览用 debug 签名安装包。当前云端每次构建可能生成不同调试签名，尚不保证版本间覆盖升级；后续需固定签名并提升 versionCode，或先导出数据再迁移。

本轮功能：新增收入/支出、账户选择、按月明细、编辑、删除确认、月度分类统计、本地保存、Android 返回键。首装无演示账单。原小程序的预算、目标、导入导出等尚未迁移到 Android 界面。

## 运行与构建

双击 `预览第一轮.cmd`，或在根目录使用 Node.js 24+：

```bash
npm ci
npm run build
npm test
npm run preview
```

浏览器地址 http://127.0.0.1:4174。原生构建需 Java 21、Android SDK 36：运行 `npm run android:sync` 后在 android 目录执行 `gradlew.bat assembleDebug`；也可使用本仓库 GitHub Actions 的 Build Android APK 工作流。工作流产出 APK 和 Android 模拟器验证证据。

## 代码和证据

- `mobile-web/`：移动界面与 wx 存储适配器。
- `scripts/build-web.cjs`：将原小程序的 8 个模块打包，复用记账校验、整数分金额、CRUD 和汇总逻辑。
- `android/`：Capacitor 8.7.2 Android 工程；`capacitor.config.json`：应用配置。
- `简记记账小程序_交付整理_20261227/ledger-mp/`：原微信小程序，保留完整源码与原测试。
- `tests/`：共享核心测试和浏览器检查脚本；`scripts/android-smoke.cjs`：APK 安装/运行测试。
- `作业材料/`：真实迭代记录、AI 使用说明、测试输出、截图、完成度对照表。

验证结果：共享核心及存储 8 项通过；浏览器 16 项通过；Android API 35 模拟器 12 项通过，包括安装、收入/支出、编辑/删除、返回键和强制停止后重启。用户实体手机仍待验收。原小程序两项历史日期断言失败保留在测试汇总中。

本轮构建：https://github.com/yyex-1/money/actions/runs/52210955483，源码 `293c0ec`。APK 3.90 MB。完整 SHA-256 见 `作业材料/测试记录/android-apk-2026-12-27.json`。APK 在本机交付目录和 Actions 构建产物中，Git 仓库保存可重建源码，不提交安装包二进制。
