// Unit prices and costs in BRL. Demand samples represent units, never orders.
import {landedLimits,platformDefaults,logistics} from "./platform_costs.js?v=0.10.48";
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

export function evaluate(a, g, s, bands) {
  const {price,n,land,fee} = a;
  const validPrice = Number.isFinite(price) && price > 0 && price < 40 &&
    price >= bands[a.band] && price < bands[a.band+1] && Math.abs(price*100-Math.round(price*100)) < 1e-6;
  const validCount = Number.isInteger(n) && n >= 1 && n <= 500;
  const known = land !== "" && land != null;
  const hasFee = fee!=="" && fee!=null;
  const invalid = !validPrice || !validCount || (known && (!Number.isFinite(land) || land <= 0 ||
      Math.abs(land*100-Math.round(land*100)) > 1e-6)) || (s.manual && hasFee &&
      (!Number.isFinite(fee) || fee<0 || Math.abs(fee*100-Math.round(fee*100))>1e-6));
  const before=price-fee;
  const costs = !s.manual ? limits(s, price) : hasFee ?
    {before,balance:cents(before),cap:cents(before-price*s.aim/100)} :
    {before:null,balance:null,cap:null};
  const margin = known && !invalid && costs.before!=null ? costs.before-land*(costs.factor??1) : null;
  const thin = !g || g.k < 10 || g.sell < 6;
  const reason = invalid ? "修正输入" : !g ? "样本过期" : !g.k ? "缺月销" :
    !known ? "待报价" : margin==null ? "待核费用" : margin <= 1e-8 ? "无正贡献" : land > costs.cap ? "低于目标" :
    n > g.k ? "超样本数" : risk(g);
  return {...a, ...costs, g, thin, known, margin, invalid, reason,
    usable:!invalid && Boolean(g?.k), eligible:!reason};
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
  const positive = links>0 && daily.every(d=>d.profit != null && d.profit>1e-8);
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

export function screen(plan, groups, s, timing, bands) {
  const rows = plan.map(a=>evaluate(a,groups.get(keyOf(a)),s,bands));
  const accepted = rows.filter(r=>r.eligible);
  const fit = scenario(accepted,s,timing);
  const target = Math.ceil(Math.max(0,GOAL-s.existing)*s.ticket/(s.valid/100*s.weak/100)-1e-8);
  return {rows, accepted, fit, target, tests:[
    ["全部候选 · 中位",scenario(rows,s,timing)],
    ["剔除小样本 · 中位",scenario(rows.filter(r=>!r.thin),s,timing)],
    ["全部候选 · 前 25% 门槛",scenario(rows,s,timing,"p75")],
    ["前 25% 门槛 · 实现 100%",scenario(rows,s,timing,"p75",100)],
    ["筛后组合 · 中位",fit],
    ["筛后组合 · 迟到 14 天",scenario(accepted,s,timing,"p50",s.real,true)]
  ]};
}
