const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const s=fs.readFileSync('chrome_extension/page_hook.js','utf8');
function part(a,b){return s.slice(s.indexOf('  '+a),s.indexOf('  '+b));}
let saved=JSON.stringify({running:true,page:1,captured:1,seenIds:['old'],visitedUrls:[],sourceKey:'/list?',maxItems:20});
let tick,mut,issue='challenge',sent=[],states=[];
const ctx={URL,location:{href:'https://br.shein.com/list'},sessionStorage:{getItem:()=>saved,setItem:(k,v)=>saved=v},
SHEIN_JOB_KEY:'test',SHEIN_PRODUCT_LINKS:'a',platformFromUrl:()=>'shein',sheinSourceKey:()=>'/list?',sheinPageIssue:()=>issue,sheinIssueMessage:x=>x,
document:{body:{},querySelector:()=>true},MutationObserver:class{constructor(f){mut=f} observe(){}},setTimeout:f=>(tick=f,1),
emitBulkStatus:s=>states.push(s),scrollSheinPage:async()=>['old','new'].map(goods_id=>({goods_id})),publishSheinDom:xs=>sent.push(...xs.map(x=>x.goods_id)),nextSheinPageTarget:()=>null};
vm.createContext(ctx);
vm.runInContext('let domTimer=0,bulkRunning=false,bulkRunId=0; const passiveSheinFingerprints=new Map();'+
part('function readSheinJob','function clearSheinJob')+part('function sheinFingerprint','function passiveSheinCapture')+
part('async function runSheinBulk','async function runBulk')+part('function initializeSheinPage','function initializePage')+'initializeSheinPage();',ctx);
(async()=>{tick();assert.equal(JSON.parse(saved).waitingForVerification,true);assert.deepEqual(sent,[]);
issue='';mut();tick();await new Promise(setImmediate);
assert.deepEqual(sent,['new']);assert.deepEqual(JSON.parse(saved).seenIds,['old','new']);assert.equal(states.at(-1),'done');
console.log('Passed: manual verification return resumes stored job and emits only unseen item.')})()

