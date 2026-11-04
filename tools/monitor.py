"""Start the project-owned Glances instance on loopback and return selected metrics."""
import json, os, subprocess, time, urllib.request
from pathlib import Path
root=Path(__file__).resolve().parent
url='http://127.0.0.1:61208/api/4/all'
def read():
    with urllib.request.urlopen(url,timeout=6) as r: return json.load(r)
try: data=read()
except Exception:
    # Serialise launch attempts; never change an existing system service.
    import fcntl
    with open(root/'monitor.lock','w') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        try: data=read()
        except Exception:
            with open(root/'glances.log','a') as log:
                child=subprocess.Popen([str(root/'venv/bin/glances'),'-w','-B','127.0.0.1','--disable-webui','--time','5'],stdin=subprocess.DEVNULL,stdout=log,stderr=log,start_new_session=True)
            (root/'glances.pid').write_text(str(child.pid))
            for attempt in range(20):
                time.sleep(.5)
                try: data=read(); break
                except Exception:
                    if child.poll() is not None: raise RuntimeError('Glances exited; see '+str(root/'glances.log'))
            else: raise RuntimeError('Glances did not become ready')
processes=[{key:p.get(key) for key in ('pid','name','cpu_percent','memory_percent','status')} for p in data.get('processlist',[])]
print(json.dumps({**{key:data.get(key) for key in ('cpu','mem','fs','network','system','uptime')},'processes':processes}))
