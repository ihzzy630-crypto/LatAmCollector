// Unit prices and costs in BRL. Demand samples represent units, never orders.
import {landedLimits,platformDefaults,logistics,measure} from "./platform_costs.js?v=0.10.51";
export const GOAL = 1001;
export const specs = [
  ["days", "在途天数", 60, 1, 365, 1], ["buffer", "清关上架天数", 7, 0, 90, 1],
  ["existing", "原有低谷单 / 日", 0, 0, 1000000, 1], ["aim", "目标贡献率 %", 10, 0, 99],
  ["ticket", "每单件数", 1.2, 1, 100], ["valid", "有效订单 %", 92, 1, 100],
  ["weak", "低谷 / 日均 %", 80, 1, 100], ["real", "达到同行水平 %", 70, 0, 100],
  ["ads", "广告 %", platformDefaults.shopee.ads, 0, 100], ["tax", "税费 %", platformDefaults.shopee.tax, 0, 100],
  ["loss", "到仓货损 %", logistics.loss, 0, 100], ["ops", "仓库操作 / 件", logistics.warehouse, 0, 1000],
  ["overhead", "新增固定费 / 日", 0, 0, 1000000],
];
export const defaults = Object.fromEntries(specs.map(([k,,v]) => [k,v]));
export const examples = [["洗衣机防护罩",3],["自动雨伞",4],["防水床垫保护罩",3],["16合1切菜器",4]];
export const keyOf = g => g.group + "/" + g.band;
const dateOf = d => d.toISOString().slice(0,10);
const shift = (day,n) => new Date(+day + n*86400000);
const down = x => Math.floor(x + 1e-8);
const cents = x => down(x * 100) / 100;
const months = [0,1];

export function schedule(send, days, buffer) {
  const sent = new Date(send + "T00:00:00Z");
  if (!Number.isFinite(+sent) || dateOf(sent) !== send || !Number.isInteger(days) ||
      !Number.isInteger(buffer) || days < 1 || days > 365 || buffer < 0 || buffer > 90) return null;
  const port = shift(sent, days), sale = shift(port, buffer);
  const start = i => new Date(Date.UTC(port.getUTCFullYear(), port.getUTCMonth()+i, 1));
  const windows = months.map(i => {
    const span = (start(i+1)-start(i))/86400000;
    const lost = bonus => Math.max(0, Math.min(span, (shift(sale,bonus)-start(i))/86400000));
    return {month:dateOf(start(i)).slice(0,7), span, lost:lost(0), delay:lost(14)};
  });
  return {port:dateOf(port), sale:dateOf(sale), late:dateOf(shift(sale,14)),
    deadline:dateOf(shift(start(0), -days-buffer)), windows};
}

export function rate(s) {
  return (s.ads+s.tax)/100;
}

export function limits(s, price) {
  return landedLimits("shopee",price,s,s.ops,s.loss,s.aim) ??
    {before:null, factor:null, balance:null, cap:null};
}

// BRL only. Landed cost already includes buying the goods. A budget is not profit.
export function feeRoom(price, landed, aim) {
  if (![price,landed,aim].every(Number.isFinite) || price<=0 || price>=40 ||
      landed<=0 || aim<0 || aim>=100) return null;
  return {balance:cents(price-landed), target:cents(price*(1-aim/100)-landed)};
}

// A confirmed per-order charge is shared. Inbound cost still applies to every pack.
export function bundle(price, landed, count, fixed, extra=0) {
  if (!Number.isInteger(count) || count<1 || !Number.isFinite(landed) || landed<=0 ||
      !Number.isFinite(price) || price<=0) return null;
  const revenue=Math.round(price*count*100)/100;
  const known=Number.isFinite(fixed) && fixed>=0 && Number.isFinite(extra) && extra>=0;
  const fees=known ? fixed+(count-1)*extra : null;
  return {revenue, cost:landed*count, perPack:known ? fees/count : null,
    gain:known ? (count-1)*(fixed-extra)/count : null,
    remaining:known ? cents(revenue-landed*count-fees) : null, over:revenue>=40};
}

// A fixed inbound bill can be spread only across sellable packs of the same type.
export function reallocate(landed, bill, before, after) {
  if (!Number.isFinite(landed) || landed<=0 || !Number.isFinite(bill) || bill<0 ||
      !Number.isInteger(before) || !Number.isInteger(after) || before<1 || after<1 || bill>=landed*before) return null;
  const saving=bill/before-bill/after;
  return {landed:landed-saving,saving};
}

