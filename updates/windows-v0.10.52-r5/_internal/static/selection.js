// Shopee BR only. User-entered supplier details never leave this browser.
import {keyOf,shortlist,quoteTest,updatedQuote} from "./arrival_model.js?v=0.10.52-r5";
import {identity,refLink,reference} from "./pick_catalog.js?v=0.10.52-r5";
import {logistics,minimumPrice} from "./platform_costs.js?v=0.10.51";

const present=Number.isFinite;
const pos=x=>present(x)&&x>0;
const sum=(a,f)=>a.reduce((s,x)=>s+f(x),0);
const dayMs=86400000;
const dateGap=(end,start)=>(Date.parse(end)-Date.parse(start))/dayMs;
const price=x=>present(x)?x.toFixed(2):"—";
const money=x=>present(x)?"R$ "+x.toLocaleString("zh-CN",{minimumFractionDigits:2,maximumFractionDigits:2}):"—";
const count=x=>present(x)?x.toLocaleString("zh-CN"):"—";
const percent=x=>present(x)?x.toFixed(1)+"%":"—";
const ratio=(x,n)=>n>0?x*100/n:null;
const fixed=x=>Math.ceil(x*100-1e-8)/100;
const brDate=new Intl.DateTimeFormat("sv-SE",{timeZone:"America/Sao_Paulo",year:"numeric",month:"2-digit",day:"2-digit"});
const scope="leida-sourcing-v1";
const defaults={min:10,reviews:100,age:365};
const base={route:"sea",qty:100,perSet:1,rate:logistics.rate,cbm:logistics.cbm,inland:0,divisor:5000};
const groupLabel=(g,bands)=>g.group+" · R$ "+bands[g.band]+"–<"+bands[g.band+1];
const daysOld=(asOf,p)=>dateGap(asOf,p.day);
const fresh=(asOf,p)=>daysOld(asOf,p)>=0&&daysOld(asOf,p)<=7;
const signal=(p,t,asOf)=>fresh(asOf,p)&&p.units>=t.min&&present(p.review_count)&&p.review_count>=0&&p.review_count<t.reviews;
const bySales=(a,b)=>b.units-a.units || a.id-b.id;
// Catalog scans and group reads return separate objects for the same Shopee listing.
const listingKey=p=>[p.platform??"shopee",p.shop_id,p.item_id].join("/");
export const isLead=(m,p)=>m.leads.has(listingKey(p));
// Older drafts used the local database ID in the first segment, before shop and item.
const chosenRow=(rows,key,band)=>rows?.find(p=>p.band===band&&
  (listingKey(p)===key||identity(p)===key));

// Input is already deduplicated by shop + item. Prices are weighted by units sold.
export function shopRows(rows){
  const shops=new Map();
  for(const p of rows){
    if(!pos(p.units))continue;
    const shop=String(p.shop_id);
    const r=shops.get(shop)??{shop,name:p.shop_name,n:0,units:0,amount:0,top:0};
    r.n++;r.units+=p.units;r.amount+=p.units*p.price;r.top=Math.max(r.top,p.units);
    shops.set(shop,r);
  }
  return [...shops.values()].sort((a,b)=>b.units-a.units).map(r=>({
    ...r,price:r.amount/r.units,share:ratio(r.top,r.units)
  }));
}

// One observation per listing. A shop with multiple listings is one competitor in CR3.
export function market(items,t,asOf){
  const seen=new Set(),bands=new Map(),reviews=[0,0,0,0,0];
  const rows=items.filter(p=>!p.estimated&&present(p.units)&&p.units>=0&&pos(p.price)&&p.price<40&&reference(p))
    .sort(bySales).filter(p=>{
      const id=listingKey(p);
      if(seen.has(id))return false;
      seen.add(id);return true;
    }).slice(0,50);
  let units=0,gmv=0,dated=0;
  for(const p of rows){
    const gross=p.price*p.units;
    const b=bands.get(p.band)||{n:0,units:0,gmv:0,low:0};
    b.n++;b.units+=p.units;b.gmv+=gross;b.low+=Number(signal(p,t,asOf));
    bands.set(p.band,b);
    const v=p.review_count;
    reviews[!present(v)||v<0?4:v<50?0:v<100?1:v<200?2:3]++;
    units+=p.units;gmv+=gross;
    if(fresh(asOf,p))dated++;
  }
  const stores=shopRows(rows),cr3=ratio(sum(stores.slice(0,3),r=>r.units),units);
  const signals=rows.filter(p=>signal(p,t,asOf));
  return {rows,units,gmv,cr3,bands,shops:stores.length,stores,dated,reviews,signals,leads:new Set(signals.map(listingKey))};
}

// Compact product results omit shop_id. Never join on a title or item ID alone.
const sameListing=(p,a)=>a && String(a.id)===String(p.id) && String(a.item_id)===String(p.item_id)
  && (a.shop_id==null||String(a.shop_id)===String(p.shop_id))
  && (a.platform==null||a.platform===(p.platform??"shopee"));
