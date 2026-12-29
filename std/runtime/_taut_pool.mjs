let _n=1,M=new Map,PR=Promise.resolve(),S=()=>new Set,C="Pool closed",A="Acquire timeout",R=(e,i,m)=>({err_code:e,id:i,message:m}),
N=c=>typeof c?.now=="number"?c.now:Date.now(),L=p=>p.op+p.id.length+p.ls+p.dr,
K=(b,s,x)=>{if(!b||typeof b!="object")return x||b;let o=Object.assign(Object.create(Object.getPrototypeOf(b)),b,{scope:s});if(x){if(x.f!==void 0)o.f=x.f;if(x.S!==void 0)o.S=x.S}return o},
F=p=>{let c=p.c;if(!c)return c;if(c.S?.sc)return K(c,c.S.sc());let a=new AbortController,s={ac:a,ch:S(),fn:[],cb:S(),on:f=>s.ab?f(s.r):s.cb.add(f),abort:r=>{if(!s.ab){s.ab=1;s.r=r;a.abort(r);for(let f of s.cb)try{f(r)}catch{}s.cb.clear()}}};return K(c,s)},
U=(p,r)=>r?K(p.c,r.scope,r):F(p),
T=(c,m,f)=>{if(c?.S?.tm){let t=c.S.tm(m,f,c.f);return()=>{t.o=0}}let i=setTimeout(f,m>0?m:0);return()=>clearTimeout(i)},
TR=(p,q)=>(p.P.add(q),q.finally(()=>p.P.delete(q))),
TO=(c,m,fn)=>new Promise(rs=>{let d=0,k=()=>{},f=x=>{d||(d=1,k(),rs(x))};if(m>0)k=T(c,m,()=>f({t:1}));PR.then(fn).then(v=>f({y:1,v}),e=>f({e}))}),
D=async(p,l,r)=>{let c=U(p,r),m=p.at||500;await TO(c,m<50?50:m>1e3?1e3:m,()=>p.dy(c,l.v))},
DI=async(p,c)=>{while(p.id.length)await D(p,p.id.pop(),c)},
PW=p=>{while(p.w.length){let w=p.w.shift();if(!w.d)return w}},
GW=(p,w,l)=>{w.d=1;w.o();l.b=0;p.ls++;p.tb++;w.r({ok:1,l})},
FW=(w,e,m)=>{w.d=1;w.o();w.r({ok:0,e,m})},
HI=(p,l,c)=>{if(!p.cl){let w=PW(p);if(w)return GW(p,w,l);if(L(p)<p.mx)return l.t=N(c),p.id.push(l)}return TR(p,D(p,l,null))},
O=(p,c)=>(p.op++,PR.then(()=>p.o(c)).then(v=>(p.op--,v?.ok===!0?{ok:1,v:v.value}:{ok:0,m:""+(v?.error??"open failed")}),e=>(p.op--,{ok:0,m:""+(e?.message??e)}))),
PM=(p,r)=>{while(!p.cl&&L(p)<p.mx){let w=PW(p);if(!w)break;let c=U(p,r),l={t:0,b:0};p.W.add(w);TR(p,O(p,c).then(async x=>{p.W.delete(w);if(!x.ok)return w.d||FW(w,4,x.m),void(p.cl||PM(p,null));l.v=x.v;if(!w.d&&!p.cl)GW(p,w,l);else{w.d||FW(w,3,C);await HI(p,l,c)}}))}},
PI=async(p,r)=>{let t=N(r||p.c);while(p.id.length){let l=p.id.pop();if(p.it>0&&t-l.t>=p.it){p.dr++;await D(p,l,r);p.dr--;p.cl||PM(p,r);continue}return l}},
BW=(sc,sg,to,oa,ot)=>{let ct=()=>{},da=()=>{};if(sg){if(sg.aborted)return oa(),0;sg.addEventListener("abort",oa,{once:!0});da=()=>sg.removeEventListener("abort",oa)}if(to>0)ct=T(sc,to,ot);return()=>{ct();da()}};
export const pool_acq=(sc,a,r,u)=>sc.acquireRelease(c=>a(c),(x,c)=>r(c,x),(x,c)=>u(c,x));
export async function pool_make(sc,mn,mx,it,at,o,v,dy){if(![mn,mx,it,at].every(Number.isSafeInteger)||mn<0||mx<1||mn>mx||it<0||at<0)return R(1,0,"Invalid config");let pid=_n++,p={c:sc,mx,it,at,o,v,dy,op:0,id:[],ls:0,dr:0,q:0,w:[],W:S(),P:S(),tb:0,tt:0,cl:0};M.set(pid,p);sc?.onExit?.(()=>pool_close(pid));let c=F(p);while(mn--){let l={t:0,b:0},raw=O(p,c),to=0;TR(p,raw.then(x=>x.ok&&(to||p.cl)&&!l.d&&(l.d=1,l.v=x.v,D(p,l,null))));let r=await TO(c,p.at,()=>raw);if(r.t)return to=1,p.cl=1,await DI(p,c),Promise.all([...p.P]).finally(()=>M.delete(pid)),R(2,0,A);if(!r.v.ok||p.cl)return await pool_close(pid),r.v.ok?R(3,0,C):R(4,0,r.v.m);l.v=r.v.v;l.t=N(c);p.id.push(l)}return R(0,pid,"")}
export async function pool_with_resource(sc,pid,uf,ff){let p=M.get(pid);if(!p||p.cl)return ff(3,C);return sc.acquireRelease(async(uc,sg)=>{if(p.cl)return{e:3,m:C};let l=await PI(p,uc);if(p.cl)return l&&await D(p,l,uc),{e:3,m:C};if(l)return l.b=0,p.ls++,p.tb++,l;return new Promise((rs,rj)=>{let w={d:0,r:x=>rs(x.ok?x.l:{e:x.e,m:x.m}),o:()=>{}},b=BW(sc,sg,p.at,()=>{w.d||(w.d=1,w.o(),rj(sg.reason))},()=>{w.d||(p.tt++,FW(w,2,A))});if(!b)return;w.o=b;p.w.push(w);PM(p,uc)})},async(l,rc)=>{if(!l||l.e)return;p.ls--;p.dr++;let c=U(p,rc),x=!p.cl&&!l.b&&await TO(c,p.at,()=>p.v(c,l.v));if(p.cl||l.b||!(x&&x.y&&x.v)){p.cl||p.q++;await D(p,l,c);p.dr--;p.cl||PM(p,c);return}p.dr--;HI(p,l,c)},async(l,c)=>{if(l?.e)return ff(l.e,l.m);try{let v=await(uf.length>1?uf(c,l.v):uf(l.v));c.aborted&&!v?._tautFail&&(l.b=1);return v}catch(e){(e?._tautInterrupt||e?._tautTimeout||e?._tautDefect||c.aborted||!e?._tautFail)&&(l.b=1);throw e}})}
export const pool_stats=pid=>{let p=M.get(pid),w=0;if(p)for(let x of p.w)x.d||w++;return{opening:p?p.op:0,idle:p?p.id.length:0,leased:p?p.ls:0,quarantined:p?p.q:0,waiters:w,total_borrows:p?p.tb:0,total_timeouts:p?p.tt:0}};
export function pool_close(pid){let p=M.get(pid);if(!p)return PR;if(p.cp)return p.cp;p.cl=1;return p.cp=(async()=>{for(let w of[...p.w,...p.W])w.d||FW(w,3,C);p.w.length=0;p.W.clear();await DI(p,F(p));while(p.P.size)await Promise.all([...p.P]);M.delete(pid)})()}
export const pool_is_closed=pid=>{let p=M.get(pid);return!p||!!p.cl};
