// Taut Standard Library — Scoped Resource Pool Runtime (`_taut_pool.mjs`)
// States: 0=Opening, 1=Idle, 2=Leased, 3=Draining, 4=Quarantined, 5=Closed
let _n=1,M=new Map,N=c=>typeof c?.now=="number"?c.now:Date.now(),L=p=>p.op+p.id.length+p.ls,
K=(b,s,x)=>{if(!b||typeof b!="object")return x||b;let o=Object.assign(Object.create(Object.getPrototypeOf(b)),b,{scope:s});if(x){if(x.f!==void 0)o.f=x.f;if(x.S!==void 0)o.S=x.S}return o},
F=p=>{let c=p.c;if(!c)return c;if(c.S?.sc)return K(c,c.S.sc());let a=new AbortController,s={ac:a,ch:new Set,fn:[],cb:new Set,on:f=>s.ab?f(s.r):s.cb.add(f),abort:r=>{if(s.ab)return;s.ab=1;s.r=r;a.abort(r);for(let f of s.cb)try{f(r)}catch{}s.cb.clear()}};return K(c,s)},
U=(p,r)=>r?K(p.c,r.scope,r):F(p),
T=(c,m,f)=>{if(c?.S?.tm){let t=c.S.tm(m,f,c.f);return()=>{t.o=0}}let i=setTimeout(f,m>0?m:0);return()=>clearTimeout(i)},
D=async(p,l,r)=>{try{await p.dy(U(p,r),l.v)}catch{}l.s=5},
PW=p=>{while(p.w.length){let w=p.w.shift();if(!w.d)return w}return null},
GW=(p,w,l)=>{w.d=1;w.o();l.s=2;l.b=0;p.ls++;p.tb++;w.r({ok:1,l})},
FW=(w,e,m)=>{w.d=1;w.o();w.r({ok:0,e,m})},
HI=(p,l,c)=>{if(p.cl){l.s=3;D(p,l,null);return}let w=PW(p);if(w)GW(p,w,l);else{l.s=1;l.t=N(c);p.id.push(l)}},
OP=async(p,c)=>{let l={s:0,v:void 0,t:0,b:0};p.op++;try{let r=await p.o(c);p.op--;if(r?.ok===!0){l.v=r.value;return{ok:1,l}}l.s=5;return{ok:0,e:4,m:r?.error!=null?""+r.error:"open failed"}}catch(e){p.op--;l.s=5;return{ok:0,e:4,m:""+(e?.message??e)}}},
PM=(p,r)=>{while(!p.cl&&L(p)<p.mx){let w=PW(p);if(!w)break;let c=U(p,r);OP(p,c).then(x=>{if(!x.ok){if(!w.d)FW(w,x.e,x.m);PM(p,null);return}if(!w.d&&!p.cl)GW(p,w,x.l);else HI(p,x.l,c)})}},
PI=async(p,r)=>{let t=N(r||p.c);while(p.id.length){let l=p.id.pop();if(p.it>0&&t-l.t>=p.it){l.s=3;await D(p,l,r);continue}return l}return null},
BW=(sc,sg,to,oa,ot)=>{let ct=()=>{},da=()=>{};if(sg){if(sg.aborted){oa();return null}sg.addEventListener("abort",oa,{once:!0});da=()=>sg.removeEventListener("abort",oa)}if(to>0)ct=T(sc,to,ot);return()=>{ct();da()}};
export async function pool_make(sc,mn,mx,it,at,o,v,dy){
  if(![mn,mx,it,at].every(Number.isSafeInteger)||mn<0||mx<1||mn>mx||it<0||at<0)return{err_code:1,id:0,message:"Invalid pool configuration"};
  let pid=_n++,p={pid,c:sc,mn,mx,it,at,o,v,dy,op:0,id:[],ls:0,q:0,w:[],tb:0,tt:0,cl:0};
  M.set(pid,p);sc?.onExit?.(()=>pool_close(pid));
  let ic=F(p);
  for(let i=0;i<mn;i++){let r=await OP(p,ic);if(!r.ok){await pool_close(pid);return{err_code:r.e,id:0,message:r.m}}r.l.s=1;r.l.t=N(ic);p.id.push(r.l)}
  return{err_code:0,id:pid,message:""};
}
export async function pool_with_resource(sc,pid,uf,ff){
  let p=M.get(pid);if(!p||p.cl)return ff(3,"Pool is closed");
  return await sc.acquireRelease(
    async(uc,sg)=>{
      if(p.cl)return{e:3,m:"Pool is closed"};
      let l=await PI(p,uc);
      if(l){l.s=2;l.b=0;p.ls++;p.tb++;return l}
      if(L(p)<p.mx)return await new Promise((rs,rj)=>{
        let d=0,o=()=>{},E=(f,v)=>{if(d)return;d=1;o();f(v)},
        b=BW(sc,sg,p.at,()=>E(rj,sg.reason),()=>{if(d)return;p.tt++;E(rs,{e:2,m:"Acquire timeout"})});
        if(!b)return;o=b;let c=U(p,uc);
        OP(p,c).then(r=>{if(!r.ok){E(rs,{e:r.e,m:r.m});PM(p,null);return}if(!d&&!p.cl){r.l.s=2;r.l.b=0;p.ls++;p.tb++;E(rs,r.l)}else HI(p,r.l,c)});
      });
      return await new Promise((rs,rj)=>{
        let w={d:0,r:x=>rs(x.ok?x.l:{e:x.e,m:x.m}),o:()=>{}},
        b=BW(sc,sg,p.at,()=>{if(w.d)return;w.d=1;w.o();rj(sg.reason)},()=>{if(w.d)return;p.tt++;FW(w,2,"Acquire timeout")});
        if(!b)return;w.o=b;p.w.push(w);
      });
    },
    async(l,rc)=>{
      if(!l||l.e)return;p.ls--;let c=U(p,rc),ok=0;
      if(!p.cl&&!l.b)try{ok=!!await p.v(c,l.v)}catch{}
      if(p.cl||l.b||!ok){l.s=p.cl?3:4;if(!p.cl)p.q++;await D(p,l,c);if(!p.cl)PM(p,c);return}
      HI(p,l,c);
    },
    async(l,c)=>{
      if(l?.e)return ff(l.e,l.m);
      try{let v=await(uf.length>=2?uf(c,l.v):uf(l.v));if(c.aborted&&!v?._tautFail)l.b=1;return v}
      catch(e){if(e?._tautInterrupt||e?._tautTimeout||e?._tautDefect||c.aborted||!e?._tautFail)l.b=1;throw e}
    }
  );
}
export function pool_stats(pid){
  let p=M.get(pid);if(!p)return{opening:0,idle:0,leased:0,quarantined:0,waiters:0,total_borrows:0,total_timeouts:0};
  let w=0;for(let i=0;i<p.w.length;i++)if(!p.w[i].d)w++;
  return{opening:p.op,idle:p.id.length,leased:p.ls,quarantined:p.q,waiters:w,total_borrows:p.tb,total_timeouts:p.tt};
}
export async function pool_close(pid){
  let p=M.get(pid);if(!p||p.cl)return;p.cl=1;
  while(p.w.length){let w=p.w.shift();if(!w.d)FW(w,3,"Pool closed")}
  let c=F(p);while(p.id.length){let l=p.id.pop();l.s=3;await D(p,l,c)}
}
export const pool_is_closed=pid=>{let p=M.get(pid);return!p||!!p.cl};
