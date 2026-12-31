# cap.py <MB> <seconds> cmd...: runs one command, kills its whole group past the memory or time cap, reports the peak.
import os,subprocess,sys,time,signal
cap,limit=int(sys.argv[1]),float(sys.argv[2]); t=time.time()
p=subprocess.Popen(sys.argv[3:],start_new_session=True); peak=0; why=""
def mem():
    o=subprocess.run(["ps","-axo","pgid=,rss="],capture_output=True,text=True).stdout
    return sum(int(b) for a,b in (l.split() for l in o.splitlines()) if int(a)==p.pid)/1024
while p.poll() is None:
    m=mem(); peak=max(peak,m)
    if m>cap: why=f"memory over {cap} MB"
    elif time.time()-t>limit: why=f"over {limit:.0f} s"
    if why: os.killpg(p.pid,signal.SIGKILL); p.wait(); break
    time.sleep(0.15)
print(f"[cap] {'KILLED: '+why if why else 'exit '+str(p.returncode)}, peak {peak:.0f} MB, {time.time()-t:.1f} s",file=sys.stderr); sys.exit(1 if why else p.returncode)
