let _n=1,M=new Map,C="Pool closed",A="Acquire timeout",R=(e,i,m)=>({err_code:e,id:i,message:m}),
N=c=>typeof c?.now=="number"?c.now:Date.now(),L=p=>p.op+p.id.length+p.ls+p.dr,
K=(b,s,x)=>{if(!b||typeof b!="object")return x||b;let o=Object.assign(Object.create(Object.getPrototypeOf(b)),b,{scope:s});if(x){if(x.f!==void 0)o.f=x.f;if(x.S!==void 0)o.S=x.S}return o},
F=p=>{let c=p.c;if(!c)return c;if(c.S?.sc)return K(c,c.S.sc());let a=new AbortController,s={ac:a,ch:new Set,fn:[],cb:new Set,on:f=>s.ab?f(s.r):s.cb.add(f),abort:r=>{if(!s.ab){s.ab=1;s.r=r;a.abort(r);for(let f of s.cb)try{f(r)}catch{}s.cb.clear()}}};return K(c,s)},
U=(p,r)=>r?K(p.c,r.scope,r):F(p),
T=(c,m,f)=>{if(c?.S?.tm){let t=c.S.tm(m,f,c.f);return()=>{t.o=0}}let i=setTimeout(f,m>0?m:0);return()=>clearTimeout(i)},
TR=(p,q)=>(p.P.add(q),q.finally(()=>p.P.delete(q))),
TO=(c,m,fn)=>new Promise(rs=>{let d=0,k=()=>{},f=x=>{d||(d=1,k(),rs(x))};if(m>0)k=T(c,m,()=>f({t:1}));Promise.resolve().then(fn).then(v=>f({y:1,v}),e=>f({e}))}),
D=async(p,l,r)=>{try{await p.dy(U(p,r),l.v)}catch{}l.s=5},
PW=p=>{while(p.w.length){let w=p.w.shift();if(!w.d)return w}},
GW=(p,w,l)=>{w.d=1;w.o();l.s=2;l.b=0;p.ls++;p.tb++;w.r({ok:1,l})},
FW=(w,e,m)=>{w.d=1;w.o();w.r({ok:0,e,m})},
HI=(p,l,c)=>{if(p.cl){l.s=3;return TR(p,D(p,l,null))}let w=PW(p);w?GW(p,w,l):(l.s=1,l.t=N(c),p.id.push(l))},
OP=(p,c)=>{let l={s:0,v:void 0,t:0,b:0};p.op++;let raw=Promise.resolve().then(()=>p.o(c));return TR(p,TO(c,p.at,()=>raw).then(x=>{p.op--;if(x.t)return l.s=5,raw.then(r=>{r?.ok===!0&&(l.v=r.value,TR(p,D(p,l,null)))},()=>{}),{ok:0,e:2,m:A};if(x.y&&x.v?.ok===!0)return l.v=x.v.value,{ok:1,l};l.s=5;return{ok:0,e:4,m:x.y?(x.v?.error!=null?""+x.v.error:"open failed"):""+(x.e?.message??x.e)}}))},
PM=(p,r)=>{while(!p.cl&&L(p)<p.mx){let w=PW(p);if(!w)break;let c=U(p,r);p.W.add(w);TR(p,OP(p,c).then(async x=>{p.W.delete(w);if(!x.ok){w.d||(x.e==2&&p.tt++,FW(w,x.e,x.m));p.cl||PM(p,null);return}if(!w.d&&!p.cl)GW(p,w,x.l);else{w.d||FW(w,3,C);await HI(p,x.l,c)}}))}},
PI=async(p,r)=>{let t=N(r||p.c);while(p.id.length){let l=p.id.pop();if(p.it>0&&t-l.t>=p.it){p.dr++;l.s=3;await D(p,l,r);p.dr--;p.cl||PM(p,r);continue}return l}},
BW=(sc,sg,to,oa,ot)=>{let ct=()=>{},da=()=>{};if(sg){if(sg.aborted)return oa(),0;sg.addEventListener("abort",oa,{once:!0});da=()=>sg.removeEventListener("abort",oa)}if(to>0)ct=T(sc,to,ot);return()=>{ct();da()}};
export const pool_acq=(sc,a,r,u)=>sc.acquireRelease(c=>a(c),(x,c)=>r(c,x),(x,c)=>u(c,x));
export async function pool_make(sc,mn,mx,it,at,o,v,dy){if(![mn,mx,it,at].every(Number.isSafeInteger)||mn<0||mx<1||mn>mx||it<0||at<0)return R(1,0,"Invalid config");let pid=_n++,p={c:sc,mn,mx,it,at,o,v,dy,op:0,id:[],ls:0,dr:0,q:0,w:[],W:new Set,P:new Set,tb:0,tt:0,cl:0};M.set(pid,p);sc?.onExit?.(()=>pool_close(pid));let ic=F(p);for(let i=0;i<mn;i++){let r=await OP(p,ic);if(!r.ok)return await pool_close(pid),R(r.e,0,r.m);if(p.cl)return await D(p,r.l,ic),R(3,0,C);r.l.s=1;r.l.t=N(ic);p.id.push(r.l)}return R(0,pid,"")}
export async function pool_with_resource(sc,pid,uf,ff){let p=M.get(pid);if(!p||p.cl)return ff(3,C);return sc.acquireRelease(async(uc,sg)=>{if(p.cl)return{e:3,m:C};let l=await PI(p,uc);if(p.cl)return l&&(l.s=3,await D(p,l,uc)),{e:3,m:C};if(l)return l.s=2,l.b=0,p.ls++,p.tb++,l;return new Promise((rs,rj)=>{let w={d:0,r:x=>rs(x.ok?x.l:{e:x.e,m:x.m}),o:()=>{}},b=BW(sc,sg,p.at,()=>{w.d||(w.d=1,w.o(),rj(sg.reason))},()=>{w.d||(p.tt++,FW(w,2,A))});if(!b)return;w.o=b;p.w.push(w);PM(p,uc)})},async(l,rc)=>{if(!l||l.e)return;p.ls--;p.dr++;l.s=3;let c=U(p,rc),x=!p.cl&&!l.b&&await TO(c,p.at,()=>p.v(c,l.v));if(p.cl||l.b||!(x&&x.y&&x.v)){l.s=p.cl?3:4;p.cl||p.q++;await D(p,l,c);p.dr--;p.cl||PM(p,c);return}p.dr--;HI(p,l,c)},async(l,c)=>{if(l?.e)return ff(l.e,l.m);try{let v=await(uf.length>=2?uf(c,l.v):uf(l.v));c.aborted&&!v?._tautFail&&(l.b=1);return v}catch(e){(e?._tautInterrupt||e?._tautTimeout||e?._tautDefect||c.aborted||!e?._tautFail)&&(l.b=1);throw e}})}
export function pool_stats(pid){let p=M.get(pid),w=0;if(p)for(let x of p.w)x.d||w++;return{opening:p?p.op:0,idle:p?p.id.length:0,leased:p?p.ls:0,quarantined:p?p.q:0,waiters:w,total_borrows:p?p.tb:0,total_timeouts:p?p.tt:0}}
export async function pool_close(pid){let p=M.get(pid);if(!p||p.cl)return;p.cl=1;while(p.w.length){let w=p.w.shift();w.d||FW(w,3,C)}for(let w of p.W)w.d||FW(w,3,C);p.W.clear();let c=F(p);while(p.id.length){let l=p.id.pop();l.s=3;await D(p,l,c)}while(p.P.size)await Promise.all([...p.P])}
export const pool_is_closed=pid=>{let p=M.get(pid);return!p||!!p.cl};
