"""Detached rclone jobs; status and process identity live on the executing host."""
import json, os, re, signal, subprocess, sys, time, fcntl, tempfile
from pathlib import Path


def save(file, value):
    fd, temp = tempfile.mkstemp(prefix=Path(file).name, dir=Path(file).parent)
    try:
        with os.fdopen(fd, 'w') as f:
            json.dump(value, f); f.flush(); os.fsync(f.fileno())
        os.replace(temp, file)
        directory = os.open(str(Path(file).parent), os.O_RDONLY)
        try: os.fsync(directory)
        finally: os.close(directory)
    finally:
        if os.path.exists(temp): os.unlink(temp)


def identity(pid):
    if not isinstance(pid, int) or pid <= 1:
        return None
    try:
        proc = Path('/proc') / str(pid)
        if Path('/proc').exists():
            command = (proc / 'cmdline').read_bytes().split(b'\0')
            fields = (proc / 'stat').read_text().rsplit(')', 1)[1].split()
            if fields[0] == 'Z': return None
            start = fields[19]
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


PROTOCOL = 2
mode, root, binary = sys.argv[1:4]
root = Path(root)
(root / 'jobs').mkdir(parents=True, exist_ok=True)
if mode == 'protocol':
    print(json.dumps({'protocolVersion': PROTOCOL})); sys.exit(0)
spec = json.load(sys.stdin) if mode == 'launch' else None
id = spec['id'] if spec else sys.argv[4]
if not re.fullmatch(r'[a-zA-Z0-9-]+', id): raise ValueError('Invalid job id')
job = root / 'jobs' / id
status_file = Path(str(job) + '.status.json')
lock = open(str(job) + '.lock', 'a')
fcntl.flock(lock, fcntl.LOCK_EX)
def read(): return json.loads(status_file.read_text())
def emit(state): print(json.dumps(state))
def child_live(state):
    return live({'pid':state.get('childPid'), 'identity':state.get('childIdentity')})
if mode == 'launch':
    if spec.get('protocolVersion') not in (None, PROTOCOL): raise ValueError('PROTOCOL_MISMATCH')
    previous = read() if status_file.exists() else None
    if previous and (previous.get('protocolVersion') == PROTOCOL or previous.get('status') == 'completed' or live(previous)):
        stored = Path(str(job) + '.json')
        if previous.get('protocolVersion') == PROTOCOL and stored.exists() and json.loads(stored.read_text()) != spec:
            raise ValueError('EXECUTION_ID_CONFLICT')
        emit(previous); sys.exit(0)
    Path(str(job) + '.cancel').unlink(missing_ok=True)
    save(str(job) + '.json', spec)
    state = {'status':'queued','id':id,'queuedAt':time.time(),'protocolVersion':PROTOCOL}
    save(status_file, state)
    with open(str(job) + '.log', 'a') as log:
        p = subprocess.Popen([sys.executable, __file__, 'run', str(root), binary, id], stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True)
    state.update(pid=p.pid, identity=identity(p.pid)); save(status_file, state)
    emit(state)