export function risk(g) {
  if (!g?.k) return "缺月销";
  if (g.group?.startsWith("洗衣机罩 · ") && /待核|Vinil/.test(g.group)) return "材质或开口待核";
  if (g.k < 10 || g.sell < 6) return "样本偏少";
  if (g.cr >= 70) return "头部集中";
  if (!g.months.every(m => m.p50 > 0)) return "中位无量";
  return "";
}

const round = x=>Math.round(x*100+1e-8)/100;
const hasCost = a=>Number.isFinite(a.land)&&a.land>0;
const additions = (a,s)=>hasCost(a)?round(a.land*s.loss/100+s.ops):null;
const allIn = (a,s)=>!hasCost(a)?null:a.inclusive?a.land:round(a.land+additions(a,s));

// A bare quote's manual fee already includes damage and handling. Split once,
// using the recorded amount, or the template for matching pre-R5 quotes.
export function changeBasis(a,inclusive,s){
  const next={...a,inclusive,feeVerified:false,forceRisk:false};
  if(a.inclusive===inclusive||!Number.isFinite(a.fee))return next;
  const extras=additions(a,s);
  const known=Number.isFinite(a.feeExtras)?a.feeExtras:extras;
  const expected=hasCost(a)?measure("shopee",a.price,1,s):null;
  const matched=expected&&known!=null&&round(a.price-expected.net+known)===a.fee;
  if(a.feeReview||extras==null||(!a.inclusive&&(!matched&&!Number.isFinite(a.feeExtras)||a.fee<known))){
    next.feeReview=true;
    delete next.feeExtras;
  }else{
    next.fee=round(a.fee+(inclusive?-known:extras));
    next.feeExtras=inclusive?0:extras;
  }
  return next;
}

export function updatedQuote(a,price,box,trial,s){
  const {boxes,qty,weight,volume,cost,route,perSet=1,pieces=qty,pack}=box;
  const original=a.ship?.original??(a.ship?round(a.ship.qty*a.ship.cost):round(qty*cost));
  return {...changeBasis(a,true,s),price,land:cost,trial:[...trial],
    ship:{boxes,qty,weight,volume,cost,route,perSet,pieces,pack,original}};
}

function reviewFee(a,s){
  const benchmark=s.manual&&s.checkFees&&Number.isFinite(a.fee)?measure("shopee",a.price,1,s)?.platform:null;
  const lowFee=benchmark!=null && round(a.fee)<round(benchmark);
  return {benchmark,lowFee,pendingFee:s.manual===true&&(a.feeReview===true||lowFee&&a.feeVerified!==true)};
}

export function evaluate(a, g, s, bands, trial=[10,5]) {
  const {price,n,land,fee} = a;
  const validPrice = Number.isFinite(price) && price > 0 && price < 40 &&
    price >= bands[a.band] && price < bands[a.band+1] && Math.abs(price*100-Math.round(price*100)) < 1e-6;
  const validCount = Number.isInteger(n) && n >= 1 && n <= 500;
  const known = land !== "" && land != null;
  const hasFee = fee!=="" && fee!=null;
  const invalid = !validPrice || !validCount || (known && (!Number.isFinite(land) || land <= 0 ||
      Math.abs(land*100-Math.round(land*100)) > 1e-6)) || (s.manual && hasFee &&
      (!Number.isFinite(fee) || fee<0 || Math.abs(fee*100-Math.round(fee*100))>1e-6));
  const {benchmark,lowFee,pendingFee}=reviewFee(a,s);
  const before=price-fee;
  const costs = !s.manual ? limits(a.inclusive ? {...s,ops:0,loss:0} : s, price) : hasFee ?
    {before,balance:cents(before),cap:cents(before-price*s.aim/100)} :
    {before:null,balance:null,cap:null};
  const margin = known && !invalid && !pendingFee && costs.before!=null ? costs.before-land*(costs.factor??1) : null;
  const thin = !g || g.k < 10 || g.sell < 6;
  const reason = invalid ? "修正输入" : !g ? "样本过期" : !g.k ? "缺月销" :
    !known ? "待报价" : pendingFee ? "销售费待核" : margin==null ? "待核费用" : margin <= 1e-8 ? "无正贡献" : land > costs.cap ? "低于目标" :
    n > g.k ? "超样本数" : risk(g);
  const rule=a.trial??trial, total=allIn(a,s);
  const stressMargin=margin==null?null:quoteTest(a,s,rule)?.stress.contribution??null;
  const blocked=!reason&&(stressMargin==null||stressMargin< -1e-8&&!a.forceRisk);
  return {...a, ...costs, g, thin, known, margin, invalid, benchmark, lowFee, pendingFee,
    reason:reason||(blocked?(stressMargin==null?"压力待核":"压力亏损"):""),
    total,rule,stressMargin,normal:!reason,usable:!invalid&&Boolean(g?.k),eligible:!reason&&!blocked};
}

