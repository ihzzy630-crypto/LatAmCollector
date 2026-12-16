const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
require("../chrome_extension/queue_core.js");
const queue = globalThis.LatAmQueue;
const script = fs.readFileSync("chrome_extension/recheck.js","utf8");
const storage = () => {
  const state = {};
  return {get:async k=>({[k]:structuredClone(state[k])}), set:async data=>Object.assign(state,structuredClone(data)),
    remove:async k=>delete state[k]};
};

test("recheck respects queue, receipts, restart, verification and pause", async()=>{
  let now=1000000, busy=true, url="about:blank", opens=0, plans=0;
  const local=storage(), session=storage(), event={addListener(){}};
  const chrome={storage:{local,session},runtime:{onStartup:event,onInstalled:event},
    tabs:{create:async()=>({id:9}),get:async()=>({id:9,url}),update:async(id,next)=>{url=next.url;opens++}},
    alarms:{onAlarm:event,create:async()=>{},clear:async()=>{}}};
  const context={API_URL:"http://127.0.0.1:8765/api/capture",chrome,queue,URL,AbortSignal,Date:class extends Date {static now(){return now}},
    navigator:{locks:{request:(_,task)=>task(),query:async()=>({held:busy?[{name:"latam-shopee-queue"}]:[]})}},
    fetch:async url=>({ok:true,json:async()=>{
      if(url.pathname.endsWith("plan")) {
        plans++;
        return {days:3,total:190000,favorites:["/product/1/2"],pages:["/Produtos-cat.12345?sortBy=sales&page=0"]};
      }
      return [];
    }})};
  const load=()=>vm.runInNewContext(script.replace("return {toggle,worker","return {tick,toggle,worker")+";recheck",{...context});
  let api=load();
  await api.toggle(true);
  assert.equal(opens,0);
  busy=false;
  await api.tick();
  assert.equal(opens,1);
  const data={source_url:"https://shopee.com.br/api/v4/pdp/get_pc",page_url:url,payload:{data:{item:{shop_id:1,item_id:2}}}};
  const send=id=>api.receipt({tab:{id}},data,{checked:1});
  await send(10);await api.tick();
  assert.equal(opens,1);
  await api.blocked();
  await send(9);await send(9);
  const status=async()=>(await local.get("leidaRecheck")).leidaRecheck;
  assert.equal((await status()).checked,1);
  assert.equal((await status()).enabled,false);
  api=load();
  await api.toggle(true);
  assert.equal(plans,1);
  assert.equal(opens,2);
  assert.match(url,/cat\.12345/);
  url="https://shopee.com.br/verify/captcha";
  await api.tick();
  assert.equal((await status()).enabled,false);
  now+=3*86400000;
  await api.tick();
  assert.equal(opens,2);
  await api.toggle(true);
  assert.equal(plans,2);
  await api.toggle(false);
  await api.tick();
  assert.equal(opens,3);
});