export function inspectProduct(p,product,history,asOf){
  const listed=sameListing(p,product)?product.listed_at_brazil?.slice(0,10):null;
  const age=dateGap(asOf,listed);
  // Distinct Brazil days only. A rolling monthly counter must never be summed over time.
  const samples=new Map();
  for(const x of history?.monthly||[]){
    const at=Date.parse(x.at);
    if(x.estimated||!present(at)||!present(x.value)||x.value<0)continue;
    const day=brDate.format(at);
    if(day<=asOf && (!samples.has(day)||samples.get(day).at<=at))samples.set(day,{at,value:x.value});
  }
  const days=[...samples.keys()].sort(),end=days.at(-1);
  const points=days.slice(-3);
  let trend="记录不足（需 3 个采样日）",stable=false;
  if(end && dateGap(asOf,end)>7)trend="记录过期（末次超过 7 天）";
  else if(days.length>=3){
    // Keep a distinct middle observation even if only the last gap exceeds a week.
    let i=days.length-3;
    while(i>=0 && dateGap(end,days[i])<7)i--;
    if(i<0)trend="采样跨度不足 7 天";
    else {
      const start=days[i],half=dateGap(end,start)/2;
      let middle=days[i+1];
      for(let j=i+2;j<days.length-1;j++){
        if(Math.abs(dateGap(days[j],start)-half)<Math.abs(dateGap(middle,start)-half))middle=days[j];
      }
      points[0]=start;points[1]=middle;
      trend="";
    }
  }
  const series=points.map(d=>[d,samples.get(d).value]);
  if(!trend){
    const [a,b,c]=series.map(x=>x[1]);
    if(c===0)trend="末次为零";
    else if(a<=b&&b<=c&&c>a){trend="稳中上升";stable=true;}
    else if(Math.min(a,b,c)>=Math.max(a,b,c)*.9){trend="相对平稳";stable=true;}
    else trend=c<a?"较前回落":"波动较大";
  }
  return {listed:age>=0?listed:null,age:age>=0?age:null,series,trend,stable};
}

// Keep the dimension convention of the freight sheet, and the existing BR cost basis.
export function trial(x,s,cap,send){
  const integer=k=>Number.isInteger(x[k])&&pos(x[k]);
  const {perSet=1}=x;
  const packed=integer("pack")&&integer("qty")&&Number.isInteger(perSet)&&perSet>0;
  const boxes=packed?Math.ceil(x.qty*perSet/x.pack):null;
  const pieces=packed?boxes*x.pack:null;
  const qty=packed?Math.floor(pieces/perSet):null;
  // Spare pieces cannot be sold as a full set. Spread their cost over whole portions.
  const perPortion=packed?pieces/qty:null;
  const m3=[x.l,x.w,x.h].every(pos)?x.l*x.w*x.h/1e6:null;
  const volume=packed&&m3?m3*boxes:null;
  const weight=packed&&pos(x.kg)?boxes*x.kg:null;
  const charge=m3&&pos(x.divisor)&&pos(x.kg)?Math.max(x.kg,m3*1e6/x.divisor):null;
  const sea=volume&&pos(x.cbm)?volume*x.cbm*1.03/qty:null;
  const air=packed&&charge&&pos(x.air)?charge*x.air*boxes/qty:null;
  const freight=x.route==="air"?air:sea;
  const known=pos(freight)&&pos(x.rate)&&present(x.inland)&&x.inland>=0;
  const factor=(1+s.loss/100)*x.rate;
  const cost=known&&pos(x.unit)?fixed((x.unit*perPortion+x.inland+freight)*factor+s.ops):null;
  const ceiling=known?purchaseLimit(x,s,cap,freight,perPortion):null;
  const deadline=integer("lead")&&x.lead<=3650&&send?new Date(Date.parse(send)-x.lead*dayMs).toISOString().slice(0,10):null;
  return {qty,pieces,perSet,pack:x.pack,boxes,volume,weight,charge,sea,air,freight,cost,ceiling,deadline,spend:cost?fixed(cost*qty):null,
    below:pieces!==null&&integer("moq")&&pieces<x.moq,route:x.route};
}

function purchaseLimit(x,s,cap,freight,perPortion){
  if(!present(cap)||!pos(freight)||!pos(x.rate)||!present(x.inland)||x.inland<0)return null;
  return Math.floor(((cap-s.ops)/((1+s.loss/100)*x.rate)-freight-x.inland)/perPortion*100+1e-8)/100;
}

// Reading a quote must never change the saved plan. Only an explicit attach can adopt a draft.
export function reviewQuote(g,x,c,valid=true){
  const {s,land,report,trial:params,plan,send}=c;
  const old=plan.find(p=>keyOf(p)===keyOf(g));
  const offer=x.price??old?.price??g.price;
  const bands=report.bands;
  const validPrice=pos(offer)&&offer>=bands[g.band]&&offer<bands[g.band+1]&&offer<40;
  const box=trial(x,s,null,send);
  const known=valid&&pos(box.cost);
  const savedRule=old?.trial??params;
  const savedTest=pos(old?.land)?quoteTest(old,s,savedRule):null;
  const baseline=pos(old?.land)?{offer:old.price,rule:savedRule,test:savedTest,
    cost:savedTest?.total??old.land,row:old,origin:old.inclusive?"组合综合成本":savedTest?"组合到仓折算":"组合到仓成本"}:null;
  const changedRule=params.some((v,i)=>v!==savedRule[i]);
  const adopted=known&&old?.ship&&old.inclusive&&old.land===box.cost&&old.price===offer&&!changedRule&&
    ["boxes","qty","volume","weight","route","perSet","pieces","pack"].every(k=>old.ship[k]===box[k]);
  const comparing=Boolean(baseline&&((!adopted&&known)||offer!==old.price||changedRule));
  const rule=baseline&&!comparing?savedRule:params;
  const row=known&&!adopted?updatedQuote(old||{},offer,box,params,s):
    baseline?{...old,price:offer,feeVerified:offer===old.price&&old.feeVerified}:{...old,land,price:offer,inclusive:true};
  const test=!validPrice?null:baseline&&!comparing?savedTest:quoteTest(row,s,rule);
  const cost=test?.total??row.land;
  const origin=known&&!adopted?"整箱核算":baseline?.origin??"暂用预估成本";
  const pending=Boolean(validPrice&&s.manual&&!test);
  box.ceiling=purchaseLimit(x,s,test?.stress.cap,box.freight,box.pieces/box.qty);
  const name=comparing?"新试算 · 未采纳":baseline?"组合现值":known?"新试算":"预估";
  return {old,offer,validPrice,box,known,baseline,comparing,rule,row,cost,origin,test,pending,name};
}

