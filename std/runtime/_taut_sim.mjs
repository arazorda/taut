let E=(n,f)=>class extends Error{constructor(a,b){super(b??a??n);this.name="Taut"+n;this["_taut"+f]=1;f[0]=="D"&&(this.tag=a)}},
F=["TransientFail","Timeout","Interrupt","Defect"],N=()=>{},I=()=>new TautInterruptError,U=()=>new TautTimeoutError,D=t=>new TautDefect(t),
isF=v=>!!v?._tautFail,isFT=e=>!!(e?._tautDefect&&e.tag=="FinalizerTimeout"),R=r=>Promise.reject(r??I()),P=f=>new Promise(f),ct=t=>t&&(t.o=0),rm=(a,x)=>{let i=a.indexOf(x);i>=0&&a.splice(i,1)},
fS=r=>{let e=r.err;return e?._tautDefect?"D:"+e.tag:e?._tautTimeout?"T":e?._tautInterrupt?"I":(isF(e)?"F:":"E:")+r.failure},
Rng=s=>{s=[s>>>0||1,0x9e3779b9,0x85ebca6b,0xc2b2ae35];let l=(x,k)=>x<<k|x>>>32-k,x=()=>{let r=Math.imul(l(Math.imul(s[1],5),7),9)>>>0,t=s[1]<<9;s[2]^=s[0];s[3]^=s[1];s[1]^=s[2];s[0]^=s[3];s[2]^=t;s[3]=l(s[3],11);return r};for(let i=8;i--;)x();return n=>n<2?0:x()%n},
rF=async(s,ab,S,f,pr)=>{s.off?.();let fe;for(;s.fn.length;){let[fn,c,ex]=s.fn.pop();if(!ab&&!ex)continue;let cs=S.sc(),pf=f.sc,pc=c.scope,pq=c.f;f.sc=c.scope=cs;c.f=f;try{await fn()}catch(e){isFT(e)?fe??=e:ab?pr&&typeof pr=="object"&&(pr.suppressed??=[]).push(e):fe?(fe.suppressed??=[]).push(e):fe=e}finally{f.sc=pf;c.scope=pc;c.f=pq}}return fe},
sW=async(S,f,s,bd,cx,pa)=>{let er,he,v,fv,fe,rs;try{v=await bd(cx);isF(v)&&(fv=1,s.ab(v),pa?.(v))}catch(e){isF(e)?(fv=1,v=e,pa?.(e)):(he=1,er=e);s.ab(e)}rs=he?er:fv?v:s.r;if(he||fv||s.x)for(let g of s.ch)g.dn||(g.ab(rs),g.st||g.fin(0,rs));for(let g of s.ch)try{let cv=await g.p;isF(cv)&&!he&&!fv&&!g.jn&&(fv=1,v=cv)}catch(e){isFT(e)?fe=e:!he&&!fv&&!g.jn&&(he=1,er=e)}let rfe=await rF(s,he||fv||s.x,S,f,he?er:fv?v:s.r);fe||=rfe;return[fe||he,fe||er,v]},
_B=class{constructor(v){this.v=v}};Object.defineProperty(_B.prototype,"then",{value:void 0});
export const _tautBox=v=>v instanceof _B?v:new _B(v),_tautUnbox=b=>b instanceof _B?b.v:b,
TautDefect=E("Defect","Defect"),TautTimeoutError=E("TimeoutError","Timeout"),TautInterruptError=E("InterruptError","Interrupt"),TautTransientFail=E("TransientFail","Fail");
export class SimFiberContext{constructor(S,f,s,c){this.S=S;this.f=f;this.scope=s;this.caps=c}
withCaps(lv){return new SimFiberContext(this.S,this.f,this.scope,Object.freeze({...this.caps,...lv}))}
get now(){return this.S.t}get aborted(){return!!this.scope.x}get signal(){return this.scope.ac.signal}
step(m,fn){let s=this.scope;return typeof m=="function"?(fn=m,m={}):m?.then?(fn=()=>m,m={}):typeof fn!="function"&&(fn=(v=>()=>v)(fn)),s.x?R(s.r):this.S.q(this.f,m,fn)}
onAbort(f,c=this){this.scope.fn.push([f,c,0])}
onExit(f,c=this){this.scope.fn.push([f,c,1])}
fork(f){return this.spawn(f)}
spawn(a,b){let S=this.S,ps=typeof a=="function"?this.scope:a?.scope??a??this.scope,fn=typeof a=="function"?a:b,cs=S.sc(ps),c=S.fb(cs);c.cx.caps=this.caps;S.par[c.id]=this.f.id;ps.ch.push(c);S.q(c,{op:"spawn",kind:"spawn",faultable:0},async()=>{c.st=1;let[x,e,v]=await sW(S,c,cs,fn,c.cx,r=>!c.jn&&ps.ab(r));c.fin(!x,x?e:v)}).catch(N);return{id:c.id,join:()=>(c.jn=1,c.p),cancel:r=>(c.jn=1,c.ab(r??=I()),c.st||c.fin(0,r))}}
async withScope(bd){let{S,f,scope:ps}=this,s=S.sc(ps),pf=f.sc,cx=new SimFiberContext(S,f,s,this.caps);f.sc=s;let[x,e,v]=await sW(S,f,s,bd,cx);f.sc=pf;this.scope=ps;if(x)throw e;return v}
sleep(ms){let{S,scope:s,f}=this;return s.x?R(s.r):P((a,b)=>{let t,dn,on=r=>dn||(dn=1,ct(t),b(r??I()));s.ol(on);t=S.tm(ms,()=>dn||(dn=1,rm(s.cb,on),s.x?b(s.r??I()):a()),f)})}
timeout(ms,bd){return this.withScope(async s=>{let i,t=this.S.tm(ms,()=>{i=1;s.scope.ab(U())});try{let v=await bd(s);if(i&&!isF(v))throw U();return v}catch(e){throw isFT(e)?e:i?U():e}finally{ct(t)}})}
callForeign(sp,fn,...ea){let{S,scope:s}=this,ac=(sp??={}).cancel!="none"&&new AbortController;if(s.x)return R(s.r);sp.encode&&(ea=ea.map((a,i)=>sp.encode(a,i)));return this.step({op:sp.op||"foreign",key:sp.key,kind:"foreign",faultable:sp.faultable},()=>P((a,b)=>{let dn,to,t,g,end=(o,v)=>{if(dn)return;dn=1;ct(t);ct(g);rm(s.cb,ag);if(o){if(to)return b(U());try{v=sp.decode?sp.decode(v):v;a(sp.box?_tautBox(v):v)}catch(e){b(e)}}else b(v)},ag=r=>ac?(ac.abort(r),end(0,r)):g||dn||(g=S.tm(sp.grace??5e3,()=>end(0,D("FinalizerTimeout"))));s.ol(ag);sp.timeout!=null&&(t=S.tm(sp.timeout,()=>{to=1;ag(U())}));try{let rt=ac&&sp.passSignal?fn(ac.signal,...ea):fn(...ea);sp.box&&!(rt instanceof Promise)?end(1,rt):Promise.resolve(rt).then(v=>end(1,v),e=>end(0,e))}catch(e){end(0,e)}}))}
async mapSeqAsync(xs,fn){let o=[];for(let i=0;i<xs.length;i++){let v=await fn(xs[i],i,this);if(isF(v))return v;o.push(_tautUnbox(v))}return o}
async mapParAsync(xs,n,fn){let o=[],x=0;return this.withScope(async s=>{let fl,fe,rf,ws=[],ab=(k,e)=>fl||rf||(k?rf=1:fl=1,fe=e,s.scope.ab(e));for(let w=Math.min(Math.max(1,n|0),xs.length);w--;)ws.push(s.spawn(async c=>{for(let i;!fl&&!rf&&!c.aborted&&x<xs.length;){i=x++;try{let v=await fn(xs[i],i,c);if(isF(v))return ab(1,v),v;o[i]=_tautUnbox(v)}catch(e){throw ab(0,e),e}}}));for(let t of ws)try{let v=await t.join();isF(v)&&ab(1,v)}catch(e){ab(0,e)}if(fl)throw fe;return rf?fe:o})}
async scheduleRetry(o,fn){let nm=typeof o=="number",m=nm?o:o?.maxAttempts??3,f=nm?1:o?.factor??2,md=nm?0:o?.maxDelayMs??1e3,d=nm?0:o?.delayMs??10;for(let a=1;;a++){if(this.scope.x)throw this.scope.r??I();let v,e,ok;try{v=await fn(a,this);ok=1}catch(x){e=x}if(ok?!isF(v)||a>=m:e?._tautDefect||e?._tautInterrupt||a>=m){if(ok)return v;throw e}if(this.scope.x)throw this.scope.r??I();d>0&&await this.sleep(d);d=Math.min(d*f,md)}}}
async function ex(tf,sd,pl,dp,jf){
let ri=Rng(sd),T=[],Q=[],ev=[],M=[],bt=[],fl=pl.faults,S={t:0,n:0,z:1,sq:0,par:{},
tm:(d,c,f)=>(S.sq++,d={i:S.z++,a:S.t+(d>0?d|0:0),c,o:1,f},T.push(d),d),
sc:p=>{let s={ac:new AbortController,ch:[],fn:[],cb:[]};s.ol=f=>s.x?f(s.r):s.cb.push(f);s.ab=r=>{if(!s.x){s.x=1;s.r=r??I();s.ac.abort(s.r);for(let f of s.cb.splice(0))try{f(s.r)}catch{}for(let c of s.ch)c.ab(s.r)}};if(p){if(p.x)s.ab(p.r);else{let l=r=>s.ab(r);p.cb.push(l);s.off=()=>rm(p.cb,l)}}return s},
fb:s=>{let a,b,p=P((x,y)=>(a=x,b=y));p.catch(N);let f={id:S.n++,sc:s,ab:r=>f.sc.ab(r),fin:(o,v)=>!f.dn&&(f.dn=1,S.sq++,o?a(f.v=v):(f.he=1,f.er=v,b(v))),p};f.cx=new SimFiberContext(S,f,s);return f},
q:(f,m,r)=>(S.sq++,f.dn?R(f.sc.r):P((a,b)=>Q.push({f,m:m||{},r,a,b})))},
rs=S.sc(),rt=S.fb(rs),k=0,pf=-1,sw=0,dr=async()=>{for(;;){let p=S.sq;for(let l=0,t=0;!rt.dn&&l<8&&t<128;t++){let q=S.sq;await 0;l=S.sq!=q?0:l+1}if(rt.dn||Q.length)return;if(S.sq==p){await P(r=>setTimeout(r,0));if(rt.dn||Q.length||S.sq==p)return}}};
(async()=>{let[x,e,v]=await sW(S,rt,rs,tf,rt.cx);rt.fin(!x,x?e:v)})();
for(let g=0;!rt.dn&&g<1e4;g++){
await dr();if(rt.dn)break;
for(let i=Q.length;i--;)Q[i].f.dn&&Q.splice(i,1);
if(Q.length){
let ids=[...new Set(Q.map(e=>e.f.id))].sort((a,b)=>a-b),d=pl.choices[k],i=d!=null?Q.findIndex(e=>e.f.id==d):-1,e=Q.splice(i<0?Q.findIndex(e=>e.f.id==ids[ri(ids.length)]):i,1)[0],id=e.f.id,m=e.m,ky=m.key,kd=m.kind||"io",ch=ev.map(x=>x.fiber),fk=fl[k],pb=(c,w,f)=>bt.push({choices:[...c,w],faults:f});
pf>=0&&pf!=id&&sw++;pf=id;
dp&&ky!=null&&/^(read|write|wake)$/.test(kd)&&M.forEach(p=>{if(p.id!=id&&p.ky==ky&&(kd=="wake"?p.kd=="wake":p.kd=="write"||kd=="write"))for(let a=id;a!=null;a=S.par[a])if(p.ids.includes(a)){pb(p.ch,a,{...fl});break}});
jf&&(m.faultable??(kd=="io"||kd=="foreign"||kd=="write"))&&fk==null&&F.forEach(x=>pb(ch,id,{...fl,[k]:x}));
M.push({id,ky,kd,ids,ch});ev.push({step:k++,fiber:id,op:m.op||kd,key:ky,kind:kd,time:S.t,...fk&&{fault:fk}});
e.f.sc.x&&kd!="spawn"?e.b(e.f.sc.r??I()):fk!=null?e.b([()=>new TautTransientFail,U,I,()=>D("InjectedDefect")][F.indexOf(fk)]()):(()=>{try{let o=e.r();o?.then?o.then(e.a,e.b):e.a(o)}catch(x){e.b(x)}})();
continue}
T=T.filter(t=>t.o);
if(!T.length){await dr();if(!rt.dn&&!Q.length&&!T.some(t=>t.o)){rt.fin(0,D("Deadlock"));break}}else{let du=[],mn=T.reduce((m,t)=>t.a<m?t.a:m,Infinity);S.t=Math.max(S.t,mn);T=T.filter(t=>t.a<=S.t?(du.push(t),0):1);if(du.length<2){let t=du[0];t.o&&(t.o=0,t.c())}else{let tk="timer@"+S.t;du.forEach(t=>!t.f&&t.o&&(t.o=0,t.c()));du.forEach(t=>t.f&&t.o&&!t.f.dn&&S.q(t.f,{op:"wake",kind:"wake",key:tk,faultable:0},()=>{t.o&&(t.o=0,t.c())}).catch(N))}}}
rt.dn||rt.fin(0,D("StepLimit"));
let fv=isF(rt.v),e0=rt.v?.error,bad=!!(rt.he||fv||rt.v===false||rt.v?.ok===false),er=rt.he?rt.er:fv?rt.v:bad?new Error(e0??"false"):null;
return{ok:!bad,err:er,failure:bad?fv?"Fail:"+(e0?._kind??e0?.tag??JSON.stringify(e0,(_,v)=>typeof v=="bigint"?""+v:v)??rt.v.name):String(er?.message??er):null,switches:sw,bt,trace:ev}}
let pk=p=>p.choices+"|"+Object.entries(p.faults).sort();
export async function runSimulation(tf,{seed:sd=0,maxSchedules:ms=64,dpor:dp=true,shrink:sh=true,injectFaults:jf=false}={}){
let q=[{choices:[],faults:{}}],sn=new Set([pk(q[0])]),n=0;
for(;n<ms&&q.length;){
let pl=q.shift(),r=await ex(tf,sd+n++,pl,dp,jf);
if(!r.ok){let bp={choices:r.trace.map(e=>e.fiber),faults:{...pl.faults}},br=r,os=r.switches,sg=fS(r),tr=(p,cb)=>ex(tf,sd,p,0,0).then(c=>!c.ok&&fS(c)==sg&&cb(c));
if(sh){for(let k in bp.faults){let nf={...bp.faults};delete nf[k];await tr({...bp,faults:nf},c=>c.switches<=br.switches&&(bp.faults=nf,br=c))}
for(let ch=1;ch;){ch=0;for(let c=bp.choices,i=c.length;i--;)if(!i||c[i]!=c[i-1]){let nc=c.toSpliced(i,1);if(await tr({...bp,choices:nc},c=>c.switches<br.switches&&(bp.choices=nc,br=c,ch=1)))break}}}
return{ok:false,seed:sd,schedulesExplored:n,failure:br.failure,error:br.err,originalSwitches:os,shrunkSwitches:br.switches,faults:bp.faults,trace:br.trace}}
r.bt.forEach(b=>{let k=pk(b);sn.has(k)||(sn.add(k),q.push(b))})}
return{ok:true,seed:sd,schedulesExplored:n}}
