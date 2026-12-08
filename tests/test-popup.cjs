const fs=require('fs'),vm=require('vm'),assert=require('assert/strict');
let live={status:'idle'},sent=0;
const els=new Map();function el(id){if(!els.has(id))els.set(id,{style:{},addEventListener(){},value:'3000'});return els.get(id)}
const ctx={URL,AbortSignal,LatAmQueue:{listingEntry:()=>null},document:{getElementById:el},
fetch:async()=>({ok:true,json:async()=>({})}),chrome:{storage:{local:{get:async()=>({bulkStatus:{platform:'shein',status:'running'}}),set:async()=>{}}},
tabs:{query:async()=>[{id:5,url:'https://br.shein.com/list'}],sendMessage:async(id,msg,opts)=>{assert.equal(id,5);assert.equal(opts.frameId,0);if(msg.type==='LATAM_GET_SHEIN_STATUS')return {ok:!!live,status:live};assert.equal(msg.command.action,'start');sent++;return {ok:true}}}}};
vm.createContext(ctx);vm.runInContext(fs.readFileSync('chrome_extension/queue_core.js','utf8'),ctx);vm.runInContext(fs.readFileSync('chrome_extension/popup.js','utf8').replace(/refreshLoop\(\);\s*$/,''),ctx);
(async()=>{await ctx.refresh();assert.equal(el('bulk-start').disabled,false);await ctx.sendBulkCommand('start');assert.equal(sent,1);live={status:'running'};await ctx.refresh();assert.equal(el('bulk-start').disabled,true);live=null;await ctx.refresh();assert.match(el('page').textContent,/刷新/);console.log('PASS: stale running status, active tab start, active task, disconnected tab')})()


