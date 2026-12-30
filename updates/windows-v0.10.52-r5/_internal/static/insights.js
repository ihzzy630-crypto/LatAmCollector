// Loaded only when the user asks for a breakdown. Reuse the visible report and quote.
import {feeRoom,bundle,reallocate,keyOf} from "./arrival_model.js?v=0.10.52-r5";
import {measure,minimumPrice} from "./platform_costs.js?v=0.10.51";

const FOOD="食品保鲜罩 · 100只";
const titles={peers:"同行店铺",source:"历史与季节性",cost:"单包成本与合单"};
const $=id=>document.getElementById("arr-"+id);
const median = values => {
  const a = [...values].sort((x,y)=>x-y);
  return (a[Math.floor(a.length/2)]+a[Math.ceil(a.length/2)-1])/2;
};

export function inspect(dialog,name,ctx){
  const {g,esc,report}=ctx;
  const caption=g?esc(g.group)+" · R$ "+esc(ctx.bandText(report.bands,g.band)):name==="cost"?"手动试算":"家用品全库";
  dialog.innerHTML=`<header class="panel-head">
    <div><h2 id="arr-insight-title">${titles[name]}</h2><small>${caption}</small></div>
    <button id="arr-dismiss" type="button" class="btn small secondary" autofocus>关闭</button>
    </header><div id="arr-${name}"></div>`;
  $("dismiss").onclick=()=>dialog.close();
  ({cost:costView,peers:shopView,source:seasonView})[name](ctx,dialog);
  if(!dialog.open)dialog.showModal();
  dialog.scrollTop=0;
  dialog.onclose=()=>{
    if(dialog.open)return;
    dialog.replaceChildren();
    const url=new URL(location.href);
    if(url.searchParams.get("view")===name){
      url.searchParams.set("view",document.querySelector(".arr-tabs [aria-pressed=true]")?.dataset.tab||"library");
      history.replaceState(history.state,"",url);
    }
  };
}

function shopView({g,report,s,unit,land=unit.land,origin="预估成本",stores,bandStores,fmt,cash,pct,esc,table,months}){
  const scopes=g?[["band","当前价格带"],["group","本细类全部价格带"]]:[];
  const [a,b]=months();
  scopes.push(["all","全库多款店"]);
  $("peers").innerHTML=`<div class="arr-shop-tools">
    <div class="segmented" role="group" aria-label="店铺对比范围">${scopes.map(([id,name])=>`<button data-range="${id}">${name}</button>`).join("")}</div>
    <span id="arr-shop-count"></span></div>
    <div id="arr-shop-table"></div><p class="panel-note" id="arr-shop-note"></p>`;
  const buttons=$("peers").querySelectorAll("[data-range]");
  function render(range){
    buttons.forEach(el=>el.setAttribute("aria-pressed",String(el.dataset.range===range)));
    const full=range==="all", rows=full?report.peers:range==="band"?bandStores:stores;
    const total=rows.reduce((v,r)=>v+r.units,0),info=report.info;
    const cost=full?unit.land:land, unitRate=s.weak*s.valid/10000/s.ticket;
    $("shop-count").textContent=full?`有月销 ${fmt(info.shops)} 家 · 多款店 ${fmt(info.multi)} 家 · 展示 ${rows.length} 家`:
      `${rows.length} 家动销店 · 月销 ${fmt(total)} 件${total?" · 前三店占 "+pct(rows.slice(0,3).reduce((v,r)=>v+r.units,0)*100/total):""}`;
    $("shop-table").innerHTML=rows.length?table(["店铺 / 编号","链接数","月销件数",...(full?[]:["销量占比"]),"首款占比","加权价 R$","保本可扣 / 件",...(full?[a+"低谷单",b+"低谷单"]:[])],
      rows.map(r=>{
        const label=esc(String(r.name||r.shop)),id=esc(String(r.shop)),share=total?r.units/total*100:0;
        return [`<button class="text-button arr-shop-link" title="${label} · 查看全店采样" data-shop="${id}">${label} ↗</button>${r.name?`<small>${id}</small>`:""}`,
          r.n,fmt(r.units),...(full?[]:[`<span class="sr-barval"><i style="width:${share}%"></i><b>${pct(share)}</b></span>`]),
          pct(r.share),cash(r.price),cash(feeRoom(r.price,cost,s.aim)?.balance),
          ...(full?r.daily.map(d=>fmt(Math.floor(d*unitRate))):[])];
      })):'<p class="panel-note">这个范围暂无动销店铺，可切换范围查看。</p>';
    $("shop-note").textContent=(full?"全库多款店按本机已采集样本展示，低谷单按同行水平换算。":
      "取本机该细类月销前 50 款，再按所选范围汇总有销量的链接。首款占比为店内最高月销款占该店样本的比例。")+
      `保本可扣按${full?"全局预估成本":origin} R$${cash(cost)} / 件测算，同行实际利润未知。点店铺看全店采样。`;
  }
  buttons.forEach(button=>button.onclick=()=>render(button.dataset.range));
  render(g?"band":"all");
}

