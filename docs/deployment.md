# 当前树莓派部署

本轮主机：piadmin@192.168.2.16，Linux aarch64。部署目录 `/srv/pi5-data/private/dockyard-runtime`。没有改系统 SSH、代理、防火墙、磁盘挂载或现有服务。

- `rclone`：官方 v1.75.2 linux-arm64，下载 zip 后对照官方 SHA256SUMS 验证。
- `worker.py`：独立目录复制任务与状态；任务数据在 jobs/。
- `venv/`：独立 Python 3.11 环境，Glances 4.5.8 及 Web 依赖。
- `monitor.py`：读取/按需启动 Glances，仅监听 127.0.0.1:61208。glances.pid/glances.log 记录该实例。
- `wheels/`：安装用依赖副本，已不需要运行时使用，暂保留以便重建；不自动删除。

Mac 下载 ARM64 manylinux wheel 后通过 scp 传输，避免 Pi 在线下载超时。重建：

```sh
python3 -m venv /srv/pi5-data/private/dockyard-runtime/venv
/srv/pi5-data/private/dockyard-runtime/venv/bin/pip install --no-index --find-links=/srv/pi5-data/private/dockyard-runtime/wheels 'glances[web]==4.5.8'
```

复制本仓库 tools/worker.py 和 tools/monitor.py 到该目录。远端二进制路径和运行目录目前是此个人原型的固定配置，不是任意 Linux 主机安装器。

Glances 在首次连接监控时启动，退出客户端后仍保留；Pi 重启后下次连接再启动。远端复制不依赖 Mac 常驻，但 Pi 自身重启后需要客户端选择继续任务。使用系统启动身份与进程启动时间核验任务，避免误杀复用 PID。

验证文件在 `/srv/pi5-data/private/dockyard-validation/`，全部由本轮生成，目前保留用于复查，非正式用户备份。未复制或删除既有用户文档。


## 协议 v2 更新待执行（2026-11-05）

用户确认当前 Mac 不在 Pi 局域网，本批没有部署任何远端文件；上方是既有部署记录。A2 客户端对新 Pi→Pi 选中任务要求 worker 协议 v2，不会默默退回旧目录内容语义。

设备可达后的步骤：先查询现有任务和进程，等待运行任务结束；把现有 worker.py 与哈希保存为带日期的回退副本，再原子安装本分支 worker.py。用 `python3 worker.py protocol <runtime> <runtime>/rclone` 确认 protocolVersion=2，然后仅在 dockyard-validation 的新隔离目录验证混合选中复制、退出客户端后继续、重连核验、请求停止、并发重放和旧任务兼容。不要改变 SSH、路由、防火墙或用户服务。旧客户端仍使用兼容目录任务接口；回退前须确保无 v2 执行存活，保留全部 jobs 记录。

需要验证 Linux /proc 的进程身份与真实断连行为；本机 Python/rclone 通过不代替这一步。执行器在子进程身份登记窗口遭硬杀时会保留 unknown 阻塞队列，需要核查执行进程与目标后人工处理，不自动删除记录绕过。

## 协议 v2 已部署（2026-11-12）

Mac 与 Pi 同在 Wi-Fi 局域网（Mac 192.168.2.7，en0 直连 192.168.2.16）；未改 Clash TUN、PF、SSH 或路由。部署前确认 jobs/ 两个旧任务均 completed、无 worker/rclone 进程。仅替换 runtime 下 `worker.py`：旧 v1 保存为 `worker.py.v1-backup-20261112`（sha256 `85b13d0a…583a`，校验文件 `worker.py.v1-backup-20261112.sha256`）；新文件经 sha256 `443d9de6…5079` 核对后原子 mv 安装，`worker.py protocol` 返回 `{"protocolVersion": 2}`。rclone、venv、Glances、monitor.py 未动。

回退：确认没有 v2 执行仍在运行后，`cp -p worker.py.v1-backup-20261112 worker.py` 并核对哈希；保留 jobs/ 全部记录。v2 状态查询会为被查询任务创建空 `.lock` 文件（含旧任务），属正常行为。
