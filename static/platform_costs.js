// Workbook model. Amounts in BRL per listed SKU unless explicitly in CNY.
// [lower bound, exclusive upper bound, commission %, fixed BRL]. Not a live tariff feed.
const schedules = {
  shopee: [[0,8,50,0],[8,80,20,4.5],[80,100,14,16],[100,200,14,20],[200,Infinity,14,26]],
  tk: [[0,50,16,4],[50,Infinity,12,6]]
};
export const platformDefaults = {
  shopee:{tax:5, ads:19, creator:0, target:10},
  tk:{tax:5, ads:15, creator:10, target:15}
};
export const logistics = {rate:.85, warehouse:3, loss:5, cbm:4000, inland:0, qty:1};
const positive = v => Number.isFinite(v) && v>0;
const nonnegative = v => Number.isFinite(v) && v>=0;
const roundCent = v => Math.round(v*100+1e-8)/100;
const floorCent = v => Math.floor(v*100+1e-8)/100;

export function costing(x) {
  if(x.mode==="total") return positive(x.total) ? {total:x.total} : null;
  if(![x.warehouse,x.loss].every(nonnegative)) return null;
  let land=x.land, parts={};
  if(x.mode!=="land") {
    const {unit,qty,rate,length,width,height,pack,cbm,inland}=x;
    if(![unit,qty,rate,length,width,height,pack].every(positive) || !Number.isInteger(qty) ||
       ![cbm,inland].every(nonnegative)) return null;
    const purchase=unit*qty*rate, sea=length*width*height/1e6*cbm*1.03*rate/pack;
    parts={purchase,sea,inland:inland*rate};
    land=purchase+sea+parts.inland;
  }
  if(!positive(land)) return null;
  const damage=land*x.loss/100;
  return {...parts,land,damage,warehouse:x.warehouse,total:land+damage+x.warehouse};
}

function charges(kind,price,r) {
  const tier=schedules[kind]?.find(([lo,hi])=>price>=lo && price<hi);
  const creator=kind==="tk"?r.creator:0;
  if(!tier || !positive(price) || ![r.tax,r.ads,creator].every(nonnegative)) return null;
  const [,,percent,fixed]=tier;
  const platform=price*percent/100+fixed, ads=price*r.ads/100, tax=price*r.tax/100, commission=price*creator/100;
  return {price,percent,fixed,platform,ads,tax,commission,net:price-platform-tax-commission-ads};
}

// Re-evaluate each tier separately. Profit can fall when a price crosses a fee boundary.
export function minimumPrice(kind,total,r,target=0,strict=false) {
  if(!positive(total) || !nonnegative(target) || !schedules[kind] ||
      ![r?.tax,r?.ads,kind==="tk"?r?.creator:0].every(nonnegative)) return null;
  for (const [lo,hi,commission,fixed] of schedules[kind]) {
    const keep=1-(target+commission+r.tax+r.ads+(kind==="tk"?r.creator:0))/100;
    if(!(keep>0)) continue;
    const needed=(total+fixed)*100/keep;
    const cents=strict ? Math.floor(needed+1e-8)+1 : Math.ceil(needed-1e-8);
    const price=Math.max(lo,cents/100);
    if(price<hi && Number.isFinite(price)) return price;
  }
  return null;
}

export function measure(kind,price,total,r,discount=0,extraAds=0) {
  if (!positive(price) || !positive(total) || !nonnegative(r.ads)) return null;
  const sale=discount?roundCent(price*(1-discount/100)):price;
  const c=charges(kind,sale,{...r,ads:r.ads+extraAds});
  if(!c) return null;
  const profit=c.net-total, beforeAds=profit+c.ads;
  return {...c,total,profit,margin:profit/sale*100,roi:beforeAds>1e-9?sale/beforeAds:null,
    adLimit:beforeAds/sale*100};
}

export function landedLimits(kind,price,r,warehouse,loss,aim) {
  const c=charges(kind,price,r);
  if (!c || ![warehouse,loss,aim].every(nonnegative)) return null;
  const before=c.net-warehouse, factor=1+loss/100;
  return {before, factor, balance:floorCent(before/factor),cap:floorCent((before-price*aim/100)/factor)};
}

export function inspectRows(rows) {
  const match=(a,b)=>Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<.00001;
  const stats={land:0,tk:0,shopee:0,missing:0,diffs:[]};
  for (const x of rows) {
    const c=costing({...x,loss:logistics.loss});
    if(!c || x.expectedLand==null) stats.missing++;
    else if(match(c.land,x.expectedLand)) stats.land++;
    else stats.diffs.push("BE"+x.row);
    for(const kind of ["tk","shopee"]) {
      const fees=x[kind], m=measure(kind,fees.price,c?.total,fees);
      if(!m || fees.expected==null) stats.missing++;
      else if(match(m.profit,fees.expected)) stats[kind]++;
      else stats.diffs.push((kind==="tk"?"U":"AC")+x.row);
    }
  }
  return stats;
}