function seasonView({g,report,fmt,pct,esc,table,openGroup,bandText}) {
  const t=report.info, years=report.benchmark.家用, mid=years.map(v=>median(v.map(x=>x[1])));
  const scale=Math.max(100,...mid.filter(Number.isFinite));
  const local=g?`<div class="arr-season-local">
    <h2>当前价格带</h2>
    <p>${g.history.length?"月销中位　"+g.history.map(([m,n,v])=>`${esc(m)}　${fmt(v,1)} 件（${n} 条）`).join("　·　"):"暂无历史月销读数。"}
    ${g.history.length===1?"　仅有一个采样月，暂不判断趋势。":""}</p>
    ${g.k?table(["目标月","预计日均（件）","去首店日均","历年情景范围"],
    g.months.map((v,i)=>[esc(report.months[i]),fmt(v.p50,1),fmt(v.without_top,1),fmt(v.low,1)+" – "+fmt(v.high,1)])):""}
    <p>${fmt(g.paired)} 条累计采样间隔满 24 小时，日增中位 ${fmt(g.daily,2)} 件。预计日均用于对照，不等于实际订单。</p>
  </div>`:"";
  $("source").innerHTML=`<div class="arr-explain">${local}
    <div class="arr-season">
      <div>
        <h2>巴西家用品季节指数</h2>
        <p class="muted">截至 ${report.reference} 的 30 天日均按 100 计 · 巴西行业参考</p>
        ${mid.map((value,i)=>`<div class="arr-line"><b>${report.months[i]}</b>
          <div class="arr-bar"><i style="width:${value/scale*100}%"></i></div>
          <strong>${fmt(value,1)}</strong><span>${value===100?"持平":(value>100?"高 ":"低 ")+pct(Math.abs(value-100))}</span></div>`).join("")}
      </div>
      <div>
        <h2>本机家用样本</h2>
        <p class="muted">${t.last?`${t.first} 至 ${t.last}`:"近 30 天暂无记录"}</p>
        <div class="arr-facts"><span><strong>${fmt(t.ready)}</strong>明确月销</span>
        <span><strong>${fmt(t.paired)}</strong>可比较日增</span></div>
        <small>${t.paired?"点细类查看逐次变化。":"累计销量还缺间隔满 24 小时的复采记录。"}</small>
      </div>
    </div>
    <details class="arr-fold" id="arr-history"><summary>各细类历史月销</summary><div></div></details>
    <details class="arr-fold"><summary>历年对照和数据来源</summary>
      ${table(["目标月","参考中位","各年相对基准"],years.map((v,i)=>[report.months[i],pct(mid[i]),v.map(([y,p])=>y+" 年 "+pct(p)).join("　")]))}
      <p><a href="https://sidra.ibge.gov.br/tabela/8882" target="_blank" rel="noreferrer">IBGE 8882 ↗</a> 巴西其他个人及家用品，2021 年 1 月至 2026 年 10 月未季调零售量。以采样日结束的 30 天为基准，取近五组可比年度目标月日均与基准之比的中位数。图中以最近采样日为例，单品用各自采样日。行业变化不能证明单款销量。</p>
    </details>
    <details class="arr-fold"><summary>怎么筛选和跟踪</summary>
      <p>截至 ${t.as_of}，近 30 天识别家用 ${fmt(t.n)} 条，${fmt(t.zero)} 条月销为零。单件低于 R$40，食品保鲜罩按 100 只一包。标题无法确认的混装、多价和异常读数不参与对比。未知月销不补零。</p>
      <p>在细类中收藏后，用 Chrome 助手开启复查。每次有效采集单独保存，月度表每条链接只取当月最后一次明确的滚动月销。点商品的「逐次销量」可查原记录。</p>
      <p>每千件链接数按有读数链接数乘 1,000 再除以样本月销总量。前五店按样本月销合并排名。组合要求至少 10 条明确月销、6 家动销店，前五占比低于 70%，两月中位有量，款数不超过样本数。</p>
      <p>单件贡献为成交价减销售总费和到仓成本。需贡献为正且达到目标贡献率才入选。开售后按留存件数计算，再扣新增日固定费。缺失开支可能高估实际利润。</p>
    </details>
  </div>`;
  $("history").ontoggle=()=>{
    const detail=$("history"), box=detail?.querySelector("div");
    if(!detail?.open || box.childElementCount) return;
    const history=report.groups.flatMap(g=>g.history.map(([month,n,v])=>[month,g,n,v]))
      .sort((a,b)=>b[0].localeCompare(a[0]) || b[2]-a[2]);
    box.innerHTML=history.length?table(["采集月","细类","价格带","明确读数","月销中位"],history.map(([month,g,n,v])=>[month,openGroup(g),esc(bandText(report.bands,g.band)),n,fmt(v,1)])):
      "<p>暂时没有明确月销记录。</p>";
  };
}

