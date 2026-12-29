let _n=1,M=new Map,PR=Promise.resolve(),S=()=>new Set,Z=()=>{},C="Pool closed",A="Acquire timeout",E3={e:3,m:C},R=(e,i,m)=>({err_code:e,id:i,message:m}),
N=c=>typeof c?.now=="number"?c.now:Date.now(),L=p=>p.op+p.id.length+p.ls+p.dr,CL=(v,a,b)=>v<a?a:v>b?b:v,
AB=(c,r)=>c?.scope?.abort?c.scope.abort(r):c?.scope?.ab?.(r),KA=(p,r)=>{for(let f of[...p.A])f(r);p.A.clear()},
EA=(g,f)=>g?(g.addEventListener("abort",f,{once:!0}),()=>g.removeEventListener("abort",f)):Z,
K=(b,s,x)=>{if(!b||typeof b!="object")return x||b;let o=Object.assign(Object.create(Object.getPrototypeOf(b)),b,{scope:s});x&&(x.f!==void 0&&(o.f=x.f),x.S!==void 0&&(o.S=x.S));return o},
F=(p,r)=>{let c=p.c;if(!c)return r||c;if(c.S?.sc)return K(c,c.S.sc(),r);let a=new AbortController,s={ac:a,ch:S(),fn:[],cb:S(),on:f=>s.ab?f(s.r):s.cb.add(f),abort:r=>{if(!s.ab){s.ab=1;s.r=r;a.abort(r);for(let f of s.cb)try{f(r)}catch{}s.cb.clear();for(let k of s.ch)k.d||k.a(r)}}};return K(c,s,r)},
U=(p,r)=>r?K(p.c,r.scope,r):F(p),
T=(c,m,f)=>{if(c?.S?.tm){let t=c.S.tm(m,f,c.f);return()=>{t.o=0}}let i=setTimeout(f,m>0?m:0);return()=>clearTimeout(i)},
TR=(p,q)=>(p.P.add(q),q.finally(()=>p.P.delete(q))),
TO=(c,m,fn)=>new Promise(rs=>{let d=0,k=Z,f=x=>{d||(d=1,k(),rs(x))};m>0&&(k=T(c,m,()=>f({t:1})));PR.then(fn).then(v=>f({y:1,v}),e=>f({e}))}),
D=async(p,l,r)=>{let c=U(p,r);await TO(c,CL(p.at||500,50,1e3),()=>p.dy(c,l.v))},
DI=async(p,c)=>{while(p.id.length)await D(p,p.id.pop(),c)},
PW=p=>{while(p.w.length){let w=p.w.shift();if(!w.d)return w}},
GW=(p,w,l)=>{w.d=1;w.o();l.b=0;p.ls++;p.tb++;w.r({ok:1,l})},
FW=(w,e,m)=>w.d||(w.d=1,w.o(),w.r({ok:0,e,m})),
HI=(p,l,c)=>{if(!p.cl){let w=PW(p);if(w)return GW(p,w,l);if(L(p)<p.mx)return l.t=N(c),p.id.push(l)}return TR(p,D(p,l))},
OP=(p,r,w)=>{let oc=F(p,r),ab=0,kt=Z,cl=()=>(kt(),p.A.delete(af),p.op--),er=m=>(cl(),{ok:0,m:""+m,ab}),af=x=>{ab||(ab=1,kt(),p.A.delete(af),AB(oc,x))};p.op++;p.A.add(af);w&&p.at>0&&(kt=T(p.c,p.at,()=>af(A)));return{pr:PR.then(()=>p.o(oc)).then(v=>v?.ok===!0?(cl(),{ok:1,v:v.value,ab}):er(v?.error??"open failed"),e=>er(e?.message??e)),af,oc}},
PM=(p,r)=>{while(!p.cl&&L(p)<p.mx){let w=PW(p);if(!w)break;let l={t:0,b:0},o=OP(p,r,w);w.ab=o.af;p.W.add(w);TR(p,o.pr.then(async x=>{p.W.delete(w);if(!x.ok)return w.d||(x.ab&&p.tt++,FW(w,x.ab?2:4,x.ab?A:x.m)),void(p.cl||PM(p));l.v=x.v;if(!x.ab&&!w.d&&!p.cl)GW(p,w,l);else{FW(w,3,C);await(x.ab?D(p,l):HI(p,l,o.oc));p.cl||PM(p)}}))}},
PI=async(p,r)=>{let t=N(r||p.c);while(!p.cl&&p.id.length){let l=p.id.pop();if(p.it>0&&t-l.t>=p.it){p.dr++;await TR(p,D(p,l,r));p.dr--;p.cl||PM(p,r);continue}return l}},
BW=(sc,sg,to,oa,ot)=>{if(sg?.aborted)return oa(),0;let da=EA(sg,oa),ct=to>0?T(sc,to,ot):Z;return()=>{ct();da()}};
export const pool_acq=(sc,a,r,u)=>sc.acquireRelease(c=>a(c),(x,c)=>r(c,x),(x,c)=>u(c,x));
export async function pool_make(sc,mn,mx,it,at,o,v,dy){if(![mn,mx,it,at].every(Number.isSafeInteger)||mn<0||mx<1||mn>mx||it<0||at<0)return R(1,0,"Invalid config");let pid=_n++,p={c:sc,mx,it,at,o,v,dy,op:0,id:[],ls:0,dr:0,q:0,w:[],W:S(),P:S(),A:S(),tb:0,tt:0,cl:0};M.set(pid,p);p.sa=EA(sc?.signal,()=>KA(p,sc.signal.reason));sc?.onExit?.(()=>pool_close(pid));let c=F(p);while(mn--){let l={t:0,b:0},k=OP(p),to=0;TR(p,k.pr.then(x=>x.ok&&(to||p.cl||x.ab)&&!l.d&&(l.d=1,l.v=x.v,D(p,l))));let r=await TO(c,p.at,()=>k.pr);if(r.t)return to=1,k.af(A),p.cl=1,p.sa(),await DI(p,c),Promise.all([...p.P]).finally(()=>M.delete(pid)),R(2,0,A);if(!r.v.ok||p.cl)return await pool_close(pid),r.v.ok?R(3,0,C):R(4,0,r.v.m);l.v=r.v.v;l.t=N(c);p.id.push(l)}return R(0,pid,"")}
export async function pool_with_resource(sc,pid,uf,ff){let p=M.get(pid);if(!p||p.cl)return ff(3,C);return sc.acquireRelease(async(uc,sg)=>{if(p.cl)return E3;let l=await PI(p,uc);if(p.cl)return l&&await TR(p,D(p,l,uc)),E3;if(l)return l.b=0,p.ls++,p.tb++,l;return new Promise((rs,rj)=>{let w={d:0,r:x=>rs(x.ok?x.l:{e:x.e,m:x.m}),o:Z},b=BW(sc,sg,p.at,()=>{w.d||(w.d=1,w.o(),!p.w.some(x=>!x.d)&&w.ab?.(sg.reason),rj(sg.reason))},()=>{w.d||(p.tt++,FW(w,2,A),w.ab?.(A))});if(!b)return;w.o=b;p.w.push(w);PM(p,uc)})},async(l,rc)=>{if(!l||l.e)return;await TR(p,(async()=>{p.ls--;p.dr++;let c=U(p,rc),x=!p.cl&&!l.b&&await TO(c,p.at,()=>p.v(c,l.v));if(p.cl||l.b||!(x&&x.y&&x.v)){p.cl||p.q++;await D(p,l,c);p.dr--;p.cl||PM(p,c);return}p.dr--;await HI(p,l,c)})())},async(l,c)=>{if(l?.e)return ff(l.e,l.m);try{let v=await(uf.length>1?uf(c,l.v):uf(l.v));c.aborted&&!v?._tautFail&&(l.b=1);return v}catch(e){(c.aborted||!e?._tautFail)&&(l.b=1);throw e}})}
export const pool_stats=pid=>{let p=M.get(pid),w=0;if(p)for(let x of p.w)x.d||w++;return{opening:p?.op||0,idle:p?.id.length||0,leased:p?.ls||0,quarantined:p?.q||0,waiters:w,total_borrows:p?.tb||0,total_timeouts:p?.tt||0}};
export function pool_close(pid){let p=M.get(pid);if(!p)return PR;if(p.cp)return p.cp;p.cl=1;p.sa();return p.cp=(async()=>{KA(p,C);for(let w of[...p.w,...p.W])FW(w,3,C);p.w.length=0;p.W.clear();let c=F(p);await DI(p,c);let dl=N(c)+CL(p.at*2||500,250,2e3);while(p.P.size){let rm=dl-N(c);if(rm<=0||(await TO(c,rm,()=>Promise.all([...p.P]))).t)break}await DI(p,c);M.delete(pid)})()}
export const pool_is_closed=pid=>{let p=M.get(pid);return!p||!!p.cl};