export function quoteRows(review,s){
  const rounded=v=>present(v)?Number(v.toFixed(2)):null;
  const row=(v,name)=>[name,...v.rule,v.offer,v.origin,v.cost,s.manual?"手填":"Shopee 模板",s.manual?v.row.fee:"",
    rounded(v.test?.base.contribution),rounded(v.test?.stress.contribution),percent(v.test?.stress.percent),v.test?.stress.cap,
    v.test?.verdict??(s.manual?"待核费用":"待核输入")];
  return [
    ["报价","降价%","广告增加百分点","售价 R$/份","成本口径","成本 R$/份","销售费口径","手填销售费 R$/份","日常贡献 R$/份","压力贡献 R$/份","压力率","压力达标成本上限 R$/份","压力结果"],
    ...(review.comparing?[row(review.baseline,"组合现值")]:[]),row(review,review.name)
  ];
}

function read(key,fallback){
  try{
    const obj=JSON.parse(localStorage.getItem(key));
    if(obj&&typeof obj==="object"&&!Array.isArray(obj))return {...fallback,...obj};
  }catch{}
  return {...fallback};
}
const facts=(name,value,caption)=>`<div><small>${name}</small><strong>${value}</strong><small>${caption}</small></div>`;
const slot=(id,label,placeholder)=>`<label>${label}<input name="${id}" type="text" maxlength="240" placeholder="${placeholder}"></label>`;
const flag=(id,label)=>`<label class="sr-check"><input type="checkbox" name="${id}">${label}</label>`;
const num=(id,label,step=".01",min=step,max=1000000,ph="待填")=>
  `<label>${label}<input type="number" min="${min}" step="${step}" max="${max}" name="${id}" placeholder="${ph}"></label>`;
const col=(title,id)=>`<button type="button" class="text-button" data-band="${id}">${title}</button>`;

function body(){
  return `<div class="sr-bar actions">
    <select id="sr-group" aria-label="选择需要验证的品类和价格带"></select>
    <button class="text-button" id="sr-detail">同组明细</button>
    <button class="btn small soft" id="sr-scan" title="按本机月销顺序筛查各细类前 50 款，最多读取 500 件">跨品类找款</button>
    <span id="sr-saved" role="status"></span>
    <button class="btn secondary small" id="sr-export">导出验证表</button>
    <button class="btn small" id="sr-add">加入千单组合</button>
  </div>
  <div id="sr-found" class="actions" hidden>
    <label for="sr-hits">少评有量</label><select id="sr-hits" aria-label="跨品类少评有量商品" hidden></select>
    <span role="status" id="sr-progress"></span><button id="sr-hide" class="text-button">收起</button>
  </div>
  <details id="sr-method">
    <summary>验证条件与参考方法　<span id="sr-rule"></span></summary>
    <div class="sr-inputs" id="sr-filter">
      ${num("min","最低明确月销（件）",1,1,100000000)}
      ${num("reviews","商品评价少于（条）",1,1,10000000)}
      ${num("age","上架不超过（天）",1,1,3650)}
    </div>
    <p>只看本机已识别的家用品，同一细类跨价格带按明确月销取前 50 个商品。按店铺合并月销后算前三店占比。「跨品类找款」按月销从高到低最多检查 500 件，切换商品后再核实上架日和走势。估算成交额按现价乘月销求和，不能代表平台全量或实际回款。暂无品牌份额、店铺反馈和关键词搜索量。</p>
    <p>少评有量要求读数在 7 天内且评价数已知。点击「核验」查询本机上架日期和逐次月销。取 7 天内的最新读数，再往前找相隔至少 7 天、期间还有采样的最近基准日，第三个点取最接近区间中点的读数。按巴西日期每天保留末次明确读数。读数不降且有上升记为稳中上升，最低值不低于最高值的 90% 记为平稳。</p>
    <p>参考方法　<a href="https://www.wearesellers.com/question/83395" target="_blank" rel="noreferrer">需求与差异化</a> · <a href="https://www.wearesellers.com/question/84100" target="_blank" rel="noreferrer">利润与趋势</a> · <a href="https://www.wearesellers.com/question/29700" target="_blank" rel="noreferrer">竞品、找样与试单</a>　报价和样品记录只存在此浏览器。</p>
  </details>
  <div id="sr-market" class="sr-metrics"></div>
  <div class="sr-grid">
   <section class="sr-left">
    <div class="sr-heading"><h2>价格带对比</h2><span id="sr-asof"></span></div>
    <button type="button" class="sr-insight" id="sr-season" aria-haspopup="dialog"></button>
    <div id="sr-bands" class="table-scroll"></div>
    <div id="sr-reviews"></div>
    <div class="sr-heading"><h2>竞品核验</h2><div class="actions">
      <select id="sr-mode" aria-label="竞品范围"><option value="band">当前价格带</option><option value="all">全品类样本</option><option value="signal">少评有量</option></select>
      <button class="text-button" id="sr-again" hidden>重试</button></div></div>
    <div id="sr-check" aria-live="polite"></div>
    <div id="sr-peers" class="table-scroll"></div>
    <p class="sr-note">核验会读取该商品的本机记录。商品评价数与店铺规模分开判断。用「同组明细」查看前 50 名以外的同价商品。</p>
   </section>
   <section class="sr-right">
    <div class="sr-heading"><h2>试单与装箱</h2><span id="sr-terms"></span></div>
    <div id="sr-verdict" role="status"></div>
    <button type="button" class="sr-insight" id="sr-cost" aria-haspopup="dialog"></button>
    <div id="sr-fields">
     <div class="sr-inputs">
      ${num("price","售价 R$ / 份",0.01,0.01,39.99,"组中位价")}
      ${num("unit","采购 ¥ / 件",0.01,0.01,9999)}
      ${num("perSet","每份含几件",1,1,100000)}
      ${num("qty","试单份数",1)}
      ${num("moq","起订量（件）",1)}
      ${num("pack","每箱件数",1,1,100000)}
      ${num("l","箱长 cm",0.1,0.1,2000)}
      ${num("w","箱宽 cm",0.1,0.1,2000)}
      ${num("h","箱高 cm",0.1,0.1,2000)}
      ${num("kg","整箱毛重 kg",0.001,0.001,10000)}
      <label>运输方式<select name="route"><option value="sea">海运</option><option value="air">空运</option></select></label>
      ${num("cbm","海运 ¥ / m³")}
      ${num("air","空运 ¥ / kg")}
      ${num("rate","每元兑 R$",0.0001,0.0001,1000)}
      ${num("inland","内陆 ¥ / 份",0.01,0)}
      ${num("lead","备货天数",1,1,3650)}
      ${num("divisor","空运体积除数",1,1,100000)}
     </div>
     <div id="sr-totals"></div>
     <details class="sr-math"><summary>核算公式与口径</summary>
       <p>按售价对应的一份填，三件装填 3。采购已按整套报价时填 1，每箱件数和起订量也按套填。按试单份数换算实物件数后整箱向上取整，跨箱合计可售整份，余件采购成本计入预算。</p>
       <p>海运总价 = 总体积 m³ × 海运单价 × 1.03。空运每箱按毛重与长宽高乘积 ÷ 体积除数的较大值计费。毛重需含包装。切换运输方式不自动改变在途天数。</p>
       <p>每份综合成本 =〔（采购总价 + 所选头程总价）÷ 可售份数 + 每份内陆运费〕× 汇率 ×（1 + 货损率）+ 每份仓操，向上取整到分。预算为可售份数乘综合成本。采购单件上限按压力目标反推，向下取到分。贡献额尚未扣除每日固定费。售价留空时优先用组合售价，其次用组中位价。</p>
     </details>
     <div class="sr-heading"><h2>货源与样品</h2><span>按品类和价格带分别保存</span></div>
     <div class="sr-notes">
       ${slot("idea","需求与差异点","关键词、差评痛点、功能或配件改进")}
       ${slot("source","备选货源与报价","记录 2–3 个备选款、货号及报价")}
     </div>
     <div class="actions sr-checks">${flag("seller","已核实小卖家动销")}${flag("sample","样品质量通过")}${flag("box","包装通过")}</div>
    </div>
   </section>
  </div>`;
}

