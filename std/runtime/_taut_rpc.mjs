let O=Object,A=Array.isArray,S=String,B=v=>!!v&&typeof v=="object",
hw=(o,k)=>O.prototype.hasOwnProperty.call(o,k),
BP=/^(?:__proto__|constructor|prototype)$/,
DEC_RE=/^-?(?:0|[1-9]\d*)(?:\.(\d+))?$/,
MIN_SI=-9007199254740991n,MAX_SI=9007199254740991n,
MAX_DEPTH=32,MAX_NODES=250000,MAX_BYTES=33554432,
E=(n,f)=>class extends Error{constructor(a,m){super(m??(typeof a=="string"?a:a?.tag??a?._kind??n));this.name="Taut"+n;this["_taut"+n]=1;f?this.tag=a:this.error=a}};
export const TautDefect=E("Defect",1),TautFail=E("Fail",0);
let D=(t,m)=>new TautDefect(t,m);
export class WireNumber{
  constructor(kind,lexeme,bigintValue){
    this.kind=kind;
    this.lexeme=lexeme;
    if(bigintValue!==void 0)this.bigint=bigintValue;
    O.freeze(this);
  }
  toString(){return this.lexeme;}
  valueOf(){return this.kind=="int"&&this.bigint!==void 0?this.bigint:Number(this.lexeme);}
  // The value as a Float64, for decoders in modules that do not import this one. JSON text cannot name a symbol.
  get[Symbol.for("taut.float")](){let n=Number(this.lexeme);return Number.isFinite(n)?n:void 0;}
}
let utf8Len=s=>{let n=0;for(let i=0;i<s.length;i++){let c=s.charCodeAt(i);if(c<0x80)n++;else if(c<0x800)n+=2;else if(c>=0xd800&&c<=0xdbff&&i+1<s.length){let c2=s.charCodeAt(i+1);if(c2>=0xdc00&&c2<=0xdfff){n+=4;i++;continue}n+=3}else n+=3}return n},
TD=typeof TextDecoder=="function"?new TextDecoder("utf-8",{fatal:true}):null,
hP=(v,s=new WeakSet,d=0,ct={n:0})=>{
  if(d>MAX_DEPTH)return 1;
  if(++ct.n>MAX_NODES)return 1;
  if(!B(v)||v instanceof WireNumber||s.has(v))return 0;
  s.add(v);
  if(A(v))return v.some(x=>hP(x,s,d+1,ct));
  return O.getOwnPropertyNames(v).some(k=>BP.test(k)||hP(v[k],s,d+1,ct));
};
export function parseBoundedJson(input,opts={}){
  let maxDepth=opts.maxDepth??MAX_DEPTH,maxNodes=opts.maxNodes??MAX_NODES,maxBytes=opts.maxBytes??MAX_BYTES,
    mode=opts.preserveLexemes?"lexeme":(opts.numberMode??"wire"),s;
  if(input instanceof Uint8Array){
    if(input.byteLength>maxBytes)throw D("PayloadTooLarge","JSON exceeds maxBytes");
    if(!TD)throw D("InvalidJson","TextDecoder unavailable");
    try{s=TD.decode(input)}catch{throw D("InvalidJson","Invalid UTF-8")}
  }else if(typeof input=="string"){
    if(input.length>maxBytes||(input.length*3>maxBytes&&utf8Len(input)>maxBytes))
      throw D("PayloadTooLarge","JSON exceeds maxBytes");
    s=input;
  }else throw D("InvalidJson","Expected string or Uint8Array");
  let pos=0,len=s.length,nodes=0,
  ws=()=>{while(pos<len){let c=s.charCodeAt(pos);if(c==32||c==9||c==10||c==13)pos++;else break}},
  hex=i=>{let c=s.charCodeAt(i);return c>=48&&c<=57?c-48:c>=65&&c<=70?c-55:c>=97&&c<=102?c-87:-1},
  pStr=()=>{
    pos++;let st=pos,out="";
    while(pos<len){
      let c=s.charCodeAt(pos);
      if(c==34){let r=out?out+s.slice(st,pos):s.slice(st,pos);pos++;return r}
      if(c<32)throw D("InvalidJson","Control character in string");
      if(c==92){
        out+=s.slice(st,pos);pos++;
        if(pos>=len)throw D("InvalidJson","Unterminated escape");
        let e=s.charCodeAt(pos++);
        if(e==34)out+='"';else if(e==92)out+="\\";else if(e==47)out+="/";
        else if(e==98)out+="\b";else if(e==102)out+="\f";else if(e==110)out+="\n";
        else if(e==114)out+="\r";else if(e==116)out+="\t";
        else if(e==117){
          if(pos+4>len)throw D("InvalidJson","Bad unicode escape");
          let h0=hex(pos),h1=hex(pos+1),h2=hex(pos+2),h3=hex(pos+3);
          if((h0|h1|h2|h3)<0)throw D("InvalidJson","Bad unicode escape");
          out+=String.fromCharCode((h0<<12)|(h1<<8)|(h2<<4)|h3);
          pos+=4;
        }else throw D("InvalidJson","Invalid escape");
        st=pos;continue;
      }
      pos++;
    }
    throw D("InvalidJson","Unterminated string");
  },
  pNum=()=>{
    let st=pos,dec=0;
    if(s.charCodeAt(pos)==45)pos++;
    if(pos>=len)throw D("InvalidJson","Invalid number");
    let c=s.charCodeAt(pos);
    if(c==48){
      pos++;
      if(pos<len){let n=s.charCodeAt(pos);if(n>=48&&n<=57)throw D("InvalidJson","Leading zero")}
    }else if(c>=49&&c<=57){
      pos++;while(pos<len){let n=s.charCodeAt(pos);if(n>=48&&n<=57)pos++;else break}
    }else throw D("InvalidJson","Invalid number");
    if(pos<len&&s.charCodeAt(pos)==46){
      dec=1;pos++;let f0=pos;
      while(pos<len){let n=s.charCodeAt(pos);if(n>=48&&n<=57)pos++;else break}
      if(pos==f0)throw D("InvalidJson","Trailing decimal point");
    }
    if(pos<len&&(s.charCodeAt(pos)==101||s.charCodeAt(pos)==69)){
      dec=1;pos++;
      if(pos<len&&(s.charCodeAt(pos)==43||s.charCodeAt(pos)==45))pos++;
      let e0=pos;
      while(pos<len){let n=s.charCodeAt(pos);if(n>=48&&n<=57)pos++;else break}
      if(pos==e0)throw D("InvalidJson","Empty exponent");
    }
    let lex=s.slice(st,pos);
    if(dec)return new WireNumber("decimal",lex);
    let bi=BigInt(lex);
    if(mode=="lexeme")return new WireNumber("int",lex,bi);
    if(mode=="bigint")return bi;
    return bi>=MIN_SI&&bi<=MAX_SI?Number(bi):bi;
  },
  pArr=d=>{
    if(d>maxDepth)throw D("DepthLimitExceeded","JSON depth limit exceeded");
    pos++;ws();
    let a=[];
    if(pos<len&&s.charCodeAt(pos)==93){pos++;return a}
    for(;;){
      a.push(pVal(d));ws();
      if(pos>=len)throw D("InvalidJson","Unterminated array");
      let c=s.charCodeAt(pos);
      if(c==44){pos++;ws();continue}
      if(c==93){pos++;return a}
      throw D("InvalidJson","Expected ',' or ']'");
    }
  },
  pObj=d=>{
    if(d>maxDepth)throw D("DepthLimitExceeded","JSON depth limit exceeded");
    pos++;ws();
    let o={};
    if(pos<len&&s.charCodeAt(pos)==125){pos++;return o}
    for(;;){
      if(pos>=len||s.charCodeAt(pos)!=34)throw D("InvalidJson","Expected string key");
      let k=pStr();
      if(BP.test(k))throw D("PrototypePollution","Forbidden property: "+k);
      ws();
      if(pos>=len||s.charCodeAt(pos)!=58)throw D("InvalidJson","Expected ':'");
      pos++;ws();
      o[k]=pVal(d);
      ws();
      if(pos>=len)throw D("InvalidJson","Unterminated object");
      let c=s.charCodeAt(pos);
      if(c==44){pos++;ws();continue}
      if(c==125){pos++;return o}
      throw D("InvalidJson","Expected ',' or '}'");
    }
  },
  pVal=d=>{
    if(++nodes>maxNodes)throw D("NodeLimitExceeded","JSON node limit exceeded");
    ws();
    if(pos>=len)throw D("InvalidJson","Unexpected end of JSON");
    let c=s.charCodeAt(pos);
    if(c==123)return pObj(d+1);
    if(c==91)return pArr(d+1);
    if(c==34)return pStr();
    if(c==116){if(s.startsWith("true",pos)){pos+=4;return true}throw D("InvalidJson","Invalid literal")}
    if(c==102){if(s.startsWith("false",pos)){pos+=5;return false}throw D("InvalidJson","Invalid literal")}
    if(c==110){if(s.startsWith("null",pos)){pos+=4;return null}throw D("InvalidJson","Invalid literal")}
    if(c==45||(c>=48&&c<=57))return pNum();
    throw D("InvalidJson","Unexpected token");
  };
  ws();
  let v=pVal(0);
  ws();
  if(pos!==len)throw D("InvalidJson","Trailing characters");
  return v;
}
export function decodeWireJson(input,opts){return parseBoundedJson(input,opts);}
export function parseWireInt(v){
  if(typeof v=="bigint")return v;
  if(typeof v=="number"&&Number.isSafeInteger(v))return BigInt(v);
  if(v instanceof WireNumber&&v.kind=="int")return v.bigint??BigInt(v.lexeme);
  throw D("InvalidInt","Expected exact integer");
}
export function parseWireDecimal(v,scale){
  let lex=typeof v=="string"?v:v instanceof WireNumber?v.lexeme:typeof v=="bigint"?S(v):typeof v=="number"&&Number.isSafeInteger(v)?S(v):null;
  if(lex===null)throw D("InvalidDecimal","Expected decimal lexeme");
  let m=DEC_RE.exec(lex);
  if(!m)throw D("InvalidDecimal","Malformed decimal lexeme: "+lex);
  if(scale!=null&&m[1]&&m[1].length>scale)throw D("InvalidDecimal","Decimal scale exceeded");
  return lex;
}
let ser=(v,seen)=>{
  if(v===null)return "null";
  let t=typeof v;
  if(t=="boolean")return v?"true":"false";
  if(t=="number")return !Number.isFinite(v)?"null":O.is(v,-0)?"0":Math.abs(v)>9007199254740991?v.toExponential():S(v); // a BigInt is written in full
  if(t=="bigint")return S(v);
  if(t=="string")return JSON.stringify(v);
  if(t=="undefined"||t=="function"||t=="symbol")return void 0;
  if(v instanceof WireNumber)return v.lexeme;
  if(typeof v.toJSON=="function"){v=v.toJSON();return ser(v,seen)}
  if(seen.has(v))throw new TypeError("Converting circular structure to JSON");
  seen.add(v);
  try{
    if(A(v)){
      let out="[";
      for(let i=0;i<v.length;i++){
        if(i)out+=",";
        let el=ser(v[i],seen);
        out+=el===void 0?"null":el;
      }
      return out+"]";
    }
    let ks=O.keys(v),out="{",first=1;
    for(let i=0;i<ks.length;i++){
      let k=ks[i],val=ser(v[k],seen);
      if(val===void 0)continue;
      if(!first)out+=",";
      first=0;
      out+=JSON.stringify(k)+":"+val;
    }
    return out+"}";
  }finally{seen.delete(v)}
};
export const rpcJsonStringify=v=>ser(v,new Set),
rpcJsonParse=(s,opts)=>decodeWireJson(s,opts);
let S_ESC={"<":"\\u003c",">":"\\u003e","&":"\\u0026","\u2028":"\\u2028","\u2029":"\\u2029"};
export const escapeScriptText=s=>S(s??"").replace(/[<>&\u2028\u2029]/g,c=>S_ESC[c]),
escapeScriptJson=v=>escapeScriptText(rpcJsonStringify(v)??"null");
export function createRemoteClient(ep,o={}){let {transport:tr,fetchImpl:fi=globalThis.fetch,headers:hd={},credentials:cr,decode:d0}=o;return{async call(fn,args,co={}){let sg=co.signal??o.signal,dec=co.decode??d0,ff;if(sg?.aborted)throw D("AbortError");let pl={fn,args},r;try{r=tr?await tr(ep,pl,{signal:sg,headers:hd}):await fi(ep,{method:"POST",headers:(ff=globalThis.__tautFiles?.form(pl,rpcJsonStringify))?hd:{"content-type":"application/json",...hd},body:ff??rpcJsonStringify(pl),signal:sg,...cr?{credentials:cr}:{}}).then(async x=>{let t=await x.text(),b;try{b=decodeWireJson(t)}catch{if(!x.ok)throw D("TransportError",""+x.status);throw D("TransportError","InvalidJson")}if(!x.ok){if(B(b)&&b.ok===false&&(x.status===422||b.status===422)&&"error"in b)throw new TautFail(b.error);throw D("TransportError",""+x.status)}return b})}catch(e){throw e?._tautDefect||e?._tautFail?e:D("TransportError",S(e?.message??e))}if(!B(r))throw D("TransportError");if(r.ok===true)return dec?dec(r.value):r.value;if(r.ok===false)throw r.defect?D(r.defect):new TautFail(r.error);throw D("TransportError")}}}
export function createRemoteHandler({name,aliases,validateArgs:va,checkAuth:ca,impl,encodeResult:er,acceptsFiles}){let J=(st,e)=>({ok:false,status:st,error:e});return O.assign(async(rq,cx={})=>{let a;try{if(!B(rq)||A(rq)||hP(rq))return J(400,"InvalidInput");if((name||A(aliases)&&aliases.length)&&rq.fn!==name&&!(A(aliases)&&aliases.includes(rq.fn)))return J(400,"UnknownRemoteFn");a=hw(rq,"args")?rq.args:rq;let v=va?va(a):a;if(v===false||v?.ok===false)return J(400,"InvalidInput");a=v?.ok===true?v.value:v}catch{return J(400,"InvalidInput")}if(ca)try{let r=await ca(cx,a);if(r===false||r?.ok===false)return J(403,"Unauthorized")}catch{return J(403,"Unauthorized")}try{let x=await impl(a,cx);return x?._tautFail?J(422,x.error??x.message):{ok:true,status:200,value:er?er(x):x}}catch(e){return e?._tautFail?J(422,e.error??e.message):O.defineProperty({ok:false,status:500,defect:"InternalError"},"cause",{value:e})}},{acceptsFiles})}