// The full plan is for stress testing only. Only rows with confirmed inputs and
// sufficient coverage may enter the screened portfolio. Round after aggregation.
export function scenario(rows, s, timing, level="p50", reach=s.real, delay=false) {
  const active = rows.filter(r=>r.usable);
  const sales = reach/100 * s.valid/100;
  const lowOrder = sales / s.ticket * s.weak/100;
  const daily = months.map(i => {
    const quantity = r => r.n*r.g.months[i][level];
    const units = active.reduce((sum,r)=>sum+quantity(r),0);
    const avg = down(units*sales/s.ticket);
    const low = down(s.existing+units*lowOrder);
    const period = timing.windows[i], lost = delay ? period.delay : period.lost;
    const count = period.span - lost;
    const margin = active.some(r=>r.margin==null) ? null :
      active.reduce((v,r)=>v+quantity(r)*r.margin,0)*sales;
    const profit = margin==null || !count || !active.length ? null : margin*s.weak/100-s.overhead;
    const minimum = lost ? s.existing : low;
    return {avg, low:count ? low : null, minimum, count, lost, profit,
      full:count && margin!=null && active.length ? (margin-s.overhead)*count : null,
      missing:Math.max(0,GOAL-s.existing)*lost+Math.max(0,GOAL-low)*count};
  });
  const missing = daily.reduce((sum,d)=>sum+d.missing,0);
  const selling = daily.filter(d=>d.count);
  const gap = Math.max(0,GOAL-(selling.length ? Math.min(...selling.map(d=>d.low)) : s.existing));
  const links = active.reduce((n,r)=>n+r.n,0);
  const positive = links>0 && selling.length>0 && selling.every(d=>d.profit != null && d.profit>1e-8);
  return {daily, missing, gap, links, positive, passes:positive && missing===0};
}

// A price stress only changes contribution, never the demand of another band.
export function priceStress(s, price, cost, discount=0, extraAds=0) {
  const netPrice = Math.round(price*(100-discount)+1e-8)/100;
  const v = limits({...s, ads:s.ads+extraAds},netPrice);
  const contribution = cost>0 && v.before!=null ? v.before-cost*v.factor : null;
  return {...v, price:netPrice, contribution,
    percent:contribution==null ? null : 100*contribution/netPrice};
}

// The category filter uses an all-in cost, unlike the plan's inbound quotes.
export function categoryStress(s, price, total, discount=10, extraAds=5) {
  if (!feeRoom(price,total,s.aim) || ![discount,extraAds,s.ads,s.tax].every(v=>Number.isFinite(v) && v>=0) ||
      discount>=100 || s.ads+extraAds>100 || rate(s)>=1) return null;
  const rates={...s,loss:0,ops:0};
  const base=priceStress(rates,price,total);
  const stress=priceStress(rates,price,total,discount,extraAds);
  if (base.contribution==null || stress.contribution==null) return null;
  return {base,stress,verdict:verdictOf(stress,s.aim)};
}
function verdictOf(stress,aim){
  return stress.contribution < -1e-8 ? "压力下亏损" :
    Math.abs(stress.contribution)<=1e-8 ? "刚好保本" :
    stress.percent+1e-8<aim ? "低于目标" : "压力下达标";
}

// Manual settlement anchors the base, only the difference in simulated
// platform, tax and advertising fees is applied at the discounted price.
export function quoteTest(a,s,trial=[10,5]){
  const total=allIn(a,s);
  const pair=categoryStress(s,a.price,total,...trial);
  if(!pair)return null;
  if(!s.manual)return {...pair,total};
  if(!Number.isFinite(a.fee)||a.fee<0||reviewFee(a,s).pendingFee)return null;
  const offset=pair.base.contribution-(a.price-a.fee-a.land);
  for(const v of [pair.base,pair.stress]){
    v.before-=offset;
    v.balance=cents(v.before);
    v.cap=cents(v.before-v.price*s.aim/100);
    v.contribution=v.before-total;
    v.percent=100*v.contribution/v.price;
  }
  return {...pair,total,verdict:verdictOf(pair.stress,s.aim)};
}