export function mountStudy(el,ui,action){
  const {api,jsonOptions,escapeHtml:esc,toast,productImage,observeImages}=ui;
  const $=id=>document.getElementById("sr-"+id);
  el.innerHTML=body();
  $("fields").querySelector("[name=perSet]").required=true;
  const defaultsFor=(o,x)=>{for(const input of o.querySelectorAll("[name]")){
    const v=x[input.name];
    if(input.type==="checkbox")input.checked=v===true;
    else input.value=v??"";
  }};
  const filters=read(scope+"-filters",defaults);
  defaultsFor($("filter"),filters);
  let c,g,x,t,selected,groupData,ranked,check,last,rev,pool,scan,seq=0;
  const lists=new Map(),proofs=new Map();
  const draft=()=>scope+"-"+keyOf(g);
  const save=(k,v)=>{
    try {localStorage.setItem(k,JSON.stringify(v));$("saved").textContent="已存于此浏览器";}
    catch { $("saved").textContent="浏览器未保存，请导出"; }
  };
  const label=h=>groupLabel(h,c.report.bands);
  const tap=(key,store,fetcher)=>{
    if(!store.has(key))store.set(key,fetcher().catch(err=>{store.delete(key);throw err;}));
    return store.get(key);
  };
  async function fetchRows(name,report){
    if(pool?.complete){
      const items=pool.items.filter(p=>p.group===name);
      return {items,total:items.length};
    }
    const groups=report.groups.filter(v=>v.group===name).map(keyOf);
    const load=page=>api("/api/radar/arrival/catalog",jsonOptions("POST",{scope:"matched",groups,order:"units",q:"",page}));
    const first=await load(1);
    if(!Array.isArray(first.items))throw Error();
    const max=Math.min(first.pages,Math.ceil(50/(first.items.length||20)));
    const pages=await Promise.all(Array.from({length:Math.max(0,max-1)},(_,i)=>load(i+2)));
    const items=[first,...pages].flatMap(v=>v.items).filter(p=>p.group===name);
    return {items,total:first.total};
  }
  function loadMarket(){
    const id=++seq,name=g.group,report=c.report;
    groupData=null;ranked=null;check=null;
    $("again").hidden=true;
    $("reviews").textContent=$("asof").textContent="";
    for(const k of ["peers","bands","check"])$(k).replaceChildren();
    $("market").innerHTML='<p class="sr-note">正在汇总本机同品类商品…</p>';
    $("export").disabled=true;
    compute();
    return tap(name,lists,()=>fetchRows(name,report)).then(data=>{
      if(id!==seq)return;
      groupData=data;renderMarket();
      if(x.chosen && !selected){
        const p=chosenRow(ranked.rows,x.chosen,g.band);
        if(p)inspect(p);
      }
    }).catch(()=>{
      if(id!==seq)return;
      $("market").innerHTML='<p class="sr-note arr-warn">本机样本读取失败，请重试。报价草稿仍可编辑。 <button class="text-button" data-reference="peers">全库同行店铺</button></p>';
      $("again").hidden=false;
    });
  }
  function renderMarket(){
    if(!groupData)return;
    const date=c.report.info.as_of;
    const m=ranked=market(groupData.items,t,date);
    const n=m.rows.length;
    const total=groupData.total;
    const f=v=>n?count(v):"—";
    $("market").innerHTML=facts("样本月销（件）",f(m.units),`本机月销前 ${n} / ${total} 款${n>m.dated?` · ${n-m.dated} 款待更新`:""}`)+
      facts("估算月成交额",n?money(m.gmv):"—","当前售价 × 明确月销")+
      `<button type="button" id="sr-shops" aria-haspopup="dialog"><small>本细类前三店占比</small><strong>${percent(m.cr3)}</strong><small>${n?m.shops+" 家动销店":"暂无动销样本"}</small><span>同行店铺 ›</span></button>`+
      facts("少评有量",f(m.signals.length),`评价 < ${t.reviews} · 月销 ≥ ${t.min} · 7 天内`);
    $("asof").textContent="统计日 "+date+" · 本机样本，非平台榜单";
    const bands=c.report.bands;
    const data=c.report.groups.filter(v=>v.group===g.group).sort((a,b)=>a.band-b.band);
    const share=(v,n)=>n?`<span class="sr-barval"><i style="width:${ratio(v,n)}%"></i><b>${percent(ratio(v,n))}</b></span>`:"—";
    $("bands").innerHTML=`<table><thead><tr><th>价格带 R$</th><th>款数</th><th>月销占比</th><th>成交额占比</th><th>单款月均</th><th>少评有量</th></tr></thead><tbody>${data.map(v=>{
      const i=v.band,b=m.bands.get(i);
      return `<tr><td>${col(esc(bands[i]+"–<"+bands[i+1]),i)}</td><td>${b?.n??0}</td>
        <td>${b?share(b.units,m.units):"—"}</td><td>${b?percent(ratio(b.gmv,m.gmv)):"—"}</td><td>${b?count(Math.round(b.units/b.n)):"—"}</td><td>${b?.low??"—"}</td></tr>`;
    }).join("")}</tbody></table>`;
    $("reviews").textContent="评价分布（款）　"+["0–49","50–99","100–199","200+","未知"].map((v,i)=>v+" 条 "+m.reviews[i]).join("　");
    $("export").disabled=false;
    markBand();renderPeers();compute();
  }
  function markBand(){
    for(const btn of $("bands").querySelectorAll("[data-band]")){
      const active=+btn.dataset.band===g.band;
      btn.closest("tr").classList.toggle("sr-active",active);
      btn.setAttribute("aria-pressed",String(active));
    }
  }
  function renderPeers(){
    if(!ranked)return;
    const mode=$("mode").value;
    const rows=mode==="all"?ranked.rows:mode==="signal"?ranked.signals:ranked.rows.filter(p=>p.band===g.band);
    $("peers").innerHTML=rows.length?`<table><thead><tr><th>商品 / 店铺</th><th>售价 R$</th><th>月销</th><th>评分 / 评价</th><th>上架与走势</th></tr></thead><tbody>${rows.map(p=>{
      const id=identity(p),lead=isLead(ranked,p);
      return `<tr class="${selected===id?"sr-active":""}"><td><div class="sr-product">${productImage(p,"thumb")}
        <div>${refLink(p,esc)}<small>${lead?'<b>少评有量</b> · ':""}${esc(p.shop_name||p.shop_id)}</small></div></div></td>
        <td>${price(p.price)}</td><td>${count(p.units)}<small>${esc(p.day||"日期未知")}</small></td>
        <td>${pos(p.rating)?price(p.rating):"—"} / ${count(p.review_count)}</td>
        <td><button class="btn small secondary" data-proof="${id}">${selected===id?"已选":p.band===g.band?"核验":"切档核验"}</button></td></tr>`;
    }).join("")}</tbody></table>`:'<p class="sr-note">当前范围内没有可用的明确月销样本，可切到全品类样本查看。</p>';
    observeImages($("peers"));
    if(!selected)$("check").textContent="选择一款竞品核验上架时间和月销变化。入库日期不用于推定上架时间。";
  }
  function renderProof(){
    if(!check)return;
    const {p,proof}=check;
    const age=proof.age==null?"上架时间未知":`${proof.listed} 上架 · ${proof.age} 天 · ${proof.age<=t.age?"符合新品天数":"超过新品天数"}`;
    $("check").innerHTML=`<strong>${esc(age)}</strong>　${isLead(ranked,p)?"少评有量":"未满足少评有量条件"}
      <br>月销${proof.trend}　${proof.series.map(([d,v])=>d+"　"+count(v)).join(" → ")||"无精确读数"}
      <button class="text-button" id="sr-series">逐次销量</button>　<button class="text-button" id="sr-price">采用竞品价 ${money(p.price)}</button>`;
  }
  async function inspect(p){
    if(!p)return;
    if(keyOf(p)!==keyOf(g))await choose(keyOf(p),true);
    if(!ranked||keyOf(p)!==keyOf(g))return;
    const key=listingKey(p);
    p=ranked.rows.find(row=>listingKey(row)===key)??p;
    if(pool){
      const hit=pool.items.find(row=>listingKey(row)===key);
      $("hits").value=hit?identity(hit):"";
    }
    const id=identity(p),request=seq,asOf=c.report.info.as_of;
    selected=id;check=null;
    for(const btn of $("peers").querySelectorAll("[data-proof]")){
      const active=btn.dataset.proof===id;
      btn.closest("tr").classList.toggle("sr-active",active);
      if(active)btn.textContent="已选";
      else if(btn.textContent==="已选")btn.textContent="核验";
    }
    const active=$("peers").querySelector(".sr-active");
    if(active)$("peers").scrollTop=Math.max(0,active.offsetTop-$("peers").clientHeight/2);
    compute();
    $("check").textContent="核对本机上架来源与月销采样…";
    try{
      const proof=await tap(id,proofs,async()=>{
        const url="https://shopee.com.br/product/"+p.shop_id+"/"+p.item_id;
        const params=new URLSearchParams({platform:"shopee",compact:"true",include_facets:"false",page_size:5,page:1,q:url});
        const [products,h]=await Promise.all([api("/api/products?"+params),api("/api/products/"+p.id+"/sales-history")]);
        return inspectProduct(p,products.items.find(a=>sameListing(p,a)),h,asOf);
      });
      if(request!==seq||id!==selected)return;
      check={p,proof};x.chosen=key;
      if(!$("fields").querySelector(":invalid"))save(draft(),x);
      renderProof();compute();
    }catch{
      if(request!==seq||id!==selected)return;
      selected=null;renderPeers();$("check").textContent="本机记录暂时无法读取，请重新核验。";
    }
  }
  function compute(){
    const {s,report}=c;
    if(!g)return;
    const bands=report.bands;
    const valid=!$("fields").querySelector(":invalid")&&!$("filter").querySelector(":invalid");
    const review=reviewQuote(g,x,c,valid);
    const {old,offer,validPrice,box,known,baseline,comparing,rule:[cut,extra],cost,test,pending}=review;
    const assessed=validPrice?shortlist({...g,price:offer},s,cost,cut,extra,report.info.as_of,null,test):null;
    const notes=assessed?[...assessed.warnings]:[];
    if(!g.k)notes.push("当前价格带缺少明确月销");
    if(!valid)notes.unshift("请检查标红数值");
    if(!validPrice)notes.unshift("售价须在当前价格带内");
    else if(!test&&!pending)notes.unshift("请检查压力条件或售价");
    if(pending)notes.unshift("请在组合中填写或核实销售费");
    if(!known)notes.push(baseline?"新试算的报价或箱规待补":"报价或箱规待补");
    if(known&&box.cost>9999)notes.push("超出组合成本范围");
    if(box.below)notes.unshift("整箱件数低于起订量");
    if(!pos(x.moq))notes.push("待确认起订量");
    if(!pos(box.weight))notes.push("待确认毛重");
    if(!pos(x.lead))notes.push("待确认备货周期");
    else if(box.deadline<report.info.as_of)notes.unshift("按备货周期已错过下单日");
    if(ranked&&!check&&!ranked.signals.some(p=>p.band===g.band))notes.push("前 50 样本中本档未见少评有量款");
    if(!check)notes.push("待核验新品与走势");
    else {
      if(!isLead(ranked,check.p))notes.push("所选竞品未满足少评有量条件");
      if(check.proof.age==null||check.proof.age>t.age)notes.push("未确认近期上架");
      if(!check.proof.stable)notes.push("走势"+check.proof.trend);
    }
    if(!x.idea?.trim()||!x.source?.trim())notes.push("待补差异点与货源");
    if(!x.seller)notes.push("小卖家动销待核");
    if(!x.sample||!x.box)notes.push("样品或包装待核");
    const loss=test?.verdict==="压力下亏损";
    const stage=!valid?"请修正输入":box.below?"起订量不足":pending?"待核费用":!test?"请修正输入":loss?"压力下亏损":test.verdict!=="压力下达标"?test.verdict:
       !known&&!baseline?"待补报价":notes.length?"待复核":"可小批试单";
    $("terms").textContent=`${s.manual?"手填销售费":"Shopee 模板"} · 降价 ${cut}% · 广告 +${extra} 个百分点 · 目标 ${s.aim}%`;
    const decision=(v,name,status)=>`<div class="sr-decision"><b>${name}</b>
      <b class="arr-tag ${v.test?.verdict==="压力下亏损"?"loss":status==="可小批试单"?"ready":"warn"}">${status}</b>
      <span>售价 ${money(v.offer)}</span><span>${v.origin} ${money(v.cost)} / 份</span>
      ${s.manual?`<span>销售费 ${money(v.row.fee)}</span>`:""}
      ${v.test?`<span>日常贡献 ${money(v.test.base.contribution)}</span><strong class="${v.test.stress.contribution<0?"arr-negative":""}">压力贡献 ${money(v.test.stress.contribution)} · ${percent(v.test.stress.percent)}</strong>`:""}</div>`;
    $("verdict").innerHTML=(comparing?decision(baseline,`组合现值（降价 ${baseline.rule[0]}% · 广告 +${baseline.rule[1]} 个百分点）`,baseline.test?.verdict??"待核费用"):"")+
      decision(review,review.name,stage)+`
      <div class="sr-costs">压力达标成本上限 <b>${money(test?.stress.cap)} / 份</b>　采购上限 <b>${pending?"待核费用":box.ceiling==null?"待填运费与箱规":box.ceiling<0?"无可用空间":"¥ "+price(box.ceiling)+" / 件"}</b></div>
      <div class="sr-caveat">${esc(notes.join(" · ")||"当前条件通过。建议先验证试销表现，再决定补货。")}</div>`;
    const weight=box.weight?price(box.weight)+" kg":"毛重待补";
    const spare=box.pieces%box.perSet;
    $("totals").innerHTML=`<b>${box.qty?`${count(box.boxes)} 箱 · ${count(box.pieces)} 件 · 可售 ${count(box.qty)} 份${spare?" · 余 "+spare+" 件成本已均摊":""}`:"待填装箱数"} · ${box.volume?box.volume.toFixed(3)+" m³":"体积待补"} · ${weight}</b>
      <strong>试单预算 ${money(known?box.spend:null)}</strong>
      <small>每份头程　海运 ¥ ${price(box.sea)}　空运 ¥ ${price(box.air)}　${box.charge?"计费重 "+price(box.charge)+" kg / 箱":""}　${box.deadline?"最迟下单 "+box.deadline:""}</small>
      <small>按整箱向上取整 · 货损 ${s.loss}% · 仓操 ${money(s.ops)} / 份。${box.qty>x.qty?" 比原计划多 "+(box.qty-x.qty)+" 份。":""}</small>`;
    $("add").disabled=!known||(!test&&!pending)||box.below||!g.k||!pos(box.volume)||box.cost>9999;
    $("add").textContent=old?"更新组合报价":"加入千单组合";
    $("add").title=$("add").disabled?"先填采购单价、箱规及运费，并满足起订量":"仅保存为候选，不发起采购";
    const goal=s.manual?null:minimumPrice("shopee",cost,s,s.aim);
    const outside=goal!=null&&goal>=bands[g.band+1];
    $("cost").innerHTML=s.manual?`<span>按手填销售费核算，改价后请复核费用</span><strong>单包成本与合单 ›</strong>`:`<span>日常保本价 <b>${money(minimumPrice("shopee",cost,s))}</b></span>
      <span>日常达标价 <b>${money(goal)}</b>${outside?' <span class="arr-warn">超出本档</span>':""}</span><strong>单包成本与合单 ›</strong>`;
    last={...review,stage,notes,valid};
  }

  function choose(key,manual=false){
    const prev=g,prior=rev;
    g=c.groups.get(key)||c.groups.get(localStorageKey())||c.filtered[0]||c.report.groups.find(v=>v.k)||c.report.groups[0];
    if(!g)return;
    rev=c.report;
    if(prior!==rev){
      lists.clear();proofs.clear();pool=null;stopScan();$("found").hidden=true;
      $("group").innerHTML=[...c.groups.values()].sort((a,b)=>a.group.localeCompare(b.group,"zh")||a.band-b.band)
        .map(v=>`<option value="${esc(keyOf(v))}">${esc(label(v))}</option>`).join("");
    }
    $("group").value=keyOf(g);
    if(g!==prev){
      if(pool)$("hits").value="";
      x=read(draft(),base);
      if(manual)delete x.chosen;
      $("saved").textContent="仅保存在此浏览器";
      try{localStorage.setItem(scope+"-last",keyOf(g));}catch{}
      defaultsFor($("fields"),x);
      selected=check=null;
      $("mode").value="band";
    }
    if(prior!==rev||prev!==g){
      const daily=g.months.map((m,i)=>`<span>${Number(c.report.months[i].slice(5))} 月预估 <b>${g.k&&present(m.p50)?m.p50.toFixed(1):"—"}</b> 件/日</span>`);
      $("season").innerHTML=`<span>本档月销中位 <b>${g.k?count(g.p50):"—"}</b></span>${daily.join("")}<strong>历史与季节性 ›</strong>`;
    }
    $("fields").querySelector("[name=price]").placeholder=price(c.plan.find(v=>keyOf(v)===keyOf(g))?.price??g.price);
    if(prior!==rev||!prev||g.group!==prev.group)return loadMarket();
    else if(g!==prev){
      $("check").replaceChildren();markBand();renderPeers();compute();
      if(x.chosen)inspect(chosenRow(ranked?.rows,x.chosen,g.band));
    }
    else compute();
  }
  function localStorageKey(){try{return localStorage.getItem(scope+"-last");}catch{return null;}}
  const values=node=>Object.fromEntries([...node.querySelectorAll("[name]")].map(input=>[input.name,
    input.type==="number"?input.value===""?null:input.valueAsNumber:input.type==="checkbox"?input.checked:input.value]));
  function thresholds(){
    const a=values($("filter"));
    t=$("filter").querySelector(":invalid") || Object.values(a).some(v=>!pos(v))?defaults:a;
    $("rule").textContent=`月销 ≥ ${t.min} 件 · 评价 < ${t.reviews} 条 · 上架 ≤ ${t.age} 天`;
  }
  $("fields").oninput=()=>{
    x={...values($("fields")),chosen:x.chosen};
    compute();
    if(!$("fields").querySelector(":invalid"))save(draft(),x);
    else $("saved").textContent="无效输入未保存";
  };
  $("filter").querySelectorAll("input").forEach(n=>n.required=true);
  thresholds();
  $("filter").oninput=()=>{
    thresholds();if(groupData){renderMarket();renderProof();}else compute();if(pool)showHits();
    if(!$("filter").querySelector(":invalid"))save(scope+"-filters",t);
    else $("saved").textContent="门槛无效，暂用默认值";
  };
  function stopScan(){
    scan?.abort();scan=null;
    $("scan").textContent="跨品类找款";
  }
  function showHits(){
    const split=new Map();
    for(const p of pool.items){
      if(!c.groups.has(keyOf(p)))continue;
      if(!split.has(p.group))split.set(p.group,[]);
      split.get(p.group).push(p);
    }
    const hits=[...split.values()].flatMap(v=>market(v,t,c.report.info.as_of).signals).sort(bySales);
    $("hits").hidden=!hits.length;
    $("hits").innerHTML='<option value="">选择商品并核验上架与走势</option>'+hits.map(p=>
      `<option value="${identity(p)}">${esc(p.group)} · ${money(p.price)} · 月销 ${count(p.units)} · ${count(p.review_count)} 评 · ${esc(p.title.slice(0,30))}</option>`).join("");
    const active=check&&hits.find(p=>listingKey(p)===listingKey(check.p));
    if(active)$("hits").value=identity(active);
    $("progress").textContent=`已查 ${pool.items.length} / ${pool.total} 件 · ${hits.length} 件入围${!pool.complete?" · 仅取月销前 500 件":""}${hits.length?"":"，可调整验证条件"}`;
  }
  $("hide").onclick=()=>{stopScan();$("found").hidden=true;};
  $("hits").onchange=()=>inspect(pool.items.find(p=>identity(p)===$("hits").value));
  $("scan").onclick=async()=>{
    if(scan)return $("hide").click();
    $("found").hidden=false;
    if(pool)return showHits();
    const task=scan=new AbortController();
    $("scan").textContent="停止查找";
    $("progress").textContent="正在筛查本机同价商品…";
    $("hits").hidden=true;
    const load=page=>api("/api/radar/arrival/catalog",{...jsonOptions("POST",{scope:"matched",order:"units",q:"",page}),signal:task.signal});
    try{
      const first=await load(1),items=[...first.items],size=first.items.length||20;
      const pages=Math.min(first.pages,Math.ceil(500/size));
      for(let i=2;i<=pages;i+=2){
        if(scan!==task)return;
        $("progress").textContent=`已检查 ${items.length} / ${first.total} 件…`;
        const pair=await Promise.all(i===pages?[load(i)]:[load(i),load(i+1)]);
        for(const r of pair){
          if(r.total!==first.total)throw Error();
          items.push(...r.items);
        }
      }
      if(scan!==task)return;
      pool={items:items.slice(0,500),total:first.total,complete:first.total<=500&&first.total===items.length};
      showHits();
    }catch{
      if(scan===task)$("progress").textContent="本机样本有变化或读取中断，请重试。";
    }finally{if(scan===task)stopScan();}
  };
  $("group").onchange=e=>choose(e.target.value);
  $("mode").onchange=renderPeers;
  $("again").onclick=loadMarket;
  $("detail").onclick=()=>action.detail(g);
  $("season").onclick=()=>action.explore("source",{g});
  $("market").onclick=e=>{
    if(!ranked||!e.target.closest("#sr-shops"))return;
    action.explore("peers",{g,land:last.cost,origin:last.origin,stores:ranked.stores,
      bandStores:shopRows(ranked.rows.filter(p=>p.band===g.band))});
  };
  function usePrice(value){
    const field=$("fields").querySelector("[name=price]");
    field.value=price(value);
    $("fields").oninput();field.focus();
  }
  $("cost").onclick=()=>action.explore("cost",{g,land:last.cost,origin:last.origin,
    offer:last.offer,apply:usePrice,sample:ranked?.rows});
  $("bands").onclick=e=>{
    const b=e.target.closest("[data-band]");
    if(b)choose(keyOf({group:g.group,band:+b.dataset.band}));
  };
  $("peers").onclick=e=>{
    const b=e.target.closest("[data-proof]");
    if(b)inspect(ranked.rows.find(p=>identity(p)===b.dataset.proof));
  };
  $("check").onclick=e=>{
    if(!check)return;
    if(e.target.id==="sr-series")ui.showSalesHistory(check.p);
    if(e.target.id==="sr-price")usePrice(check.p.price);
  };
  $("add").onclick=()=>{
    const {offer,box,old}=last;
    if($("add").disabled)return;
    if(old&&!confirm(`采纳新试算？本组售价将更新为 ${money(offer)} / 份，综合成本更新为 ${money(box.cost)} / 份，并替换箱规和压力条件（降价 ${c.trial[0]}%，广告增加 ${c.trial[1]} 个百分点）。原有款数和参照商品将保留。`))return;
    action.attach(g,offer,box,c.trial);
  };
  $("export").onclick=()=>{
    if(!ranked||!last.valid)return toast("请先修正输入，再导出。");
    const {box,stage,notes}=last;
    const lines=[
      ["家用品同价验证","统计日",c.report.info.as_of,"按本机明确月销取前 50 款","非平台榜单"],
      ["品类","价格带","样本款数","月销合计","估算成交额 R$","前三店销量占比","少评有量","判定","待核项"],
      [g.group,label(g),ranked.rows.length,ranked.units,price(ranked.gmv),percent(ranked.cr3),ranked.signals.length,stage,notes.join(" · ")],
      ["最低月销","评价低于","最大上架天数","目标贡献率%","采购上限 ¥/件","货损%","仓操 R$/份"],
      [t.min,t.reviews,t.age,c.s.aim,box.ceiling,c.s.loss,c.s.ops],
      ...quoteRows(last,c.s),
      ["试算运输方式","采购 ¥/件","汇率","内陆 ¥/份","海运 ¥/方","空运 ¥/kg","体积除数","箱长 cm","箱宽 cm","箱高 cm","件/箱","毛重 kg/箱","每份含几件","试单份数","起订量（件）","备货天数","最迟下单"],
      [x.route==="air"?"空运":"海运",x.unit,x.rate,x.inland,x.cbm,x.air,x.divisor,x.l,x.w,x.h,x.pack,x.kg,x.perSet,x.qty,x.moq,x.lead,box.deadline],
      ["整箱数","实装件数","可售份数","体积 m³","重量 kg","海运 ¥/份","空运 ¥/份","试单预算 R$","需求与差异","备选货源","小卖家动销","样品通过","包装通过"],
      [box.boxes,box.pieces,box.qty,box.volume,box.weight,price(box.sea),price(box.air),price(box.spend),x.idea,x.source,...[x.seller,x.sample,x.box].map(v=>v?"已核":"待核")],
      ["核验商品","上架日","上架天数","月销走势","采样月销","少评有量","店铺 ID","商品 ID","平台"],
      [check?.p.title,check?.proof.listed,check?.proof.age,check?.proof.trend,check?.proof.series.map(v=>v.join(" ")).join(" → "),check?(isLead(ranked,check.p)?"是":"否"):"",check?.p.shop_id,check?.p.item_id,check?(check.p.platform??"shopee"):""],
      [],["价格带","商品","店铺 ID","单价 R$","月销","月销记录日","评分","商品评价","少评有量","商品链接"],
      ...ranked.rows.map(p=>[label(p),p.title,p.shop_id,p.price,p.units,p.day,p.rating,p.review_count,isLead(ranked,p)?"是":"否",p.product_url??`https://shopee.com.br/product/${p.shop_id}/${p.item_id}`])];
    const cell=v=>{
      const text=String(v??"");
      const safe=typeof v==="string"&&/^[\s\u0000-\u001f]*[=+@-]/.test(text)?"'"+text:text;
      return '"'+safe.replaceAll('"','""')+'"';
    };
    const csv=lines.map(line=>line.map(cell).join(",")).join("\r\n");
    const a=document.createElement("a");
    a.href=URL.createObjectURL(new Blob(["\ufeff"+csv],{type:"text/csv;charset=utf-8"}));
    a.download="Leida-验证-"+g.group+"-"+g.band+".csv";a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),2000);
  };
  return (snap,key)=>{
    c=snap;
    if(!snap.groups.size){el.hidden=true;toast("请先采集家用品样本");return;}
    el.hidden=false;
    choose(key||g&&keyOf(g));
  };
}
