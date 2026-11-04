# Dockyard Implementation Plan

**Goal:** 可启动的 Mac 窗口，真实 Pi 文件浏览与传输、持久任务、备份恢复、设备监控。
**Architecture:** Electron + loopback Node API + CLI engines, SSH reuse existing keys.
**Spec:** design.md

## Tasks
- [x] 1. 文件引擎：测试临时目录真实复制、同名冲突、目标嵌套、核验、引号路径。实现 src/engine.js，tests/engine.test.js；运行 node --test tests/engine.test.js。
- [x] 2. 任务管理：测试执行后持久记录、重启 interrupted、失败与 retry，真实 rclone 执行；实现 src/tasks.js、src/store.js。
- [x] 3. 备份恢复：真实 restic init/backup/snapshots/restore；测试恢复内容并防止覆盖现有目录。
- [x] 4. Node API + Electron UI：认证与本地绑定、浏览路径、配置、任务 API，桌面隔离；浏览器交互测试上传流程与错误反馈。
- [x] 5. 实机验证：独立测试目录，Mac ↔ Pi、Pi 内部复制、监控、备份恢复，记录基线时间与局限。
- [x] 6. 桌面打包、说明和交付截图。核查导航链接，保存独立仓库提交，不 push。

测试先于对应执行逻辑，使用真实临时数据和引擎；不替代用户真实数据迁移。当前授权允许完成以上开发与可逆验证，不请求重复确认。
