const test=require("node:test");
const assert=require("node:assert/strict");
const {schedule,screen,evaluate,defaults,limits,keyOf,priceStress,feeRoom,bundle,reallocate}=require("../static/arrival_model.js");
const a={group:"背心",band:3,land:5,price:28.12,n:4};
const g={group:a.group,band:3,k:130,sell:90,cr:16,months:[{p50:8.65,p75:15},{p50:9.4,p75:16}]};
const bands=[0,15,20,25,30,35,40];
const dates=schedule("2026-12-31",60,7);
const groups=new Map([[keyOf(g),g]]);

test("One bag already contains the buying cost, prices and room are BRL",()=>{
  assert.deepEqual([11,12,13].map(p=>feeRoom(p,5,10)),[
    {balance:6,target:4.90},{balance:7,target:5.80},{balance:8,target:6.70}
  ]);
  assert.deepEqual(feeRoom(11.9,5,10),{balance:6.90,target:5.71});
  assert.equal(feeRoom(11.99,5,10).target,5.79);
  assert.equal(feeRoom(4.99,5,0).target,-0.01);
  for (const v of [0,-1,40,NaN,""]) assert.equal(feeRoom(v,5,10),null);
});
test("Do not spread inbound cost or count fixed costs twice when combining sales",()=>{
  assert.equal(bundle(12,5,2,"").gain,null);
  assert.deepEqual(bundle(12,5,2,4,1),{revenue:24,cost:10,perPack:2.5,gain:1.5,remaining:9,over:false});
  assert.equal(bundle(12,5,3,3).gain,2);
  assert.equal(bundle(12,5,2,1,2).gain,-0.5);
  assert.equal(bundle(12,5,1,4,1).gain,0);
  assert.equal(bundle(12,5,0,3),null);
  assert.equal(bundle(12,5,2,0).remaining,14);
  assert.deepEqual(reallocate(5,1000,1000,2000),{landed:4.5,saving:.5});
  assert.deepEqual(reallocate(5,1000,1000,500),{landed:6,saving:-1});
  assert.equal(reallocate(5,1000,0,1000),null);
  assert.equal(reallocate(5,5000,1000,1500),null);
  assert.equal(reallocate(5,"",1000,2000),null);
});
test("Real fees replace assumptions and must be provided before acceptance",()=>{
  const real={...defaults,manual:true};
  const bag={...a,group:"食品保鲜罩 · 100只",band:0,price:12,n:1};
  const sample={...g,group:bag.group,band:0};
  const calc=fee=>evaluate({...bag,fee},sample,real,bands);
  assert.equal(calc("").reason,"待核费用");
  assert.equal(calc("").margin,null);
  assert.equal(calc(7).reason,"无正贡献");
  assert.equal(calc(5.81).reason,"低于目标");
  assert.equal(calc(5.8).eligible,true);
  assert.equal(calc(6).margin,1);
  assert.equal(calc(0).margin,7);
  assert.equal(calc(-1).invalid,true);
  const m=new Map([[keyOf(bag),sample]]);
  assert.equal(screen([bag],m,real,dates,bands).fit.links,0);
  assert.equal(screen([{...bag,fee:5}],m,real,dates,bands).fit.links,1);
  assert.equal(evaluate({...bag,fee:5},sample,defaults,bands).eligible,false);
});

test("PVC material stress never assumes missing quotes are free inventory",()=>{
  assert.equal(priceStress(defaults,27.49,"").cap,4.90);
  assert.equal(priceStress(defaults,28.90,"").contribution,null);
  assert.equal(priceStress(defaults,28.90,5).cap,5.51);
  assert.equal(priceStress(defaults,28.90,5,10,5).cap,3.01);
  assert.equal(priceStress(defaults,27.49,5,10,5).cap,2.51);
  assert.equal(priceStress(defaults,30.90,5,10,5).cap,3.71);
  assert.equal(priceStress(defaults,30.90,5).cap,6.39);
  assert.equal(priceStress(defaults,39.90,8,10,5).contribution.toFixed(2),"2.41");
  assert.equal(priceStress(defaults,39.90,5).cap,10.33);
  assert.equal(priceStress(defaults,39.90,5,10,5).cap,6.87);
});

test("60 days, leap years, December rollover and late launch",()=>{
  assert.equal(dates.port,"2027-03-01");
  assert.equal(dates.sale,"2027-03-08");
  assert.equal(dates.deadline,"2026-12-24");
  assert.equal(dates.windows[0].delay,21);
  assert.equal(schedule("2027-12-31",60,7).port,"2028-02-29");
  assert.equal(schedule("2026-11-01",60,7).windows[1].month,"2027-01");
  assert.equal(schedule("2027-02-30",60,7),null);
  assert.equal(schedule("2027-01-01",0,7),null);
});
test("revenue, fees and positive-margins only, no blanks, wrong bands or thin samples",()=>{
  assert.equal(limits(defaults,28.12).cap,5.17);
  const evalRow=(v={},sample={})=>evaluate({...a,...v},{...g,...sample},defaults,bands);
  assert.equal(evalRow({land:5.17}).eligible,true);
  assert.equal(evalRow({land:5.18}).eligible,false);
  for(const land of ["",null,NaN,-1,0,10]) assert.equal(evalRow({land}).eligible,false);
  for(const price of [24,30,40,NaN]) assert.equal(evalRow({price}).eligible,false);
  for(const params of [{k:9},{sell:5},{cr:70},{k:0}]) assert.equal(evalRow({},params).eligible,false);
  assert.equal(evalRow({n:131}).eligible,false);
  assert.equal(evalRow({n:1.1}).eligible,false);
});
test("Unknown landed cost is stress-only. One thousand still fails.",()=>{
  const result=screen([{...a,land:""}],groups,defaults,dates,bands);
  assert.equal(result.target,1633);
  assert.equal(result.tests[0][1].daily[0].low,14);
  assert.equal(result.fit.links,0);
  assert.equal(result.fit.missing,61061);
  const exact=screen([a],groups,{...defaults,existing:1000,real:0},dates,bands);
  assert.equal(exact.fit.passes,false);
  assert.equal(exact.fit.missing,61);
});
test("Cover both opening days and overhead before passing, count baseline once",()=>{
  const s={...defaults,existing:990};
  const calculate=(extra={},window=dates)=>screen([a],groups,{...s,...extra},window,bands).fit;
  const x=calculate();
  assert.equal(x.daily[0].low,1004);
  assert.equal(x.missing,77);
  assert.equal(x.passes,false);
  const ready=schedule("2026-12-31",60,0);
  assert.equal(calculate({},ready).passes,true);
  assert.equal(calculate({overhead:500},ready).passes,false);
  assert.equal(calculate({},schedule("2026-12-31",60,75)).daily[1].low,null);
  assert.equal(screen([a],new Map(),s,ready,bands).fit.links,0);
});
