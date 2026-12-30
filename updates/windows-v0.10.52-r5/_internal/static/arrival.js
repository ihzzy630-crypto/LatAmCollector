import {GOAL, specs, defaults, examples, keyOf, schedule, rate, risk, screen, shortlist,
  feeRoom,changeBasis,updatedQuote} from "./arrival_model.js?v=0.10.52-r5";

import {mountPicker,addCandidate,refLink,reference} from "./pick_catalog.js?v=0.10.52-r5";

const newUnit = () => ({land:5,price:12,fixed:"",extra:0,bill:"",before:"",after:""});
const formats = [0,1,2].map(d=>new Intl.NumberFormat("zh-CN",{minimumFractionDigits:d,maximumFractionDigits:d}));
const fmt = (x,d=0) => Number.isFinite(x) ? formats[d].format(x) : "—";
const cash = x => fmt(x,2);
const pct = x => x==null ? "—" : fmt(x,1)+"%";
const table = (titles,rows) => `<div class="table-scroll"><table><thead><tr>${titles.map(t=>`<th>${t}</th>`).join("")}</tr></thead>
  <tbody>${rows.map(row=>`<tr>${row.map(t=>`<td>${t}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
const monthly = m => Number(m.slice(5))+" 月";
const bandText = (a,i) => `${a[i]}–<${a[i+1]}`;
const field = (k,v,title,min,max,step) => `<label>${title}<input id="arr-${k}" type="number" value="${v}" required min="${min}" max="${max}" step="${step}"></label>`;
const pair = (g,n=1) => ({group:g.group,band:g.band,n,price:g.price,land:"",fee:"",inclusive:true});
const ymd = d => d.toISOString().slice(0,10);

const icons={
  valid:"M12 3 2 8l10 5 10-5-10-5Zm-10 9 10 5 10-5M2 16l10 5 10-5",
  picks:"M21 12a9 9 0 1 1-9-9 9 9 0 0 1 9 9Zm-13 0 3 3 5-6",
  loss:"M10.3 4a2 2 0 0 1 3.4 0l8 14a2 2 0 0 1-1.7 3H4a2 2 0 0 1-1.7-3l8-14ZM12 9v4m0 3.6v.1",
  plan:"M21 12a9 9 0 1 1-9-9 9 9 0 0 1 9 9Zm-4 0a5 5 0 1 1-5-5 5 5 0 0 1 5 5ZM12 12h.01",
  settings:"M3 7h10m4 0h4M3 17h4m4 0h10M17 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM11 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z",
  search:"M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6",
  down:"m6 9 6 6 6-6", next:"m9 6 6 6-6 6", plus:"M5 12h14M12 5v14",
  download:"M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5",
  expand:"M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6",
  shrink:"M10 4v6H4m10-6v6h6M4 14h6v6m4 0v-6h6"
};
const icon=name=>`<svg class="arr-ico" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${icons[name]}"/></svg>`;

// Keep the original decision and all warnings. Only the collapsed summary is condensed.
function riskSummary(r,esc) {
  if(r.pick) return '<span class="arr-tag ready">优先询价</span>';
  const verdict=r.test?.verdict;
  const [tone,label]=verdict==="压力下亏损"?["loss","压力亏损"]:
    verdict==="刚好保本" || verdict==="低于目标"?["warn",verdict]:["review","需复核"];
  const reasons=r.warnings.length?r.warnings:[r.reason];
  const age=reasons.find(x=>/未更新|超.*天|日期/.test(x));
  const lead=reasons.find(x=>x.startsWith("前五店占"));
  const hints=[age,lead?.replace("前五店占","前五占"),r.riskText==="头部集中" && lead?"":r.riskText].filter(Boolean);
  if(!hints.length) hints.push(reasons[0]);
  return `<details class="arr-reasons"><summary title="${esc(r.reason)}">
    <span class="arr-tag ${tone}">${label}</span><span class="arr-hints">${hints.map(x=>`<span>${esc(x)}</span>`).join("")}</span>${icon("down")}
    </summary><ul>${reasons.map(x=>`<li>${esc(x)}</li>`).join("")}</ul></details>`;
}

function readState(storage) {
  const today = new Date();
  const send = ymd(new Date(Date.UTC(today.getFullYear(),today.getMonth()+1,0)));
  const result = {send, params:{...defaults, manual:false,checkFees:true}, plan:null, trial:[10,5], unit:newUnit()};
  try {
    const data = JSON.parse(localStorage.getItem(storage) || localStorage.getItem(storage.replace("-v2-home","-v1")));
    if (!data) return result;
    if(Number.isFinite(data.cube)&&data.cube>0&&data.cube<=10000)result.cube=data.cube;
    if(Number.isInteger(data.interval)&&data.interval>0&&data.interval<=365)result.interval=data.interval;
    result.legacy=!localStorage.getItem(storage);
    if (typeof data.params?.manual==="boolean") result.params.manual=data.params.manual;
    for (const k of Object.keys(result.unit)) {
      const x=data.unit?.[k];
      if (Number.isFinite(x) && x>=0 && x<=1e9 && (!["price","land"].includes(k) ||
          x>0 && x<=(k==="price"?39.99:9999))) result.unit[k]=x;
    }
    for (const [k,,v,min,max,step] of specs) {
      // Migrate the plan and quotes. Old percentages were based on gross sales.
      if (data.params?.platform!=null && ["ads","tax","ops","loss"].includes(k)) continue;
      const x = data.params?.[k];
      result.params[k] = Number.isFinite(x) && x>=min && x<=max && (!step || Number.isInteger(x)) ? x : v;
    }
    if (schedule(data.send,result.params.days,result.params.buffer) && data.send >= "2000-01-01" && data.send <= "2098-12-31") result.send=data.send;
    if(Array.isArray(data.trial) && data.trial.length===2 && data.trial.every(n=>Number.isFinite(n)&&n>=0) &&
       data.trial[0]<100 && data.trial[1]+result.params.ads<=100) result.trial=data.trial;
    if (Array.isArray(data.plan)) {
      const keys = new Set();
      result.plan = data.plan.filter(a=>{
        if (!a || typeof a.group!=="string" || !Number.isInteger(a.band) || a.band<0 || a.band>5 ||
          !Number.isFinite(a.n) || !Number.isFinite(a.price) || !(a.land==="" || Number.isFinite(a.land)) ||
          keys.has(keyOf(a))) return false;
        a.source=reference(a.source);
        if(a.ship && (!["boxes","qty","volume","cost"].every(k=>Number.isFinite(a.ship[k])&&a.ship[k]>0) ||
          !["sea","air"].includes(a.ship.route))) delete a.ship;
        a.inclusive=a.inclusive===true;
        const rule=a.trial;
        if(!Array.isArray(rule)||rule.length!==2||!rule.every(n=>Number.isFinite(n)&&n>=0)||rule[0]>=100||rule[1]>100)delete a.trial;
        if(a.ship){
          const v=a.ship;
          if(!Number.isInteger(v.perSet)||v.perSet<1)v.perSet=1;
          if(!Number.isInteger(v.pack)||v.pack<1)delete v.pack;
          if(!Number.isFinite(v.original)||v.original<=0)delete v.original;
        }
        a.forceRisk=a.forceRisk===true;
        if (!Number.isFinite(a.fee)) a.fee="";
        keys.add(keyOf(a));
        return true;
      });
    }
  } catch { /* The analysis is still available without persistent storage. */ }
  return result;
}

export function mount(root, ui) {
  let request=0, detailSeq=0, loading=false;
  const {api, jsonOptions, escapeHtml:esc, toast} = ui;
  const $ = id => document.getElementById("arr-"+id);
  const storage = "leida-arrival-v2-home";
  const state = readState(storage), s = state.params, unit=state.unit;
  let selected="library", listPage=1, searchTimer, scoreKey, scores, scoreReport;
  let report, groups, timing, result, filtered=[], comparisons, viewed, items=[], page=1;
  const style = document.createElement("link");
  style.rel="stylesheet";
  style.href="/static/arrival.css?v=0.10.52-r5";
  document.head.append(style);
  const controls = list => list.map(([k,title,,min,max,step])=>field(k,s[k],title,min,max,step || ".01")).join("");
  root.innerHTML=`
    <section id="arr-fields" class="panel panel-body">
        <div class="arr-schedule">
          <label>发货日期<input type="date" id="arr-send" required min="2000-01-01" max="2098-12-31" value="${state.send}"></label>
          <div id="arr-dates"></div>
          ${field("unit-land",unit.land,"预估综合成本 R$ / 件",.01,9999,.01)}
          ${controls(specs.slice(3,4))}
          <button class="btn small secondary" id="arr-toggle" aria-expanded="false" aria-controls="arr-settings">${icon("settings")}<span>调整参数</span></button>
        </div>
        <div id="arr-settings" hidden>
          <h3>物流与全店目标</h3><small id="arr-aim-note"></small>
          <div class="arr-settings">${controls([...specs.slice(0,3),...specs.slice(4,8),...specs.slice(-1)])}</div>
          <details><summary>模拟费率 <span id="arr-rates"></span></summary>
            <div class="arr-settings">${controls(specs.slice(8,-1))}</div>
            <p>同价选品使用预估成本。选品验证可对照原组合报价和新试算，确认采纳后才更新组合。综合成本已含货损和仓操。多件装按一份可售商品计价。</p>
          </details>
        </div>
    </section>
    <div id="arr-message" role="status" class="panel panel-body">正在读取本机家用品…</div>
    <div id="arr-content" class="panel" hidden>
      <div class="arr-head">
      <nav class="arr-tabs" aria-label="选品分析">
        <button data-tab="library">同价选品</button>
        <button data-tab="verify" title="核验商品、同行店铺、历史与季节性，试算单包成本">选品验证</button>
        <button data-tab="plan">千单组合 <span id="arr-badge"></span></button>
      </nav>
      <button type="button" id="arr-trial-toggle" data-part="library" hidden aria-expanded="false" aria-controls="arr-trial">
        压力条件<span id="arr-rule"></span>${icon("down")}
      </button>
      </div>
      <div id="arr-conditions" hidden>
          <div id="arr-trial" class="arr-fold" hidden>
            <div class="actions arr-entries">
              ${field("discount",state.trial[0],"降价幅度 %",0,99.99,.01)}
              ${field("extra-ads",state.trial[1],"广告增加（百分点）",0,100,.01)}
              <span id="arr-assumptions" role="status"></span>
            </div>
            <p>压力价 = 同组中位价 × (1 − 降价幅度)。单件贡献 = 售价 − 平台费 − 广告费 − 税费 − 综合成本。贡献率 = 单件贡献 ÷ 售价 × 100%。</p>
            <p>达标成本上限 = 压力价 × (1 − 目标贡献率) − 压力下的销售费用，向下取到分。上限为负表示零成本也达不到目标。平台费按 Shopee 模板随售价重新分档，广告和税率可在「调整参数」中修改。综合成本含货损和仓操。仅模拟费用，不预测销量。</p>
            <p>单品月销超过 7 天未更新，或同组至少一半读数超过 7 天，需复查。</p>
          </div>
      </div>
      <div data-part="verify" hidden>
        <div id="arr-check-error" class="panel-note" role="status" hidden></div>
        <div id="arr-verify"></div>
      </div>
      <section data-part="plan" hidden>
        <div aria-live="polite" id="arr-verdict"></div>
        <header class="panel-head"><h2>候选组合 <span class="muted small" id="arr-count"></span></h2>
          <div class="actions"><select id="arr-mode" aria-label="销售费用来源">
            <option value="manual">按每件实际费用</option><option value="simulate">按 Shopee 模板模拟</option>
          </select>
          <button class="btn secondary small" id="arr-add-demo">补入示例组</button>
          <button class="btn soft small" id="arr-find">＋ 选品类</button>
          <button class="btn secondary small" id="arr-export">导出测算</button></div>
        </header>
        <div id="arr-audit" hidden></div>
        <div id="arr-cargo" hidden>
          <div><b>试单排柜</b><span id="arr-cargo-sum"></span>
            <small>每组使用一批试单库存，不乘款数。入选组按表格顺序装整箱，空运不占柜容。补货按相同批量到仓，留空只计首批。</small></div>
          <label>可用柜容 m³<input type="number" id="arr-cube" min=".01" max="10000" step=".01" placeholder="选填" value="${state.cube??""}"></label>
          <label>每隔几天补货<input type="number" id="arr-interval" min="1" max="365" step="1" placeholder="无补货" value="${state.interval??""}"></label>
          <strong id="arr-room-left"></strong>
          <section id="arr-budgets"></section>
        </div>
        <div id="arr-plan"></div>
        <div class="panel-note" id="arr-summary"></div>
        <details class="arr-fold" id="arr-tests"><summary>千单压力测试与迟到风险</summary><div id="arr-stress"></div></details>
      </section>
      <div data-part="library" id="arr-library" hidden>
          <div id="arr-brief" aria-label="筛选与组合进度"></div>
          <div class="arr-tools actions">
            <label class="arr-searchbox">${icon("search")}<input id="arr-query" type="search" placeholder="搜索品类，如保鲜罩" aria-label="搜索品类"></label>
            <select id="arr-band" aria-label="价格带"></select>
            <select id="arr-scope" aria-label="样本范围"><option value="valid">有明确月销</option><option value="picks">优先询价</option><option value="loss">压力无盈余</option><option value="weak">样本或竞争风险</option><option value="solid">样本充足且分散</option><option value="room">有销售费用空间</option><option value="fit">已报价且入选</option><option value="">含缺失读数</option></select>
            <select id="arr-order" aria-label="排序"><option value="evidence">综合优先</option><option value="money">压力贡献优先</option><option value="units">较弱月销量优先</option><option value="cap">费用空间优先</option><option value="coverage">样本多优先</option><option value="cr">竞争分散优先</option></select>
            <button class="text-button" type="button" data-scope="valid" id="arr-reset" hidden>清空筛选</button>
            <div class="actions arr-actions">
              <button class="btn small" id="arr-import" aria-haspopup="dialog">${icon("plus")}从采集库导入</button>
              <button class="btn secondary small" id="arr-csv">${icon("download")}导出筛选结果</button>
              <button class="btn secondary small" type="button" id="arr-focus" aria-pressed="false" title="展开表格" aria-label="展开表格">${icon("expand")}</button>
            </div>
          </div>
          <section id="pick-comparison" aria-label="已导入商品对比" hidden></section>
          <div id="arr-options"></div>
          <footer class="arr-footer">
            <span id="arr-found"></span>
            <p id="arr-lib-note"></p>
            <div id="arr-nav" class="actions"><button class="btn small secondary" id="arr-before">上一页</button><span id="arr-location"></span><button class="btn small secondary" id="arr-after">下一页</button></div>
          </footer>
      </div>
    </div>
    <dialog id="arr-insight" aria-labelledby="arr-insight-title"></dialog>
    <dialog id="arr-detail">
      <header class="panel-head"><h2 id="arr-title"></h2><button id="arr-close" class="btn secondary small">关闭</button></header>
      <div id="arr-track" class="panel-body"></div>
      <form id="arr-search" class="actions"><input type="search" id="arr-word" maxlength="80" placeholder="按葡语标题搜商品" aria-label="葡语商品标题">
        <button class="btn small secondary">搜索</button><span id="arr-pages"></span>
        <button type="button" class="btn small secondary" id="arr-prev">上一页</button>
        <button type="button" class="btn small secondary" id="arr-next">下一页</button>
      </form>
      <div id="arr-items"></div>
    </dialog>`;
  const modal=$("detail");
  const picker=mountPicker(root,ui,()=>({
    plan:state.plan,groups,filtered,s,total:unit.land,months:months(),asOf:report.info.as_of,
    discount:$("discount").valueAsNumber,extra:$("extra-ads").valueAsNumber
  }),p=>{
    if(result.rows.some(x=>x.invalid)){toast("先在千单组合修正标红的输入。");return;}
    const change=addCandidate(state.plan,p,groups.get(keyOf(p)));
    if(change==="unavailable")return toast("同价样本已变化，请更新分析。");
    if(change!=="existing"){
      draw();calculate();
      toast(change==="linked"?"已关联原组合，售价、成本和款数保持不变":"已加入千单组合，请填实际成本");
    }
    if(change==="existing")switchView("plan");
  });
  $("import").onclick=()=>{clearTimeout(searchTimer);library();if(!$("import").disabled)picker.open();};
  $("aim").setAttribute("aria-describedby","arr-aim-note");
  $("mode").value=s.manual?"manual":"simulate";
  function settings(open) {
    $("settings").hidden=!open;
    $("toggle").setAttribute("aria-expanded",String(open));
    $("toggle").lastElementChild.textContent=open?"收起参数":"调整参数";
  }
  function save() {
    try {
      localStorage.setItem(storage,JSON.stringify(state));
      $("store").textContent="已保存在此浏览器";
    } catch { $("store").textContent="浏览器未允许保存，关闭页面将丢失输入"; }
  }
  function alertText(text) {
    $("message").textContent=text;
    $("message").hidden=!text;
    $("content").hidden=!!text;
  }
  const title = a => esc(a.group)+" · "+esc(bandText(report.bands,a.band));
  const openGroup = a => `<button class="text-button" title="${esc(a.group)}" data-group="${esc(keyOf(a))}">${esc(a.group)}</button>`;
  const verifyAction=g=>`<button class="text-button arr-verify-btn" data-study="${esc(keyOf(g))}" title="验证竞品，模拟试单装箱">验证</button>`;
  const months = () => report.months.map(monthly);
  const low = (g,i) => g?.months[i].p50*s.real*s.valid*s.weak/1000000/s.ticket;
  function dates() {
    const windows=timing.windows;
    const room=feeRoom(20,unit.land,s.aim).target;
    $("aim-note").textContent=`目标贡献率是扣完综合成本和销售费用后，希望留下的售价比例，用于覆盖固定开支和利润。以 R$20 为例，按 ${s.aim}% 至少留 R$${cash(Math.ceil(20*s.aim-1e-8)/100)}，成本 R$${cash(unit.land)}，${room>=0?"销售费用最多 R$"+cash(room):"即使零销售费用也差 R$"+cash(-room)}。`;
    $("dates").innerHTML=`${icon("next")}<span>预计到港<b>${timing.port}</b></span>
      ${icon("next")}<span>预计开售<b>${timing.sale}</b></span>
      <span class="arr-days">可售天数<b>${windows.map(w=>monthly(w.month)+" "+(w.span-w.lost)+" 天").join(" · ")}</b></span>`;
    $("rates").textContent=` · Shopee · 广告 ${s.ads}% · 税 ${s.tax}% · 货损 ${s.loss}% · 仓操 R$${cash(s.ops)}`;
  }
  function validate() {
    if ($("fields").querySelector("input:invalid")) {
      $("dates").textContent="";
      if ($("settings").querySelector("input:invalid")) {
        settings(true);
        if ($("settings").querySelector("details input:invalid")) $("settings").querySelector("details").open=true;
      }
      alertText("请先填写有效的日期、天数和费用。");
      return false;
    }
    for(const [k] of specs) s[k]=Number($(k).value);
    state.send=$("send").value;
    unit.land=Number($("unit-land").value);
    timing=schedule(state.send,s.days,s.buffer);
    if (!timing || rate(s)>=1) {
      if (rate(s)>=1) {settings(true); $("settings").querySelector("details").open=true;}
      alertText("请检查发货日期，广告和税费合计须低于 100%。");
      return false;
    }
    dates();
    return true;
  }
  function demos() {
    const present=new Set(state.plan.map(keyOf));
    for(const [group,band] of examples) {
      const key=keyOf({group,band}), g=groups.get(key);
      if (!present.has(key) && g?.k) state.plan.push(pair(g,4));
    }
  }
  async function load(force=false) {
    const id=++request;
    if(!validate()) { loading=false; return; }
    const month=timing.windows[0].month;
    if(!force && report?.months[0]===month) {
      loading=false;
      alertText("");
      calculate();
      return;
    }
    loading=true;
    alertText("正在读取本机同价商品和逐次销量…");
    try {
      const data=await api("/api/radar/arrival?"+new URLSearchParams({month,home:true,refresh:force}),{cache:"no-store"});
      if(id!==request) return;
      report=data;
      groups=new Map(data.groups.map(g=>[keyOf(g),g]));
      if(!state.plan) state.plan=[];
      // Old plans are kept intact under their original key. Only carry over matching home groups.
      if(state.legacy) {
        state.plan=state.plan.filter(a=>groups.has(keyOf(a)));
        state.legacy=false;
      }
      $("changed").hidden=true;
      const oldBand=$("band").value;
      $("band").innerHTML='<option value="">全部价格带</option>'+data.bands.slice(0,-1)
        .map((_,i)=>`<option value="${i}">R$ ${esc(bandText(data.bands,i))}</option>`).join("");
      $("band").value=oldBand;
      draw();
      calculate();
      alertText("");
    } catch(e) {
      if(id===request) alertText(e.message+"　请点击顶部刷新重试。");
    } finally { if(id===request) loading=false; }
  }
  function draw() {
    const cell=(i,k,v,min,max,step,desc)=>`<input aria-label="${title(state.plan[i])} ${desc}" type="number"
      data-row="${i}" data-key="${k}" min="${min}" max="${max}" step="${step}" value="${esc(v)}" ${["land","fee"].includes(k)?'placeholder="待填"':"required"}>`;
    const [m,n]=months();
    $("plan").innerHTML=state.plan.length ? table(["细类 · R$","款数","售价","成本 / 份",...(s.manual?["销售费 / 份"]:[]),s.manual?"目标可扣费":"目标成本上限","日常贡献","压力贡献",m+"低谷单",n+"低谷单","结果",""],
      state.plan.map((a,i)=>[
        (groups.has(keyOf(a))?openGroup(a):esc(a.group))+`<small>${esc(bandText(report.bands,a.band))}</small>`+refLink(a.source,esc)+(a.ship?`<small>${a.ship.route==="sea"?"海运":"空运"} · ${a.ship.boxes} 箱 · ${a.ship.qty} 份 × ${a.ship.perSet||1} 件</small>`:""),
        cell(i,"n",a.n,1,500,1,"款数"),cell(i,"price",a.price,report.bands[a.band]||.01,report.bands[a.band+1]-.01,.01,"售价"),
        `<select data-basis="${i}" aria-label="成本口径"><option value="total" ${a.inclusive?"selected":""}>综合</option><option value="land" ${!a.inclusive?"selected":""}>裸到仓</option></select> `+
          cell(i,"land",a.land,.01,9999,.01,"每件成本"),
        ...(s.manual?[cell(i,"fee",a.fee??"",0,9999,.01,"销售费")+`<div id="arr-confirm${i}" class="arr-confirm"></div>`]:[]),
        ...["cap","margin","pressure","first","second","status"].map(k=>`<span id="arr-${k}${i}"></span>`),
        (groups.has(keyOf(a))?verifyAction(a):"")+`<button class="text-button" data-drop="${i}">移除</button>`
      ])) : '<p class="panel-note">从同价选品加入家用品，再填写实际成本。综合成本已含货损和仓操。</p>';
  }
  function calculate() {
    if(!report) return;
    result=screen(state.plan,groups,s,timing,report.bands,report.info.as_of,state);
    const {rows}=result;
    $("badge").textContent=rows.length?String(rows.length):"";
    tab(selected);
    if(pendingTopic){
      const name=pendingTopic;pendingTopic=null;
      explore(name);
    }
    if(!rows.some(r=>r.invalid)) save();
  }
  function cargo(){
    const items=state.plan.map(a=>a.ship).filter(Boolean);
    $("cargo").hidden=!items.length;
    if(!items.length)return;
    const sum=k=>items.reduce((v,a)=>v+a[k],0), cube=state.cube;
    const volume=items.reduce((v,a)=>v+(a.route==="sea"?a.volume:0),0);
    const weight=items.every(v=>Number.isFinite(v.weight)&&v.weight>0)?fmt(sum("weight"),2)+" kg":"毛重未齐";
    const {budget:b}=result;
    $("cargo-sum").textContent=`全部 ${items.length} 组试单 · ${fmt(sum("boxes"))} 箱 · ${fmt(sum("qty"))} 份 · 海运 ${volume.toFixed(3)} m³ · ${weight}`;
    const amount=v=>v==null?"待报价":"R$ "+cash(v);
    $("budgets").innerHTML=`<span>原试单 · ${b.count} 组 <b>${amount(b.original)}</b></span>
      <span>当前报价 · ${b.count} 组 <b>${amount(b.current)}</b></span>
      <span>较原试单 <b>${b.delta==null?"—":(b.delta>0?"+":"")+amount(b.delta)}</b></span>
      <span>入选预算 · ${b.chosen} 组 <b>${amount(b.accepted)}</b></span>`;
    const space=$("room-left"), diff=cube-volume;
    space.className=diff< -1e-8?"arr-negative":"arr-ok";
    space.textContent=!cube?"":`全部试单${diff< -1e-8?"超出":"剩余"} ${Math.abs(diff).toFixed(3)} m³ · ${pct(volume/cube*100)}`;
  }
  for(const k of ["cube","interval"]) $(k).oninput=()=>{
    state[k]=$(k).validity.valid&&$(k).value?$(k).valueAsNumber:null;
    calculate();
  };
  function portfolio() {
    cargo();
    const {rows,fit,accepted,normal,delivery:d,reviewCount}=result, [m,n]=months();
    const forced=accepted.filter(r=>r.stressMargin< -1e-8).length;
    $("count").textContent=` · 日常达标 ${normal.reduce((n,r)=>n+r.n,0)} 款 · 稳健 ${accepted.reduce((n,r)=>n+(r.stressMargin< -1e-8?0:r.n),0)} 款${forced?" · 手动纳入 "+forced+" 组":""}`;
    const due=rows.filter(r=>r.pendingFee).length;
    $("audit").hidden=!due;
    $("audit").innerHTML=due ? `<b>${due} 组销售费待复核</b>　暂不计入组合。请核对费用，或 <button class="text-button" id="arr-try">按模板重算</button>。原报价会保留。` : "";
    rows.forEach((r,i)=>{
      if(s.manual){
        const box=$("confirm"+i);
        box.innerHTML=r.feeReview?'口径已变，请重填销售费':r.lowFee ? `模板平台费 ${cash(r.benchmark)} <button class="text-button" data-confirm="${i}" aria-pressed="${!r.pendingFee}">${r.pendingFee?"已核实实扣":"撤销核实"}</button>` : "";
      }
      const put=(k,v,warn=false)=>{
        const el=$(k+i);
        el.textContent=v;
        el.className=warn?"arr-warn":k==="status"?"arr-ok":"";
      };
      const head=s.manual ? feeRoom(r.price,r.land,s.aim) : null;
      const cap=s.manual?head?.target:r.cap;
      put("cap",r.invalid?"—":cash(cap),cap<0);
      put("margin",r.pendingFee?"待核":cash(r.margin),r.margin!=null && r.margin<=0);
      const loss=r.stressMargin< -1e-8;
      put("pressure",cash(r.stressMargin),loss);
      const hint=document.createElement("small");
      hint.textContent=`降价 ${r.rule[0]}% · 广告 +${r.rule[1]} 个点`;
      $("pressure"+i).append(hint);
      put("first",r.usable && fit.daily[0].count?fmt(r.n*low(r.g,0),2):"—");
      put("second",r.usable && fit.daily[1].count?fmt(r.n*low(r.g,1),2):"—");
      put("status",r.reason || (loss?"压力亏损 · 手动入选":s.manual?"入选":"模拟入选"),!!r.reason||loss);
      if(r.normal&&loss){
        const button=document.createElement("button");
        button.className="text-button";button.dataset.force=i;
        button.textContent=r.forceRisk?"撤销纳入":"手动纳入";
        $("status"+i).append(document.createElement("br"),button);
      }
      if(r.salesNote){
        const status=$("status"+i);
        status.className="arr-negative";
        status.append(document.createElement("br"),r.salesNote);
      }
      $(`cap${i}`).title=s.manual?"保本可扣 R$"+cash(head?.balance):"保本成本上限 R$"+cash(r.balance);
    });
    const lost=fit.daily.reduce((n,w)=>n+w.lost,0);
    const short=lost*Math.max(0,GOAL-s.existing);
    const invalidSupply=!!$("cargo").querySelector("input:invalid")&&!$("cargo").hidden;
    const outcome=!report.info.ready ? "缺少近期同价月销" : !accepted.length ? "暂无入选组合" :
      !fit.daily.some(v=>v.count)?"测算期内未开售":invalidSupply?"请修正柜容或补货周期":
      d.overflow?"超柜，请分批或调整":fit.gap?"开售后需求不足":short?"开售前有缺口":
      !fit.positive?"贡献未覆盖固定费":d.missingStock?"库存待补":d.noCube?"柜容待填":
      d.missing?"库存不足，需补货":!d.passes?"交付贡献未覆盖固定费":forced?"含压力亏损款，需复核":
      reviewCount?"按历史月销测算达标":"供需测算通过，需实单验证";
    const supplyNote=!accepted.length?"待选品":d.missingStock?d.missingStock+" 组无箱规":
      d.overflow?d.overflow+" 箱未装入":d.noCube?"暂未限制柜容":state.interval?"每 "+state.interval+" 天补货":"仅计首批";
    const coverage=d.days==null?"—":(d.depleted?"":"≥ ")+d.days+" 天";
    const box=(name,value,hint)=>`<div><span>${name}</span><strong>${value}</strong><small>${hint}</small></div>`;
    $("verdict").innerHTML=`<div class="arr-banner ${d.passes&&!forced&&!reviewCount&&!invalidSupply?"pass":""}"><b>${s.manual?"":"模拟 · "}${outcome}</b>
      ${reviewCount?`<b class="arr-negative">${reviewCount} 组入选商品需复查月销</b>`:""}
      <span>入选 ${fit.links} 款 · 目标 1,001 单 / 日${short?` · 开售前 ${lost} 天共缺 ${fmt(short)} 单`:""}${forced&&!outcome.includes("压力亏损")?" · 含手动纳入的压力亏损款":""}</span></div>
      <div class="arr-metrics">${box("全店原有低谷 / 日",fmt(s.existing)+" 单","新品日均需卖出 "+fmt(result.target)+" 份")}
      ${fit.daily.map((v,i)=>box([m,n][i]+"开售后低谷 · 需求 / 可交付",!v.count?"未开售":fmt(v.low)+" / "+(d.missingStock||invalidSupply?"待核":fmt(d.daily[i].low)),
        !v.count?"当月不评估固定费":v.profit==null?"新品贡献待核":"需求口径贡献 R$"+cash(v.profit)+" / 日")).join("")}
      ${box("开售后连续可供",invalidSupply?"—":coverage,supplyNote)}</div>`;
    $("summary").innerHTML=`${s.manual?"裸到仓报价的销售费应含货损和仓操，综合报价请扣除这两项。压力模拟在手填费用上加减模板费差。":
      `Shopee 模板按售价分档，广告 ${s.ads}%、税 ${s.tax}%，仅裸到仓价加计货损 ${s.loss}% 和仓操 R$${cash(s.ops)} / 份。`}
      压力亏损默认不入选。可交付量按入选组的试单库存、柜容和到货间隔逐日扣减，展示每月最低日单量。
      ${accepted.length?"按需求测算新品贡献 "+fit.daily.map((v,i)=>months()[i]+(v.count?" R$"+cash(v.full):"未开售")).join("，")+"。":""}
      ${rows.some(r=>r.invalid)?'<b class="arr-warn">请核对标红输入，售价须在本行区间内。</b>':""}`;
    $("export").disabled=rows.some(r=>r.invalid)||!rows.length||invalidSupply;
    if($("tests").open) stress();
  }
  const trialColumns=["原单件贡献","压力价","压力销售费","压力单件贡献","压力贡献率 %","达标成本上限","压力判断"];
  function trialValues(r) {
    if (!r) return ["","","","","","","售价过低"];
    const {base,stress,verdict}=r;
    return [base.contribution,stress.price,stress.price-stress.before,stress.contribution,
      stress.percent,stress.cap].map(x=>x.toFixed(2)).concat(verdict);
  }
  function checkPressure(){
    const discount=$("discount").valueAsNumber, extra=$("extra-ads").valueAsNumber;
    if ($("trial").querySelector("input:invalid") || s.ads+extra>100) {
      $("assumptions").textContent="降价须低于 100%，广告合计不能超过 100%。";
      $("trial").setAttribute("data-invalid","");
      showTrial(true);
      $("rule").textContent="请修正压力条件";
      $("import").disabled=$("csv").disabled=$("nav").hidden=true;
      document.getElementById("pick-comparison").hidden=true;
      for (const k of ["options","brief","found","lib-note"]) $(k).replaceChildren();
      return false;
    }
    $("trial").removeAttribute("data-invalid");
    $("rule").textContent=`降价 ${discount}% · 广告 +${extra} 个百分点`;
    $("assumptions").textContent=`广告 ${s.ads}% → ${fmt(s.ads+extra,2)}% · 税费 ${s.tax}% · 目标贡献率 ${s.aim}%`;
    if(state.trial[0]!==discount || state.trial[1]!==extra){
      state.trial=[discount,extra];
      result=screen(state.plan,groups,s,timing,report.bands,report.info.as_of,state);
      if(!result.rows.some(r=>r.invalid))save();
    }
    return true;
  }
  function library() {
    if(!result) return;
    const band=$("band").value, scope=$("scope").value, sort=$("order").value;
    const term=$("query").value.trim().toLowerCase();
    const current=new Map(result.rows.map(r=>[keyOf(r),r]));
    if(!checkPressure())return;
    const [discount,extra]=state.trial;
    const memo=[s.ads,s.tax,s.aim,unit.land,discount,extra].join("/");
    if(scoreReport!==report || scoreKey!==memo){
      scores=report.groups.map(g=>shortlist(g,s,unit.land,discount,extra,report.info.as_of));
      scoreKey=memo; scoreReport=report;
    }
    const valid=scores.filter(r=>r.g.k), losses=r=>r.test && r.test.stress.contribution<=1e-8;
    const tile=(filter,name,count,tip)=>`<button type="button" ${filter==="plan"?'data-tab="plan"':
      `data-scope="${filter}" aria-pressed="${scope===filter && !term && !band}"`}>
      <span class="arr-symbol">${icon(filter)}</span><span class="arr-kpi">${name}<b>${fmt(count)}</b>${filter==="plan"?" 单":""}<small>${tip}</small></span>
      ${filter==="plan"?icon("next"):""}</button>`;
    const fit=result.fit;
    const age=report.info.last ? Math.round((Date.parse(report.info.as_of)-Date.parse(report.info.last))/86400000):null;
    $("brief").innerHTML=tile("valid","同价组",valid.length,age==null?"暂无月销":"最近样本 "+report.info.last+(age>7?" · "+age+" 天前":""))+
      tile("picks","优先询价",valid.filter(r=>r.pick).length,"压力达标且无采购预警")+
      tile("loss","压力无盈余",valid.filter(losses).length,"降价加投后每件贡献 ≤ 0")+
      tile("plan","需求日缺口",fit.gap,`${fit.links} 款入选 · ${result.reviewCount?`<span class="arr-negative">${result.reviewCount} 组月销待复查</span>`:"未计库存限制"}`);
    $("reset").hidden=!term && !band && scope==="valid";
    const out=scores.filter(r=>{
      const {g}=r;
      if(band!=="" && +band!==g.band || !g.group.toLowerCase().includes(term)) return false;
      if(scope==="picks") return r.pick;
      if(scope==="weak") return g.k && !r.evidence;
      if(scope==="loss") return g.k && losses(r);
      if(scope==="solid") return r.evidence;
      if(scope==="room") return g.k && feeRoom(g.price,unit.land,s.aim)?.target>0;
      if(scope==="fit") return current.get(keyOf(g))?.eligible;
      return scope==="" || g.k;
    });
    const margin=r=>r.test?.stress.contribution??-Infinity;
    const rank=r=>r.pick?0:!r.g.k?5:margin(r)>0?r.evidence?1:2:r.evidence?3:4;
    if(sort==="evidence") out.sort((a,b)=>rank(a)-rank(b) || Number(a.fragile)-Number(b.fragile) || b.weak-a.weak);
    if(sort==="money") out.sort((a,b)=>margin(b)-margin(a));
    if(sort==="cap") out.sort((a,b)=>b.g.price-a.g.price);
    if(sort==="coverage") out.sort((a,b)=>b.g.k-a.g.k);
    if(sort==="cr") out.sort((a,b)=>(a.g.cr??101)-(b.g.cr??101));
    if(sort==="units") out.sort((a,b)=>b.weak-a.weak);
    filtered=out.map(r=>r.g);
    comparisons=out.map(r=>r.test);
    $("found").textContent=`共 ${out.length} 组`;
    $("csv").disabled=!out.length;
    $("import").disabled=false;
    picker.update(report);
    const [m,n]=months(), size=20, pages=Math.max(1,Math.ceil(out.length/size));
    listPage=Math.min(pages,Math.max(1,listPage));
    $("location").textContent=`${listPage} / ${pages}`;
    $("before").disabled=listPage===1;
    $("after").disabled=listPage===pages;
    $("nav").hidden=pages===1;
    const amount=v=>`<strong class="${v==null?"":v>0?"arr-ok":"arr-negative"}">${v>0?"+":""}${cash(v)}</strong>`;
    const sub=x=>`<small>${x}</small>`;
    const rows=out.slice((listPage-1)*size,listPage*size).map(r=>{
      const {g,test,without,pick}=r, key=keyOf(g), row=current.get(key);
      return [
        openGroup(g)+sub("R$ "+esc(bandText(report.bands,g.band))),
        fmt(g.p50,1)+`<small title="${g.k} 条月销 · ${g.sell} 家动销店">${g.k} 条月销 · ${g.sell} 店</small>`,
        g.months.map(v=>fmt(v.p50,1)).join(" / ")+sub("去首店弱月 "+fmt(without,1)),
        amount(test?.base.contribution)+sub("中位价 "+cash(g.price)),
        amount(test?.stress.contribution)+sub("贡献率 "+pct(test?.stress.percent)),
        cash(test?.stress.cap)+sub("压力价 "+cash(test?.stress.price)),
        riskSummary(r,esc),
        verifyAction(g)+(row?'<button class="text-button" data-tab="plan">看组合 ›</button>':
          `<button class="btn small ${pick?"soft":"secondary"}" data-add="${esc(key)}" ${g.k?"":"disabled"}>${g.k?icon("plus")+"加入":"参照"}</button>`)
      ];
    });
    $("options").innerHTML=rows.length ? table(["品类 / 价格带","月销中位",m+" / "+n+" · 件/日","日常贡献","压力贡献","达标成本上限","采购风险","操作"],rows) :
      '<p class="panel-note">没有匹配的同价组。<button class="text-button" data-scope="valid">清空筛选</button></p>';
    $("lib-note").textContent="金额单位 R$ / 件 · 询价参考 ≥ 10 条月销、≥ 6 家动销店、前五店占比 < 70%";
  }
  function stress() {
    const [a,b]=months();
    const cell=d=>d.count?fmt(d.low):"未开售";
    $("stress").innerHTML=table(["组合与同行水平","不同款数",a+"新品日均单",b+"新品日均单",a+"全店低谷",b+"全店低谷","上架后日缺口","全期缺单"],
      result.tests.map(([label,v])=>[label,v.links,...v.daily.map(d=>d.count?fmt(d.avg):"未开售"),...v.daily.map(cell),fmt(v.gap),fmt(v.missing)]))+
      `<div class="panel-note">低谷列只列开售后。全期缺单按每天都落在低谷估算，计入开售前的空档，旺日不抵消弱日。若要月初就能销售，最迟 ${timing.deadline} 发货。再晚 14 天则 ${timing.late} 才能开售。</div>
      <div class="panel-note">以各组单链接月销 ÷ 30 × 季节系数，取同价组中位数或上四分位。乘款数、实现率、有效率及低谷比例，除每单件数，再叠加原有有效单，合计后向下取整。同款多链接、商品互相分流和缺货可能让实际单量更低。无法用月销证明每天过线。</div>`;
  }
  // All comparisons use the report already on screen. Load the extra controls on demand.
  const insight=$("insight"), topics=["cost","peers","source"];
  let pendingTopic, insightSeq=0;
  async function explore(name,context={}){
    const id=++insightSeq, snapshot=report, from=selected;
    try{
      const {inspect}=await import("./insights.js?v=0.10.52-r5");
      if(id!==insightSeq||report!==snapshot||selected!==from||root.hidden)return;
      if(context.g&&document.getElementById("sr-group")?.value!==keyOf(context.g))return;
      inspect(insight,name,{...context,report,s,unit,save,fmt,cash,pct,esc,table,openGroup,bandText,months,toast});
    }catch(e){toast("暂时无法打开对照明细，请刷新后重试。"+e.message);}
  }
  async function openDetail(g,shop) {
    viewed=g ? {group:g.group, band:g.band} : {shop};
    $("title").textContent=g?g.group+" · R$ "+bandText(report.bands,g.band):"店铺 "+shop+" · 已采样商品";
    $("track").innerHTML=g ? `<p>${g.n} 条链接 · 每千件 ${fmt(g.density,2)} 条链接 · 前五店占 ${pct(g.cr)} · ${g.k} 条明确月销 · 正销量中位 ${fmt(g.pos50,1)} 件 · ${g.paired} 条累计采样满 24 小时，日增中位 ${fmt(g.daily,2)} 件。</p>
      <p>${g.months.map((v,i)=>`${months()[i]} 同行日均 ${fmt(v.p50,1)} 件，剔除第一店 ${fmt(v.without_top,1)} 件，历年系数情景 ${fmt(v.low,1)}–${fmt(v.high,1)} 件`).join("　/　")}</p>
      <p>同价月销中位　${g.history.map(([m,n,v])=>m+"　"+fmt(v,1)+" 件（"+n+" 条）").join("　·　")||"暂无历史读数"}</p>` :
      "店铺采样范围仅限已识别细类且有明确月销的同价商品。";
    $("word").value="";
    modal.showModal();
    await detailPage(1);
  }
  async function detailPage(p) {
    const id=++detailSeq;
    $("items").textContent="正在读取…";
    $("prev").disabled=$("next").disabled=true;
    try {
      const params=new URLSearchParams({month:report.months[0],home:true,...viewed,page:p,q:$("word").value.trim()});
      const d=await api("/api/radar/arrival?"+params,{cache:"no-store"});
      if (id!==detailSeq || !modal.open) return;
      if (d.revision!==report.revision) $("changed").hidden=false;
      items=d.items; page=d.page;
      $("pages").textContent=`${d.total} 条 · ${page} / ${d.pages} 页`;
      $("prev").disabled=page<=1;
      $("next").disabled=page>=d.pages;
      $("items").innerHTML=items.length ? table(["商品与店铺","R$","月销","采集日","累计","日增","评分","跟踪"],
        items.map((r,i)=>[`<div class="arr-item">${ui.productImage(r,"thumb")}<div><a href="${esc(r.product_url)}" target="_blank" rel="noreferrer">${esc(r.title)}</a><small>店铺 ${esc(r.shop_id)} · ${esc(r.group)} · 核价 ${r.checked}</small>${viewed.group?picker.warning(r):""}</div></div>`,
          cash(r.price),fmt(r.units),r.day,fmt(r.lifetime),fmt(r.daily,2),r.rating?fmt(r.rating,2):"—",
          `<div class="actions"><button class="btn small secondary" data-sales="${i}">逐次销量</button>
          <button class="text-button" data-price="${i}">价格</button>
          <button class="text-button" data-star="${i}" aria-pressed="${!!r.is_favorite}">${r.is_favorite?"已收藏":"收藏"}</button></div>`])) :
        '<p class="panel-note">暂无匹配的有效月销记录。</p>';
      ui.observeImages($("items"));
    } catch(e) { if(id===detailSeq) $("items").textContent=e.message; }
  }
  function download(plan) {
    const [a,b]=report.months;
    // No imported text is exported. Group labels are fixed by the classifier.
    const lines=plan ? [["发货","到港","可售","品类","区间R$","款数","售价","每件成本","成本口径","费用来源","销售费/件","模板平台费","核对状态","目标可扣费","目标成本上限","单件贡献",a+"低谷单",b+"低谷单","筛选","参考商品"],
      ...result.rows.map(r=>[state.send,timing.port,timing.sale,r.group,bandText(report.bands,r.band),r.n,r.price,r.land,r.inclusive?"综合":"裸到仓",
        s.manual?"实填":"模拟",s.manual?r.fee:r.margin==null?"":(r.price-r.margin-r.land).toFixed(2),r.benchmark?.toFixed(2),r.pendingFee?"低于模板待核":r.lowFee?"已核实实扣":"",feeRoom(r.price,r.land,s.aim)?.target,r.cap,
      r.margin?.toFixed(2),...[0,1].map(i=>r.usable && result.fit.daily[i].count?(r.n*low(r.g,i)).toFixed(2):""),r.reason||(r.salesNote?"入选 · "+r.salesNote:"入选"),r.source?`https://shopee.com.br/product/${r.source.shop_id}/${r.source.item_id}`:""]),
      [],["目标单/日","原有低谷单/日",a+"筛后全店低谷",b+"筛后全店低谷","全期需求缺口","需求测算通过","入选组中月销待复查"],
      [GOAL,s.existing,...result.fit.daily.map(d=>d.low),result.fit.missing,result.fit.passes?"是":"否",result.reviewCount],[],
      specs.map(x=>x[1]),specs.map(([k])=>s[k])] :
      [["类别","细类","区间R$","有效月销数","总链接","动销店","中位价","中位月销","千件链接","前五店占比%",a+"件/日",b+"件/日","预估综合成本","目标贡献率%","保本可扣费","目标可扣费"],
      ...filtered.map(g=>[g.kind,g.group,bandText(report.bands,g.band),g.k,g.n,g.sell,g.price,g.p50,g.density,g.cr,...g.months.map(m=>m.p50),
        unit.land,s.aim,feeRoom(g.price,unit.land,s.aim).balance,feeRoom(g.price,unit.land,s.aim).target])];
    if(plan){
      const {rows,normal,accepted,delivery:d,budget:t}=result;
      const count=rs=>rs.reduce((n,r)=>n+r.n,0);
      lines[0].push("降价 %","广告增加百分点","压力贡献 / 份","日常达标","压力风险","每份含几件");
      rows.forEach((r,i)=>lines[i+1].push(...r.rule,r.stressMargin?.toFixed(2),r.normal?"是":"否",
        r.stressMargin==null?"待核":r.stressMargin>=-1e-8?"无亏损":r.eligible?"压力亏损 · 手动纳入":"压力亏损",r.ship?.perSet??1));
      lines.push([],["日常达标款数","稳健款数","含手动入选款数","柜容 m³","补货间隔天","连续可供天数","覆盖全期",a+"可交付低谷",b+"可交付低谷","未装入箱数","无库存数据组数","供需通过"],
        [count(normal),count(accepted.filter(r=>r.stressMargin>=-1e-8)),count(accepted),state.cube??"未限制",state.interval??"无补货",d.days,
          d.days==null?"待核":d.depleted?"否":"是",...d.daily.map(v=>d.missingStock?"待核":v.low),d.overflow,d.missingStock,d.passes?"是":"否"]);
      if(t.count)lines.push([],["试单品类","价格带","路线","试单箱数","可售份数","外箱总体积 m³","毛重 kg","导入成本 / 份","原试单预算","当前预算","入选预算","首批可供份数"],
        ...rows.filter(r=>r.ship).map(r=>{
          const v=r.ship, current=r.total?(r.total*v.qty).toFixed(2):"待报价";
          return [r.group,bandText(report.bands,r.band),v.route==="air"?"空运":"海运",v.boxes,v.qty,v.volume.toFixed(4),v.weight,v.cost,
            (v.original??v.cost*v.qty).toFixed(2),current,r.eligible?current:0,r.loaded??0];
        }),[],["原试单预算","当前预算","差额","入选预算"],[t.original,t.current,t.delta,t.accepted]);
    }
    if (!plan && comparisons) {
      lines[0].push("降价幅度%","广告增加百分点","原广告%","税费%",...trialColumns);
      lines[0].push("去首店弱月件/日","采购风险与判断");
      const byGroup=new Map(scores.map(r=>[r.g,r]));
      comparisons.forEach((r,i)=>{
        const metric=byGroup.get(filtered[i]);
        lines[i+1].push($("discount").value,$("extra-ads").value,s.ads,s.tax,...trialValues(r),metric.without,metric.reason);
      });
    }
    const csv=lines.map(line=>line.map(x=>'"'+String(x??"").replaceAll('"','""')+'"').join(",")).join("\r\n");
    const link=document.createElement("a");
    link.href=URL.createObjectURL(new Blob(["\ufeff"+csv],{type:"text/csv;charset=utf-8"}));
    link.download="Leida-"+a+(plan?"-组合.csv":"-同价选品.csv");
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),1500);
  }
  let study,studyKey,studySeq=0;
  function attachTrial(g,price,box,trial=state.trial){
    if(result.rows.some(r=>r.invalid))return toast("请先修正千单组合中标红的输入。");
    if(box.cost>9999)return toast("综合成本超出千单组合的输入范围，请复核报价。");
    const prev=state.plan.find(a=>keyOf(a)===keyOf(g));
    const row=prev||pair(g);
    Object.assign(row,updatedQuote(row,price,box,trial,s));
    if(!prev)state.plan.push(row);
    draw();switchView("plan",true);
    toast(row.feeReview?"已保留旧费用，请按综合口径重填销售费。":"已带入试单报价、箱规和压力条件。");
  }
  async function showStudy(){
    const ticket=++studySeq, error=$("check-error"), area=$("verify");
    const ready=checkPressure() && groups.size>0;
    error.hidden=ready;
    area.hidden=!ready;
    if(!ready){
      error.innerHTML=groups.size?"请先修正上方压力条件。":
        '暂无可分析的家用品。<button class="text-button" data-reference="cost">单包成本试算</button>　<button class="text-button" data-reference="source">历史与季节性</button>';
      return;
    }
    try{
      if(!study){
        area.textContent="正在加载选品验证…";
        const {mountStudy}=await import("./selection.js?v=0.10.52-r5");
        if(selected!=="verify"||studySeq!==ticket)return;
        study=mountStudy(area,ui,{detail:openDetail,attach:attachTrial,explore});
      }
      study({report,groups,filtered,plan:state.plan,s,land:unit.land,trial:state.trial,send:state.send},studyKey);
      studyKey=null;
    }catch(e){
      area.hidden=true; error.hidden=false;
      error.textContent="选品验证加载失败，请重新选择本页签。"+e.message;
    }
  }
  function tab(name) {
    selected=name;
    root.querySelectorAll(".arr-tabs button").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.tab===name)));
    root.querySelectorAll("[data-part]").forEach(x=>x.hidden=x.dataset.part!==name);
    $("trial-toggle").hidden=$("conditions").hidden=name!=="library"&&name!=="verify";
    if(!result) return;
    if(name==="verify")showStudy();
    else if(name==="library") library();
    else if(name==="plan") portfolio();
  }
  function switchView(name,changed=false) {
    selected=name;
    if(changed)calculate();else tab(name);
    const url=new URL(location.href);
    url.searchParams.set("view",name);
    history.replaceState(history.state,"",url);
  }
  $("tests").ontoggle=()=>{ if(result && $("tests").open) stress(); };

  $("toggle").onclick=()=>settings($("settings").hidden);
  function showTrial(open) {
    $("trial").hidden=!open;
    $("trial-toggle").setAttribute("aria-expanded",String(open));
  }
  $("trial-toggle").onclick=()=>{
    if(!$("trial").hidden && $("trial").hasAttribute("data-invalid")) {
      return ($("trial").querySelector("input:invalid") || $("extra-ads")).focus();
    }
    showTrial($("trial").hidden);
  };
  $("focus").onclick=()=>{
    const btn=$("focus"), active=btn.getAttribute("aria-pressed")!=="true";
    btn.setAttribute("aria-pressed",String(active));
    btn.title=active?"还原布局":"展开表格";
    btn.setAttribute("aria-label",btn.title);
    btn.innerHTML=icon(active?"shrink":"expand");
  };
  $("search").onsubmit=e=>{e.preventDefault();detailPage(1);};
  root.oninput=e=>{
    const input=e.target, d=input.dataset;
    if(input.closest("#arr-trial"))return selected==="verify"?showStudy():library();
    if(input.closest("#arr-fields")) return void load();
    if (input===$("mode")) {
      s.manual=input.value==="manual";
      for(const row of state.plan)row.forceRisk=false;
      draw();
      calculate();
      return;
    }
    if(input.closest("#arr-library")) {
      clearTimeout(searchTimer);
      listPage=1;
      if(input===$("query")){ searchTimer=setTimeout(()=>library(),110); return; }
      return library();
    }
    if(d.basis!==undefined) {
      const a=state.plan[Number(d.basis)];
      state.plan[Number(d.basis)]=changeBasis(a,input.value==="total",s);
      draw();calculate();return;
    }
    if(d.row!==undefined) {
      const row=state.plan[Number(d.row)];
      row.forceRisk=false;
      if(d.key!=="n")row.feeVerified=false;
      row[d.key]=input.value==="" && ["land","fee"].includes(d.key) && !input.validity.badInput ? "" : input.validity.valid ? Number(input.value) : NaN;
      if(d.key==="fee"){
        row.feeReview=false;
        row.feeExtras=row.inclusive?0:row.land>0?Math.round((row.land*s.loss/100+s.ops)*100+1e-8)/100:null;
      }
      calculate();
    }
  };
  root.onclick=async e=>{
    const btn=e.target.closest("button");
    if (!btn) return;
    const d=btn.dataset;
    if(d.reference)return explore(d.reference);
    if (d.study){
      studyKey=d.study;
      switchView("verify");
      if(root.getBoundingClientRect().top<50)root.scrollIntoView({block:"start"});
      return;
    }
    if (d.tab) return switchView(d.tab);
    if(btn.id==="arr-try"){
      s.manual=false;$("mode").value="simulate";draw();calculate();return;
    }
    if(d.confirm!==undefined){
      const row=state.plan[Number(d.confirm)];
      row.feeVerified=!row.feeVerified;calculate();return;
    }
    if(d.force!==undefined){
      const row=state.plan[Number(d.force)];
      row.forceRisk=!row.forceRisk;calculate();return;
    }
    if (d.scope) {
      $("scope").value=d.scope;
      $("band").value=$("query").value="";
      listPage=1; library(); return;
    }
    if(btn===$("before") || btn===$("after")){
      listPage+=btn===$("after")?1:-1; library(); return;
    }
    if (d.food!==undefined) {
      listPage=1;
      insight.close();
      $("query").value="保鲜罩";
      $("band").value="";
      $("scope").value="valid";
      return switchView("library");
    }
    if (d.group) return openDetail(groups.get(d.group));
    if (d.shop) return openDetail(null,d.shop);
    if (d.sales!==undefined) return ui.showSalesHistory(items[d.sales]);
    if (d.price!==undefined) return ui.showPriceHistory(items[d.price]);
    if (d.star!==undefined) {
      const r=items[d.star];
      btn.disabled=true;
      try {
        await api("/api/products/"+r.id,jsonOptions("PATCH",{is_favorite:!r.is_favorite}));
        r.is_favorite=!r.is_favorite;
        btn.textContent=r.is_favorite?"已收藏":"收藏";
        btn.setAttribute("aria-pressed",String(r.is_favorite));
      } catch (e) { toast(e.message); }
      finally {btn.disabled=false;}
      return;
    }
    if (btn===$("close")) return modal.close();
    if (btn===$("prev")) return detailPage(page-1);
    if (btn===$("next")) return detailPage(page+1);
    if (btn===$("find")) {switchView("library"); $("query").focus(); return;}
    if (btn===$("export") || btn===$("csv")) { if(btn===$("csv")){library();if(btn.disabled)return;} return download(btn===$("export")); }
    if (d.add && !state.plan.some(a=>keyOf(a)===d.add)) {
      state.plan.push(pair(groups.get(d.add)));
      toast(groups.get(d.add).group+" 已加入候选");
    } else if (d.drop!==undefined) state.plan.splice(Number(d.drop),1);
    else if(btn===$("add-demo")) demos();
    else return;
    draw();
    calculate();
  };
  $("changed").onclick=()=>load(true);
  setInterval(async()=>{
    if (root.hidden || document.hidden || !report || loading || !$("changed").hidden) return;
    try {
      const r=await api("/api/radar/arrival/revision",{cache:"no-store"});
      if(r.revision!==report.revision) $("changed").hidden=false;
    } catch { /* Keep the current plan visible if the local service restarts. */ }
  },60000);
  return refresh=>{
    const view=new URLSearchParams(location.search).get("view");
    if(topics.includes(view)){
      // Existing bookmarks open their original full-library or manual calculation.
      if(report&&!refresh&&!loading)explore(view);
      else pendingTopic=view;
    }else if(view && view!==selected && [...root.querySelectorAll(".arr-tabs button")].some(b=>b.dataset.tab===view)) tab(view);
    if (refresh || (!report && !loading)) return load(refresh);
    if (selected==="library" && result)picker.update(report);
  };
}
