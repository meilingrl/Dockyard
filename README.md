# Dockyard

Dockyard 意为“船坞”，用文件在设备间转运、停靠和维护的意象命名。

在一个 Mac 窗口中浏览电脑和树莓派文件、选中文件与目录复制粘贴并核验、创建和恢复版本备份，以及查看树莓派进程和资源占用。

## 使用

打开本次交付的 `Dockyard.app`。已配置当前树莓派地址 `192.168.2.16`，使用现有 `piadmin` SSH 密钥和已验证主机记录。macOS 首次访问局域网需允许 Dockyard；若未弹出提示，在“系统设置 → 隐私与安全性 → 本地网络”添加并开启此应用。更换设备时在设置修改；首次主机信任仍需先用系统 SSH 建立。

- 文件：标签页切换 Mac / Pi5，输入绝对路径，或双击文件夹进入。选中文件/文件夹后 ⌘C，到目标目录 ⌘V；复制对象本身，文件夹保留外层名称。⌘/Ctrl 多选，Shift 范围选择；支持右键、重命名、建目录、排序、当前目录筛选、列表/图标视图和属性。相同内容复用后核验，不同内容的同名文件报冲突、不覆盖。
- 任务：连续提交进入持久串行队列，等待任务可取消；执行中停止须等执行器确认。查看逐项目核验结果与部分成功记录；退出后排队任务在下次启动继续，中断的本机任务需手动继续。已完成文件由 rclone 判断复用并重新核验，不承诺所有后端支持大文件字节级续传。旧远端独立任务状态不确定时先查询，未确认前暂停队列。
- 新建 Pi→Pi 选中复制使用协议 v2 worker 在 Pi 独立执行，Mac 退出仅断开观察；重开后自动查询原任务，支持确认后停止。必须先更新 Pi worker（当前 Pi 已于 2026-11-12 部署 v2），版本不兼容会明确失败。已有旧 selected-copy 保留本机执行归属；Mac↔Pi 仍需要 Mac 运行。
- 备份：在设置填写 restic 仓库与密码。例 `sftp:piadmin@192.168.2.16:/srv/pi5-data/backups/dockyard`。新仓库先初始化，然后备份本机目录。恢复到不存在的新目录，保留快照的完整路径结构。
- 应用：显示系统服务和日志，添加已有 HTTP/HTTPS 应用入口，在浏览器打开。
- 总览：可搜索/排序的进程表、可调整列宽、进程详情、暂停及 5/10/30 秒采样；曲线只显示本次实际采样。读取 Glances 真实监控。远端 Glances 绑定 loopback，经 SSH 访问，不开放局域网监控端口。首次查看时启动项目自己的实例。

配置和任务保存在 Electron `userData/state`，通常为 `~/Library/Application Support/Dockyard/state`；备份密码在权限 0600 的本机配置文件中，请独立保存密码以便换机恢复。不会上传到第三方。

## 仓库管理

远程仓库：[meilingrl/Dockyard](https://github.com/meilingrl/Dockyard)（私有）。`main` 保存当前可用基线，功能开发在独立分支进行；现有 `feat/desktop-foundation` 保留首轮开发历史。

`node_modules/`、`dist/`、`work/` 和引擎二进制不纳入 Git；真实配置及备份密码保存在应用数据目录。克隆后按下方开发及打包步骤准备依赖。

## 后续开发

新会话先读 [项目交接](docs/handoff.md)，定位当前功能分支、版本兼容和未完成验收。

[任务与依赖路线](docs/roadmap.md) 是当前开发入口；[代理协作规则](AGENTS.md) 约定主代理集成、子代理分块实现；[上游参考](docs/upstream-reference.md) 提供已核对的源码与接口入口。优先完成实际任务与错误恢复，用生成的隔离文件验收，不要求用户提供个人文件试错。

## 开发

Node.js 22+，Mac ARM64；重命名需要本机/远端 Python 3。运行引擎 rclone 1.75.2、restic 0.19.1。Electron 与测试依赖由 lockfile 锁定。

```sh
npm ci
npm start
npm test
npm run test:ui
node tests/desktop.mjs
```

`npm run serve` 可在浏览器运行，默认 `127.0.0.1:47831`。只绑定本机，API 使用每次启动随机生成的 token 并检查 Host/Origin。任务串行执行，后续提交持久排队。任务执行与迁移兼容见 [执行契约](docs/task-execution-contract.md)。

CLI 引擎查找顺序：`DOCKYARD_RCLONE` / `DOCKYARD_RESTIC` → 项目 tools → Homebrew → PATH。打包版本包含引擎；源码仓库不提交二进制。引擎许可证见 `tools/licenses/`。

```sh
HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_CLEANUP=1 brew install rclone restic
cp /opt/homebrew/bin/rclone tools/rclone
cp /opt/homebrew/bin/restic tools/restic
npm run package
npm run test:release
```

打包流程包含局域网用途声明与本地 ad-hoc 签名；尚未进行 Apple Developer ID 签名或公证。发布验收还需从 Finder 正常启动并验证树莓派连接，不能只用终端启动测试代替。

树莓派准备见 [部署说明](docs/deployment.md)。本轮实机验证与已知范围见 [交付记录](docs/delivery.md)。

## 当前范围

当前安装交付仍为 0.2 文件工作台预览；本分支在其基础上实现 A0–A3 队列、远端执行与任务反馈，验收和发布状态以 [交付记录](docs/delivery.md) 为准。界面参考 Files 的实际窗口结构。已实现选中项目复制粘贴、多选、重命名和内容核验、任务持久化、人工重试、手动版本备份/恢复和监控。尚未实现 Finder 剪贴板互通、内容缩略图/预览、文件删除/剪切移动、覆盖替换、完整可展开目录树、定时备份、完整元数据迁移、Windows 客户端、远程桌面、外网自动组网和系统服务启停。批量复制不是事务：后续项目失败时先前已成功复制的项目保留。本分支一次执行一个任务，其余排队；每次重试保留上次尝试记录。存储写入失败会暂停调度并提示错误，不能将内存状态当作已落盘。旧远端任务缺失原连接，或执行器在登记子进程的交接窗口遭硬杀，状态无法确认时会保持待确认并阻塞队列；仍无补绑原连接或自动处理该硬杀窗口的入口。普通重连已自动观察，协议 v2 确认缺失会封存该执行 ID，避免迟到请求再启动。备份仓库或密码变化后旧备份任务需重新创建；中断恢复须重新选择不存在的新目录。不会自动删除迁移源文件。完整字节核验增加一次读取；文件内容正确不代表所有 ACL/xattr 等平台属性都已保留。

工作目录 `work/` 包含验证数据、依赖下载和本地测试状态，目前保留用于复查；不得误当用户正式备份或自动清理。