// A what-if price stays local until "采用此售价" is clicked.
// Older manual calculations keep their original unit values.
function costView({g,land,offer,origin="预估成本",sample,report,s,unit,apply,save,toast,esc,fmt,cash,table},dialog){
  const validMoney=p=>Number.isFinite(p)&&p>0&&p<40;
  const current=g?offer:unit.price;
  const values=g?{fixed:"",extra:0,bill:"",before:"",after:"",price:validMoney(offer)?offer:""}:unit;
  const slot=g?"leida-pack-v1-"+keyOf(g):null;
  if(slot){
    try{
      const memo=JSON.parse(localStorage.getItem(slot))??(g.group===FOOD?unit:{});
      for(const k of ["fixed","extra","bill","before","after"]){
        if(Number.isFinite(memo[k])&&memo[k]>=0)values[k]=memo[k];
      }
    }catch{}
  }
  land=land??unit.land;
  const unitInput=(k,label,attrs,placeholder="")=>`<label>${label}<input type="number" id="arr-unit-${k}" data-unit="${k}" value="${esc(values[k])}" placeholder="${placeholder}" ${attrs}></label>`;
  const optionalMoney='min="0" max="9999999" step="0.01"';
  const quantity='min="1" max="100000000" step="1"';
  $("cost").innerHTML=`<div class="arr-cost-tools">
        ${unitInput("price","试算售价 R$",'required min=".01" max="39.99" step=".01"')}
        ${g?'<button type="button" id="arr-use" class="btn small">采用此售价</button>':""}
        <span id="arr-unit-caption"></span></div>
        <div id="arr-room" aria-live="polite"></div>
        <div id="arr-near"></div>
        <details class="arr-fold" id="arr-bundle"><summary>一单卖 2–3 包，能省多少？</summary>
          <div class="actions arr-entries">
            ${unitInput("fixed","每单只扣一次 R$",optionalMoney,"待确认")}
            ${unitInput("extra","多一包增加 R$",optionalMoney+' required')}
            <span class="muted">只填综合成本以外、合单可省的费用。多包装单个 SKU 请用利润核算。</span>
          </div>
          <div id="arr-bundles" aria-live="polite"></div>
        </details>
        <details class="arr-fold"><summary>增加装货量，每包能省多少？</summary>
          <div class="actions arr-entries">
            ${unitInput("bill","整批固定开支 R$",optionalMoney,"已含在综合成本内")}
            ${unitInput("before","原可售包数",quantity)}
            ${unitInput("after","新可售包数",quantity)}
          </div>
          <p id="arr-spread" aria-live="polite"></p>
        </details>
`;
  if(g)$("use").onclick=()=>{
    if($("use").disabled)return;
    dialog.close();apply(values.price);
  };
  $("cost").oninput=e=>{
    const input=e.target,key=input.dataset.unit;
    if(!key)return;
    if(input.validity.valid)values[key]=input.value===""?"":input.valueAsNumber;
    if(input.validity.valid && (!slot || key!=="price")){
      if(!slot)save();
      else try{
        const {price,...fees}=values;
        localStorage.setItem(slot,JSON.stringify(fees));
      }catch{toast("本档合单参数未能保存");}
    }
    packageTest();
  };
  packageTest();
  function packageTest() {
    const {price,fixed,extra,bill,before,after}=values;
    const valid=k=>$("unit-"+k).validity.valid;
    const error=message=>`<p class="panel-note arr-warn">${message}</p>`;
    const budget=value=>value<0?`<span class="arr-warn">还差 ${cash(-value)}</span>`:cash(value);
    const allowed=g&&valid("price")&&price>=report.bands[g.band]&&price<report.bands[g.band+1];
    if(g)$("use").disabled=!allowed||price===current;
    $("unit-caption").textContent=`${origin} R$${cash(land)} / 包，含货损和仓操。${g?
      !allowed?"超出本档的价格仅供试算。":"采用后更新计划售价，不修改已加入的组合。":"按 Shopee 模板试算。"}`;
    const spread=reallocate(land,bill,before,after);
    $("spread").textContent=!["bill","before","after"].every(valid)?"请检查整批开支和可售包数。":
      [bill,before,after].includes("")?"只分摊总额不随数量变化的开支。采购和按重量、体积计费的部分保持每包不变。":
      spread?`新综合成本约 R$${cash(spread.landed)} / 包 · 每包${spread.saving<0?"多花":"节省"} R$${cash(Math.abs(spread.saving))}。按同一笔整批固定开支测算。`:
      "整批固定开支须小于原综合成本总额，包数须为正整数。";
    if (!valid("price")) {
      $("room").innerHTML=error("请填 0.01 到 39.99 之间的单包售价。");
      $("near").replaceChildren();
      $("bundles").replaceChildren();
      return;
    }
    const prices=[-1,0,1].map(x=>Math.round((price+x)*100)/100).filter(p=>p>0&&p<40);
    const room=feeRoom(price,land,s.aim);
    const natural={...s,ads:0};
    const profit=(p,r)=>cash(measure("shopee",p,land,r)?.profit);
    $("room").innerHTML=`<div class="arr-callout">${room.balance<0?`售价比综合成本低 R$${cash(-room.balance)}，扣费前已亏损。`:
      `卖 R$${cash(price)}，平台费、税和广告合计不超过 <strong>R$${cash(room.balance)}</strong> 才保本。`}
      <small>按 Shopee 日常费率试算保本售价，广告 ${s.ads}% 时 R$${cash(minimumPrice("shopee",land,s))}，零广告时 R$${cash(minimumPrice("shopee",land,natural))}。未计表外开支。</small></div>`+
      table(["每包售价","保本最多可扣","保留 "+s.aim+"% 最多可扣","利润 · 广告 "+s.ads+"%","利润 · 零广告"],prices.map(p=>{
        const r=feeRoom(p,land,s.aim);
        return [p===price?`<b class="arr-ok">${cash(p)} · 当前</b>`:cash(p),budget(r.balance),budget(r.target),profit(p,s),profit(p,natural)];
      }));
    const food=!g||g.group===FOOD;
    const nearby=food?report.cover?.filter(([p])=>!g||(p>=report.bands[g.band]&&p<report.bands[g.band+1])):(sample||[]).filter(p=>p.band===g.band).map(p=>[p.price,p.units,null,p.day]);
    const matched=(nearby||[]).filter(([p])=>Math.abs(p-price)<=1.000001);
    const med=matched.length?Math.round(median(matched.map(row=>row[0]))*100+1e-8)/100:null;
    const date=matched[0]?.[3];
    $("near").innerHTML=`<div class="arr-sample"><div>
      <b>${food?"食品保鲜罩 · 100 只装":"本细类前 50 款中的同档商品"} · 价差 ≤ R$1</b>
      <span>${matched.length} 条${matched.length?" · 中位价 R$"+cash(med)+" · 保本可扣 R$"+cash(feeRoom(med,land,0)?.balance):""}</span>
      ${matched.length&&matched.length<=3?`<span>${date&&matched.every(r=>r[3]===date)?esc(date)+" ":""}月销 ${matched.map(r=>fmt(r[1])).join(" / ")} 包</span>`:""}
      ${matched.length<10?'<span class="arr-warn">样本偏少，仅供比价</span>':""}</div>
      ${g?`<button class="text-button" data-group="${esc(keyOf(g))}">查看同组商品 ›</button>`:
      '<button class="text-button" data-food>查看保鲜罩商品 ›</button>'}</div>`;
    if(!valid("fixed") || !valid("extra")) {
      $("bundles").innerHTML=error("请核对订单费用，金额不能为负，最多两位小数。");
      return;
    }
    const rows=[1,2,3].map(n=>{
      const r=bundle(price,land,n,fixed,extra);
      return [n+" 包",cash(r.revenue)+(r.over?"（整单 ≥ 40）":""),cash(r.cost),cash(r.perPack),
        r.gain==null?"待确认":r.gain<0?"多花 "+cash(-r.gain):cash(r.gain),
        r.remaining==null?"—":budget(r.remaining)];
    });
    $("bundles").innerHTML=table(["每单","合计售价","合计综合成本","分摊费用 / 包","每包节省","保本还能扣 / 单"],rows)+
      `<p>${fixed===""?"待填每单固定费。每单只收一次的费用，每 R$1 在两包同卖时每包省 R$0.50，三包约省 R$0.67（增量费用为零时）。":
      "单包售价不变，先扣每包综合成本、每单额外费用和增加的打包或续重费。余下金额需覆盖其余销售费用。"} 合单仍算一单。</p>`;
  }
}
