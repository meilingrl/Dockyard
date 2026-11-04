"""Detached rclone jobs; status and process identity live on the executing host."""
import json, os, re, signal, subprocess, sys, time
from pathlib import Path


def save(file, value):
    temp = str(file) + '.tmp'
    with open(temp, 'w') as f:
        json.dump(value, f)
    os.replace(temp, file)


def identity(pid):
    if not isinstance(pid, int) or pid <= 1:
        return None
    try:
        proc = Path('/proc') / str(pid)
        if Path('/proc').exists():
            command = (proc / 'cmdline').read_bytes().split(b'\0')
            start = (proc / 'stat').read_text().rsplit(')', 1)[1].split()[19]
            boot = Path('/proc/sys/kernel/random/boot_id').read_text().strip()
            return {'start':start, 'boot':boot, 'command':[x.decode() for x in command if x]}
        # Used by local macOS worker tests; deployment runs Linux /proc checks.
        output = subprocess.check_output(['ps','-p',str(pid),'-o','lstart=','-o','command='], text=True).strip()
        if not output:
            return None
        return {'description':output}
    except (OSError, subprocess.CalledProcessError):
        return None


def live(state):
    current = identity(state.get('pid'))
    return bool(current and state.get('identity') and current == state['identity'])


mode, root, binary = sys.argv[1:4]
root = Path(root)
(root / 'jobs').mkdir(parents=True, exist_ok=True)
if mode == 'launch':
    spec = json.load(sys.stdin)
    if not re.fullmatch(r'[a-zA-Z0-9-]+', spec['id']):
        raise ValueError('Invalid job id')
    source, target = map(os.path.realpath, (spec['source'], spec['destination']))
    if os.path.commonpath([source, target]) in (source, target):
        raise ValueError('Overlapping paths')
    if not os.path.isdir(source):
        raise ValueError('Source must be a directory')
    spec['source'], spec['destination'] = source, target
    job = root / 'jobs' / spec['id']
    status_file = Path(str(job) + '.status.json')
    if status_file.exists():
        previous = json.loads(status_file.read_text())
        if previous.get('status') in ('running','verifying') and live(previous):
            print(json.dumps(previous)); sys.exit(0)
        if previous.get('status') == 'completed':
            print(json.dumps(previous)); sys.exit(0)
    Path(str(job) + '.cancel').unlink(missing_ok=True)
    save(str(job) + '.json', spec)
    save(status_file, {'status':'queued','id':spec['id'],'queuedAt':time.time()})
    with open(str(job) + '.log', 'a') as log:
        p = subprocess.Popen([sys.executable, __file__, 'run', str(root), binary, spec['id']], stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True)
    print(json.dumps({'id':spec['id'],'pid':p.pid}))
elif mode in ('status','cancel'):
    id = sys.argv[4]
    if not re.fullmatch(r'[a-zA-Z0-9-]+', id):
        raise ValueError('Invalid job id')
    status_file = root / 'jobs' / (id + '.status.json')
    state = json.loads(status_file.read_text())
    if mode == 'cancel' and state.get('status') in ('queued','running','verifying'):
        (root / 'jobs' / (id + '.cancel')).touch()
        if state.get('status') == 'queued':
            state['status'] = 'stopped'; save(status_file, state)
    if state.get('status') in ('running','verifying'):
        if live(state):
            if mode == 'cancel':
                os.kill(state['pid'], signal.SIGTERM)
                for attempt in range(80):
                    time.sleep(.1)
                    state = json.loads(status_file.read_text())
                    if state.get('status') not in ('running','verifying'): break
                    if not live(state):
                        state['status'] = 'stopped'; save(status_file, state); break
                else: raise RuntimeError('任务尚未确认停止，请重新查看状态')
        else:
            state['status'] = 'interrupted'
            state['error'] = '执行进程已退出或设备重启，可以继续任务'
            save(status_file, state)
    elif state.get('status') == 'queued' and time.time() - state.get('queuedAt',0) > 10:
        state['status'] = 'interrupted'
        state['error'] = '执行进程未能启动，可以重试'
        save(status_file, state)
    print(json.dumps(state))
elif mode == 'run':
    id = sys.argv[4]
    job = root / 'jobs' / id
    spec = json.loads(Path(str(job) + '.json').read_text())
    status_file = Path(str(job) + '.status.json')
    state = {'id':id,'status':'running','pid':os.getpid(),'identity':identity(os.getpid()),'startedAt':time.time(),'logs':[]}
    child = None
    def stop(signum, frame):
        if child and child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=5)
            except subprocess.TimeoutExpired:
                child.kill(); child.wait()
        state['status'] = 'stopped'; save(status_file, state); sys.exit(0)
    signal.signal(signal.SIGTERM, stop)
    if Path(str(job) + '.cancel').exists(): stop(None, None)
    save(status_file, state)
    try:
        for phase, args in [('running',['copy',spec['source'],spec['destination'],'--immutable','--checksum','--links','--create-empty-src-dirs','--transfers','2','--retries','2','--stats','1s','--stats-log-level','NOTICE','--use-json-log']),('verifying',['check',spec['source'],spec['destination'],'--download','--one-way','--links','--checkers','2','--use-json-log'])]:
            if Path(str(job) + '.cancel').exists(): stop(None, None)
            state['status'] = phase; save(status_file, state)
            child = subprocess.Popen([binary] + args, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
            for line in child.stderr:
                try:
                    record = json.loads(line)
                    if 'stats' in record:
                        state['progress'] = record['stats']
                    elif record.get('level') in ('error','warning'):
                        state['logs'] = (state['logs'] + [record.get('msg',line)])[-30:]
                except ValueError:
                    state['logs'] = (state['logs'] + [line.strip()])[-30:]
                save(status_file, state)
            if child.wait() != 0:
                raise RuntimeError('\n'.join(state['logs']) or 'rclone failed')
        state['status'] = 'completed'; state['verified'] = True
    except Exception as e:
        state['status'] = 'failed'; state['error'] = str(e)
    state['endedAt'] = time.time(); save(status_file, state)
