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