elif mode in ('status','cancel'):
    if not status_file.exists():
        # Seal absence so an already delayed launch cannot start this execution
        # after the client has accepted absence and created a new attempt.
        state={'id':id,'protocolVersion':PROTOCOL,'status':'absent'}
        save(status_file,state); emit(state); sys.exit(0)
    state = read()
    if mode == 'cancel' and state.get('status') in ('queued','running','verifying','cancelling','unknown'):
        Path(str(job) + '.cancel').touch()
        if live(state): os.kill(state['pid'], signal.SIGTERM)
        elif child_live(state): os.kill(state['childPid'], signal.SIGTERM)
        elif state.get('status') == 'queued':
            state['status']='stopped'; save(status_file,state)
    if mode == 'status' and not live(state):
        # A worker may publish its terminal record while ps/proc is queried.
        # Re-read after observing its exit, never overwrite that final result.
        state = read()
        if state.get('status') in ('queued','running','verifying','cancelling','unknown') and not live(state):
            if state.get('launchingChild'):
                state.update(status='unknown',error='执行器在子进程启动交接期间退出，无法确认传输已结束'); save(status_file,state)
            elif state.get('status') == 'queued' and time.time()-state.get('queuedAt',0)<10:
                pass
            elif not child_live(state):
                state = read()
                if state.get('status') not in ('completed','failed','stopped','interrupted'):
                    for item in state.get('itemResults',[]):
                        if item['status']=='running': item.update(status='failed',error='执行进程已退出；目标可能已有部分内容',errorCode='INTERRUPTED',errorPath=item['target']['path'])
                    state.update(status='interrupted',error='执行进程已退出或设备重启'); save(status_file,state)
            else:
                state.update(status='unknown',error='执行器退出，但传输子进程仍存在'); save(status_file,state)
    fcntl.flock(lock, fcntl.LOCK_UN)
    if mode == 'cancel':
        for attempt in range(80):
            state=read()
            if state['status'] in ('completed','failed','stopped','interrupted'): break
            if not live(state) and not child_live(state) and not state.get('launchingChild'):
                state=read()
                if state['status'] not in ('completed','failed','stopped','interrupted'):
                    for item in state.get('itemResults',[]):
                        if item['status']=='running': item.update(status='failed',error='执行已停止；目标可能已有部分内容',errorCode='STOPPED',errorPath=item['target']['path'])
                    state['status']='stopped'; save(status_file,state)
                break
            time.sleep(.1)
    state['protocolVersion']=PROTOCOL
    emit(state)
