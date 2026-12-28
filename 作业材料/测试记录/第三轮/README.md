# 第三轮测试证据

- `before-report.json`：第二轮基线上，误离开丢输入与超大文件留下旧候选两项真实复现。
- `core-tests.txt`：17 项核心及存储测试。
- `round2-regression-browser.json`：第二轮 31 项浏览器主线回归。
- `browser-report.json`：第三轮 25 项隔离浏览器新增检查，文件插件失败/取消明确为模拟。
- `android-report.json`、`android-upgrade-report.json` 和第三轮 CI 日志：API 35 Android 模拟器 37 项通过，含文件选择器、实体 Android 返回键/输入、超大文件清理和同签名版本 2 → 3 安装后八个数据键逐字节一致。
- `apk-verification.json`、`BUILD.txt`、`SIGNING.txt`：构建来源、SHA256 和 APK 签名校验。
- `截图/第三轮/Android模拟器/`：最终 APK 和升级过程实际系统截屏。

模拟器不等于用户实体手机。用户此前上传的 18 秒视频仅提供第一轮部分界面显示证据；第三轮最终 APK 尚待本人真机检查与口述演示。
