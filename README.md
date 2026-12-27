# 简记记账项目

这是课程作业“个人标志性作品”的源码和交付材料。

## 项目内容

- `简记记账小程序_交付整理_20261227/ledger-mp/`：原生微信小程序源码。
- `作业材料/`：迭代记录、AI 使用说明、完成度对照表和自动化测试原始输出。

## 当前进度

第一轮已完成仓库基线整理，并修复备份快照遗漏账户余额基准的问题。Android APK 迁移仍在进行中。

## 小程序运行

使用微信开发者工具打开 `简记记账小程序_交付整理_20261227/ledger-mp/`，项目配置中的 appid 和渲染器设置以本地文件为准。

## 测试

在 `ledger-mp` 目录运行：

```bash
node tests/verify.js
node tests/e2e-all.js
node tests/page-flow.js
node tests/goal-check.js
node tests/account-bill-backup-check.js
node tests/check-static.js
```

测试结果和失败项记录在 `作业材料/测试记录/汇总.md`。