// Use the Brazilian observation date. A price refresh alone cannot renew a sales sample.
const freshDays=7;
function salesAge(day,asOf) {
  const n=(Date.parse(asOf)-Date.parse(day))/86400000;
  return Number.isInteger(n) && n>=0?n:null;
}
function salesWarning(g,asOf,p) {
  if(p){
    if(p.estimated)return "月销仅有估算值";
    if(!Number.isFinite(p.units))return "无明确月销";
    const days=salesAge(p.day,asOf);
    if(days==null)return "月销日期不明";
    if(days>freshDays)return "月销已 "+days+" 天未更新";
  }
  if(!g?.k)return "";
  let fresh=0,known=0,newest=Infinity;
  for(const [day,n] of g.sales_days||[]){
    const age=salesAge(day,asOf);
    if(age==null)continue;
    known+=n;
    newest=Math.min(newest,age);
    if(age<=freshDays)fresh+=n;
  }
  if(known!==g.k)return "同组月销日期待核";
  if(fresh===0)return (p?"同组":"")+"月销已 "+newest+" 天未更新";
  if(fresh*2<=g.k)return "同组 "+(g.k-fresh)+"/"+g.k+" 条月销超 "+freshDays+" 天";
  return "";
}

function costWarning(test,aim){
  if(!test)return "费用待核，无法测算";
  const {base,stress}=test;
  const loss=v=>Math.abs(v)<.005?"不足 R$0.01":"R$"+Math.abs(v).toFixed(2);
  const items=[];
  if(base.contribution< -1e-8)items.push("平时亏 "+loss(base.contribution));
  else if(base.contribution<=1e-8)items.push("平时仅保本");
  if(stress.contribution< -1e-8)items.push("压力亏 "+loss(stress.contribution));
  else if(stress.contribution<=1e-8)items.push("压力仅保本");
  else if(stress.percent+1e-8<aim){
    const actual=stress.percent.toFixed(1);
    items.push("压力贡献率 "+(+actual<aim?actual+"% < ":"低于 ")+aim+"%");
  }
  return items.join("，");
}

// A catalog comparison uses the listing price. Only supply and competition are shared.
export function shortlist(g,s,total,discount,extra,asOf,product=null,
  test=categoryStress(s,product?product.price:g?.price,total,discount,extra)) {
  const riskText=risk(g);
  const months=g?.months||[];
  const weak=months.length?Math.min(...months.map(m=>m.p50??0)):0;
  const without=months.length && months.every(m=>Number.isFinite(m.without_top)) ?
    Math.min(...months.map(m=>m.without_top)) : null;
  const fragile=without!=null && weak>0 && without<weak/2;
  const evidence=!riskText && !fragile && without!=null;
  const warnings=[];
  const fees=costWarning(test,s.aim);
  if(fees)warnings.push(fees);
  if(product?.units===0 && !product.estimated)warnings.push("本款月销为 0");
  if(!g?.k)warnings.push(g?"同组缺月销":"无可比同价组");
  else {
    if(g.cr>=70)warnings.push("前五店占 "+g.cr+"%");
    else if(!Number.isFinite(g.cr) && g.sell)warnings.push("竞争占比待核");
    if(fragile)warnings.push("去首店后弱月降 "+Math.round(100*(1-without/weak))+"%");
    if(g.k<10)warnings.push("仅 "+g.k+" 条月销");
    if(g.sell<6)warnings.push("动销 "+g.sell+" 店");
    if(riskText==="材质或开口待核")warnings.push(riskText);
    if(!weak)warnings.push("同组弱月无量");
    else if(without==null && g.sell>=6)warnings.push("首店影响待核");
  }
  const age=asOf?salesWarning(g,asOf,product):"";
  if(age)warnings.push(age);
  const pick=evidence && !warnings.length;
  const reason=warnings.join(" · ") || (pick?"优先询价":"样本待核");
  return {g,test,weak,without,fragile,evidence,riskText,reason,pick,warnings};
}