elif mode == 'run':
    runlock = open(str(job)+'.run.lock','a')
    try: fcntl.flock(runlock,fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError: sys.exit(0)
    spec = json.loads(Path(str(job) + '.json').read_text())
    previous = read() if status_file.exists() else {}
    if previous.get('status') in ('completed','failed','stopped','interrupted'): sys.exit(0)
    state = {'id':id,'protocolVersion':PROTOCOL,'status':'running','pid':os.getpid(),'identity':identity(os.getpid()),'startedAt':time.time(),'logs':[]}
    child = None
    def stop(signum, frame):
        if child and child.poll() is None:
            child.terminate()
            try: child.wait(timeout=5)
            except subprocess.TimeoutExpired: child.kill(); child.wait()
        for item in state.get('itemResults',[]):
            if item['status']=='running': item.update(status='failed',error='执行已停止；目标可能已有部分内容',errorCode='STOPPED',errorPath=item['target']['path'])
        state.update(status='stopped', endedAt=time.time()); save(status_file, state); sys.exit(0)
    signal.signal(signal.SIGTERM, stop)
    if Path(str(job) + '.cancel').exists(): stop(None, None)
    save(status_file, state)
    fcntl.flock(lock, fcntl.LOCK_UN)
    def execute(args, phase, input=None):
        global child
        if Path(str(job)+'.cancel').exists(): stop(None,None)
        state['status']=phase; state['launchingChild']=True; save(status_file,state)
        signal.pthread_sigmask(signal.SIG_BLOCK, {signal.SIGTERM})
        child=subprocess.Popen([binary]+args, preexec_fn=lambda: signal.pthread_sigmask(signal.SIG_UNBLOCK, {signal.SIGTERM}), stdin=subprocess.PIPE if input is not None else subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE,text=True)
        state.update(childPid=child.pid,childIdentity=identity(child.pid),launchingChild=False)
        try: save(status_file,state)
        finally: signal.pthread_sigmask(signal.SIG_UNBLOCK, {signal.SIGTERM})
        if input is not None: child.stdin.write(input); child.stdin.close()
        for line in child.stderr:
            try:
                record=json.loads(line)
                if 'stats' in record: state['progress']={**state.get('progress',{}),**record['stats']}
                elif record.get('level') in ('error','warning'): state['logs']=(state['logs']+[record.get('msg',line)])[-30:]
            except ValueError: state['logs']=(state['logs']+[line.strip()])[-30:]
            save(status_file,state)
        if child.wait()!=0: raise RuntimeError('\n'.join(state['logs']) or 'rclone failed')
    try:
        if spec.get('kind') == 'selected-copy':
            sources=spec['sources']; destination=spec['destination']
            if spec.get('protocolVersion') != PROTOCOL or destination['device']!='pi' or not 1<=len(sources)<=1000: raise ValueError('Invalid selected-copy specification')
            dest=destination['path']
            if not os.path.isabs(dest) or os.path.islink(dest) or not os.path.isdir(dest): raise ValueError('目标必须是实际目录')
            names=set(); items=[]
            for i,source in enumerate(sources):
                name=os.path.basename(os.path.normpath(source['path']))
                if source['device']!='pi' or not os.path.isabs(source['path']) or not name or name in names or any(ord(c)<32 or ord(c)==127 for c in name): raise ValueError('无效或重名的选择项目')
                names.add(name)
                items.append({'index':i,'source':source,'target':{'device':'pi','path':os.path.join(dest,name)},'status':'not-started'})
            state['itemResults']=items; save(status_file,state)
            for item in items:
                item['status']='running'; save(status_file,state)
                try:
                    source=item['source']['path']; target=item['target']['path']
                    directory=os.path.isdir(source)
                    if os.path.islink(source) or not (directory or os.path.isfile(source)): raise ValueError('暂不支持所选符号链接或特殊文件')
                    a,b=map(os.path.realpath,(source,target))
                    if os.path.commonpath([a,b]) in (a,b): raise ValueError('源与目标不能相同或互相包含')
                    # Reject existing links anywhere in the target tree so rclone cannot
                    # traverse a destination link into an unrelated directory.
                    if os.path.isdir(target):
                        for parent, dirs, files in os.walk(target, followlinks=False):
                            if any(os.path.islink(os.path.join(parent,n)) for n in dirs+files): raise FileExistsError('目标包含符号链接，拒绝写入')
                    if os.path.lexists(target) and (os.path.islink(target) or os.path.isdir(target)!=directory or (not directory and not os.path.isfile(target))): raise FileExistsError('目标类型冲突，拒绝覆盖')
                    state['progress']={'item':item['index']+1,'items':len(items),'name':os.path.basename(source),'phase':'copying'}
                    execute(['copy' if directory else 'copyto',source,target,'--ignore-existing','--links']+(['--create-empty-src-dirs'] if directory else [])+['--transfers','2','--retries','2','--stats','1s','--stats-log-level','NOTICE','--use-json-log'],'running')
                    state['progress']['phase']='verifying'
                    execute(['check',source if directory else os.path.dirname(source),target if directory else os.path.dirname(target),'--download','--one-way','--links','--checkers','2']+([] if directory else ['--files-from-raw','-']),'verifying',None if directory else os.path.basename(source)+'\n')
                    item['status']='completed'; save(status_file,state)
                except Exception as e:
                    item.update(status='failed',error=str(e),errorCode='DESTINATION_CONFLICT' if isinstance(e,FileExistsError) else 'COPY_OR_VERIFY_FAILED',errorPath=target)
                    state.update(errorCode=item['errorCode'],errorPath=target); raise
        else:
            source,target=map(os.path.realpath,(spec['source'],spec['destination']))
            if os.path.commonpath([source,target]) in (source,target) or not os.path.isdir(source): raise ValueError('Invalid or overlapping source')
            execute(['copy',source,target,'--immutable','--checksum','--links','--create-empty-src-dirs','--transfers','2','--retries','2','--use-json-log'],'running')
            execute(['check',source,target,'--download','--one-way','--links','--checkers','2'],'verifying')
        state.update(status='completed',verified=True)
    except Exception as e:
        if child and child.poll() is None:
            child.terminate()
            try: child.wait(timeout=5)
            except subprocess.TimeoutExpired: child.kill(); child.wait()
        signal.pthread_sigmask(signal.SIG_UNBLOCK, {signal.SIGTERM})
        state.update(status='failed',error=str(e),launchingChild=False)
    state['endedAt']=time.time(); save(status_file,state)
else: raise ValueError('Unknown worker command')
