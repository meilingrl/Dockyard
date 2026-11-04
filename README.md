# Dockyard

在一个 Mac 窗口中浏览电脑和树莓派文件、复制并核验目录、创建和恢复版本备份，以及查看树莓派进程和资源占用。

## 使用

打开本次交付的 `Dockyard.app`。已配置当前树莓派地址 `192.168.2.16`，使用现有 `piadmin` SSH 密钥和已验证主机记录。macOS 首次访问局域网需允许 Dockyard；若未弹出提示，在“系统设置 → 隐私与安全性 → 本地网络”添加并开启此应用。更换设备时在设置修改；首次主机信任仍需先用系统 SSH 建立。

- 文件：两侧可选本机/树莓派，输入绝对路径，或双击文件夹进入。传输按钮复制**当前源目录内的内容**到目标目录，不在目标下再套一层源目录名。不同内容的同名文件报告冲突，不覆盖。
- 任务：查看执行状态、日志、失败及核验结果。停止后可继续；已完成文件由 rclone 判断复用，不承诺所有后端支持大文件字节级续传。
- 树莓派内部复制由远端独立进程执行。退出 Mac 后任务继续，再开客户端后用“继续/重试”重新查看原任务。
- 备份：在设置填写 restic 仓库与密码。例 `sftp:piadmin@192.168.2.16:/srv/pi5-data/backups/dockyard`。新仓库先初始化，然后备份本机目录。恢复到不存在的新目录，保留快照的完整路径结构。
- 应用：显示系统服务和日志，添加已有 HTTP/HTTPS 应用入口，在浏览器打开。
- 总览：读取 Glances 真实监控。远端 Glances 绑定 loopback，经 SSH 访问，不开放局域网监控端口。首次查看时启动项目自己的实例。

配置和任务保存在 Electron `userData/state`，通常为 `~/Library/Application Support/Dockyard/state`；备份密码在权限 0600 的本机配置文件中，请独立保存密码以便换机恢复。不会上传到第三方。

## 开发

Node.js 22+，Mac ARM64。运行引擎 rclone 1.75.2、restic 0.19.1。Electron 与测试依赖由 lockfile 锁定。

```sh
npm ci
npm start
npm test
npm run test:ui
node tests/desktop.mjs
```

`npm run serve` 可在浏览器运行，默认 `127.0.0.1:47831`。只绑定本机，API 使用每次启动随机生成的 token 并检查 Host/Origin。单机任务串行执行；第二个任务需等当前任务完成。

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

这是个人使用的首轮可运行版本。已实现按目录复制、内容核验、任务持久化、人工重试、手动版本备份/恢复和监控。尚未实现文件逐项多选、文件预览、定时备份、完整元数据迁移、Windows 客户端、远程桌面、外网自动组网和系统服务启停。不会自动删除迁移源文件。完整字节核验增加一次读取；文件内容正确不代表所有 ACL/xattr 等平台属性都已保留。

工作目录 `work/` 包含验证数据、依赖下载和本地测试状态，目前保留用于复查；不得误当用户正式备份或自动清理。