function budgetOf(rows){
  const shipped=rows.filter(r=>r.ship);
  const sum=fn=>round(shipped.reduce((v,r)=>v+fn(r),0));
  const original=sum(r=>r.ship.original??r.ship.cost*r.ship.qty);
  const current=shipped.some(r=>!r.total||r.invalid)?null:sum(r=>r.total*r.ship.qty);
  const accepted=sum(r=>r.eligible?r.total*r.ship.qty:0);
  return {original,current,delta:current==null?null:round(current-original),accepted,
    count:shipped.length,chosen:shipped.filter(r=>r.eligible).length};
}

// Simulate two calendar months in order, never borrowing stock from future
// replenishments. Quantities are sellable packs across all styles in a row.
function supply(rows,s,fit,{cube,interval}){
  let space=cube>0?cube:Infinity, overflow=0, missingStock=0, noCube=false;
  const stock=[];
  for(const r of rows){
    const v=r.ship;
    if(!v){missingStock++;continue;}
    let qty=v.qty;
    if(v.route==="sea"){
      if(!cube)noCube=true;
      const loaded=Math.min(v.boxes,down(space*v.boxes/v.volume));
      space=Math.max(0,space-loaded*v.volume/v.boxes);
      overflow+=v.boxes-loaded;
      if(loaded<v.boxes)qty=down(loaded*(v.pack??v.qty/v.boxes)/(v.perSet||1));
    }
    const need=r.g.months.map(m=>m.p50*r.n*s.real*s.valid*s.weak/1e6);
    r.loaded=qty;
    stock.push({qty,left:qty,need,margin:r.margin});
  }
  let elapsed=0,days=0,depleted=false;
  const daily=fit.daily.map(({count,lost},i)=>{
    let low=Infinity,profit=Infinity,missing=lost*Math.max(0,GOAL-s.existing);
    for(let d=0;d<count;d++,elapsed++){
      let units=0,net=-s.overhead;
      for(const v of stock){
        if(interval>0&&elapsed>0&&elapsed%interval===0)v.left+=v.qty;
        const take=Math.min(v.left,v.need[i]);
        if(take+1e-8<v.need[i])depleted=true;
        units+=take; net+=take*v.margin;
        v.left-=take;
      }
      if(!depleted)days++;
      const orders=down(s.existing+units/s.ticket);
      low=Math.min(low,orders);
      profit=Math.min(profit,net);
      missing+=Math.max(0,GOAL-orders);
    }
    return {low:count?low:null,profit:count?profit:null,missing};
  });
  const missing=daily.reduce((n,d)=>n+d.missing,0);
  return {daily,missing,days:missingStock||!rows.length?null:days,depleted,missingStock,noCube,overflow,
    passes:fit.passes&&!missingStock&&!noCube&&!overflow&&!missing&&daily.every(d=>d.profit==null||d.profit>1e-8)};
}

export function screen(plan, groups, s, timing, bands, asOf, options={}) {
  const rows = plan.map(a=>evaluate(a,groups.get(keyOf(a)),s,bands,options.trial));
  const normal = rows.filter(r=>r.normal);
  const accepted = rows.filter(r=>r.eligible);
  // Flag stale evidence without removing a manually selected group from the simulation.
  for(const row of accepted) row.salesNote=asOf ? salesWarning(row.g,asOf) : "";
  const reviewCount=accepted.filter(r=>r.salesNote).length;
  const fit = scenario(accepted,s,timing);
  const target = Math.max(0,Math.ceil((GOAL-s.existing)*s.ticket/(s.valid/100*s.weak/100)-1e-8));
  const budget=budgetOf(rows), delivery=supply(accepted,s,fit,options);
  return {rows, accepted, normal, budget, delivery, fit, target, reviewCount, tests:[
    ["全部候选 · 中位",scenario(rows,s,timing)],
    ["剔除小样本 · 中位",scenario(rows.filter(r=>!r.thin),s,timing)],
    ["全部候选 · 前 25% 门槛",scenario(rows,s,timing,"p75")],
    ["前 25% 门槛 · 实现 100%",scenario(rows,s,timing,"p75",100)],
    ["日常达标 · 中位",scenario(normal,s,timing)],
    ["入选组合 · 中位",fit],
    ["筛后组合 · 迟到 14 天",scenario(accepted,s,timing,"p50",s.real,true)]
  ]};
}
