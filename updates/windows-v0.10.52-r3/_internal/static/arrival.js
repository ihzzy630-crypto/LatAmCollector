import {GOAL, specs, defaults, examples, keyOf, schedule, rate, risk, screen, shortlist,
  feeRoom, bundle, reallocate} from "./arrival_model.js?v=0.10.52-r3";

import {mountPicker,addCandidate,refLink,reference} from "./pick_catalog.js?v=0.10.52";
import {measure, minimumPrice} from "./platform_costs.js?v=0.10.51";

const FOOD = "食品保鲜罩 · 100只";
const newUnit = () => ({land:5,price:12,fixed:"",extra:0,bill:"",before:"",after:""});
const formats = [0,1,2].map(d=>new Intl.NumberFormat("zh-CN",{minimumFractionDigits:d,maximumFractionDigits:d}));
const fmt = (x,d=0) => Number.isFinite(x) ? formats[d].format(x) : "—";
const cash = x => fmt(x,2);
const pct = x => x==null ? "—" : fmt(x,1)+"%";
const table = (titles,rows) => `<div class="table-scroll"><table><thead><tr>${titles.map(t=>`<th>${t}</th>`).join("")}</tr></thead>
  <tbody>${rows.map(row=>`<tr>${row.map(t=>`<td>${t}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
const median = values => {
  const a = [...values].sort((x,y)=>x-y);
  return (a[Math.floor(a.length/2)]+a[Math.ceil(a.length/2)-1])/2;
};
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
  style.href="/static/arrival.css?v=0.10.52-r3";
  document.head.append(style);
  const controls = list => list.map(([k,title,,min,max,step])=>field(k,s[k],title,min,max,step || ".01")).join("");
  const unitInput=(k,label,attrs,placeholder="")=>`<label>${label}<input type="number" id="arr-unit-${k}" data-unit="${k}" value="${unit[k]}" placeholder="${placeholder}" ${attrs}></label>`;
  const optionalMoney='min="0" max="9999999" step="0.01"';
  const quantity='min="1" max="100000000" step="1"';
  root.innerHTML=`
    <section id="arr-fields" class="panel panel-body">
        <div class="arr-schedule">
          <label>发货日期<input type="date" id="arr-send" required min="2000-01-01" max="2098-12-31" value="${state.send}"></label>
          <div id="arr-dates"></div>
          ${unitInput("land","预估综合成本 R$ / 件",'required min=".01" max="9999" step=".01"')}
          ${controls(specs.slice(3,4))}
          <button class="btn small secondary" id="arr-toggle" aria-expanded="false" aria-controls="arr-settings">${icon("settings")}<span>调整参数</span></button>
        </div>
        <div id="arr-settings" hidden>
          <h3>物流与全店目标</h3><small id="arr-aim-note"></small>
          <div class="arr-settings">${controls([...specs.slice(0,3),...specs.slice(4,8),...specs.slice(-1)])}</div>
          <details><summary>模拟费率 <span id="arr-rates"></span></summary>
            <div class="arr-settings">${controls(specs.slice(8,-1))}</div>
            <p>Shopee 模板按成交价分档。同价选品和单包成本使用已含货损、仓操的综合成本。千单组合按行选择成本口径，综合成本不再加计货损和仓操。</p>
          </details>
        </div>
    </section>
    <div id="arr-message" role="status" class="panel panel-body">正在读取本机家用品…</div>
    <div id="arr-content" class="panel" hidden>
      <div class="arr-head">
      <nav class="arr-tabs" aria-label="选品分析">
        <button data-tab="library">同价选品</button>
        <button data-tab="verify">选品验证</button>
        <button data-tab="cost">单包成本</button>
        <button data-tab="plan">千单组合 <span id="arr-badge"></span></button>
        <button data-tab="peers">同行店铺</button>
        <button data-tab="source">历史与季节性</button>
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
      <section data-part="cost" hidden>
        <header class="panel-head">
          <div><h2>100 只装食品保鲜罩</h2><small id="arr-unit-caption"></small></div>
          ${unitInput("price","单包售价 R$",'required min=".01" max="39.99" step=".01"')}
        </header>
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
      </section>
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
            <small>每组按导入时的一份试单汇总，不乘款数。柜容只计海运外箱体积，不含空运和堆叠空隙。</small></div>
          <label>可用柜容 m³<input type="number" id="arr-cube" min=".01" max="10000" step=".01" placeholder="选填" value="${state.cube??""}"></label>
          <strong id="arr-room-left"></strong>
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
      <div data-part="peers" id="arr-peers" hidden></div>
      <div data-part="source" id="arr-source" hidden></div>
    </div>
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
      $("source").replaceChildren();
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
    $("plan").innerHTML=state.plan.length ? table(["细类 · R$","款数","售价","成本 R$ / 件",...(s.manual?["销售费 / 件"]:[]),s.manual?"目标可扣费":"目标成本上限","单件贡献",m+"低谷单",n+"低谷单","结果",""],
      state.plan.map((a,i)=>[
        (groups.has(keyOf(a))?openGroup(a):esc(a.group))+`<small>${esc(bandText(report.bands,a.band))}</small>`+refLink(a.source,esc)+(a.ship?`<small>${a.ship.route==="sea"?"海运":"空运"} · ${a.ship.boxes} 箱 · ${a.ship.qty} 件</small>`:""),
        cell(i,"n",a.n,1,500,1,"款数"),cell(i,"price",a.price,report.bands[a.band]||.01,report.bands[a.band+1]-.01,.01,"售价"),
        `<select data-basis="${i}" aria-label="成本口径"><option value="total" ${a.inclusive?"selected":""}>综合</option><option value="land" ${!a.inclusive?"selected":""}>裸到仓</option></select> `+
          cell(i,"land",a.land,.01,9999,.01,"每件成本"),
        ...(s.manual?[cell(i,"fee",a.fee??"",0,9999,.01,"销售费")+`<div id="arr-confirm${i}" class="arr-confirm"></div>`]:[]),
        ...["cap","margin","first","second","status"].map(k=>`<span id="arr-${k}${i}"></span>`),
        (groups.has(keyOf(a))?verifyAction(a):"")+`<button class="text-button" data-drop="${i}">移除</button>`
      ])) : '<p class="panel-note">从同价选品加入家用品，再填写实际成本。综合成本已含货损和仓操。</p>';
  }
  function calculate() {
    if(!report) return;
    result=screen(state.plan,groups,s,timing,report.bands,report.info.as_of);
    const {rows}=result;
    $("badge").textContent=rows.length?String(rows.length):"";
    tab(selected);
    if(!rows.some(r=>r.invalid)) save();
  }
  function cargo(){
    const items=state.plan.map(a=>a.ship).filter(Boolean);
    $("cargo").hidden=!items.length;
    if(!items.length)return;
    const sum=k=>items.reduce((v,a)=>v+a[k],0), cube=state.cube;
    const volume=items.reduce((v,a)=>v+(a.route==="sea"?a.volume:0),0);
    const weight=items.every(v=>Number.isFinite(v.weight)&&v.weight>0)?fmt(sum("weight"),2)+" kg":"毛重未齐";
    const budget=items.reduce((v,a)=>v+a.cost*a.qty,0);
    $("cargo-sum").textContent=`${items.length} / ${state.plan.length} 组 · ${fmt(sum("boxes"))} 箱 · ${fmt(sum("qty"))} 件 · 海运 ${volume.toFixed(3)} m³ · 总重 ${weight} · 预算 R$ ${cash(budget)}`;
    const space=$("room-left"), diff=cube-volume;
    space.className=diff< -1e-8?"arr-negative":"arr-ok";
    space.textContent=!cube?"":`${diff< -1e-8?"超出":"剩余"} ${Math.abs(diff).toFixed(3)} m³ · 已用 ${pct(volume/cube*100)}`;
  }
  $("cube").oninput=()=>{
    state.cube=$("cube").validity.valid?$("cube").valueAsNumber:null;
    cargo(); if(!result.rows.some(r=>r.invalid))save();
  };
  function portfolio() {
    cargo();
    const {rows,fit,accepted,target,reviewCount}=result, [m,n]=months();
    $("count").textContent=` · ${accepted.length} / ${rows.length} 组入选`;
    const due=rows.filter(r=>r.pendingFee).length;
    $("audit").hidden=!due;
    $("audit").innerHTML=due ? `<b>${due} 组手填费用低于模板平台费</b>　先不计入组合。请核对结算单，或 <button class="text-button" id="arr-try">按模板重算</button>。原报价会保留。` : "";
    rows.forEach((r,i)=>{
      if(s.manual){
        const box=$("confirm"+i);
        box.innerHTML=r.lowFee ? `模板平台费 ${cash(r.benchmark)} <button class="text-button" data-confirm="${i}" aria-pressed="${!r.pendingFee}">${r.pendingFee?"已核实实扣":"撤销核实"}</button>` : "";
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
      put("first",r.usable && fit.daily[0].count?fmt(r.n*low(r.g,0),2):"—");
      put("second",r.usable && fit.daily[1].count?fmt(r.n*low(r.g,1),2):"—");
      put("status",r.pendingFee && risk(r.g) ? risk(r.g) : r.reason || (s.manual?"入选":"模拟入选"),!!r.reason);
      if(r.salesNote){
        const status=$("status"+i);
        status.className="arr-negative";
        status.append(document.createElement("br"),r.salesNote);
      }
      $(`cap${i}`).title=s.manual?"保本可扣 R$"+cash(head?.balance):"保本成本上限 R$"+cash(r.balance);
    });
    const lost=fit.daily.reduce((n,w)=>n+w.lost,0);
    const short=lost*Math.max(0,GOAL-s.existing);
    const outcome=!report.info.ready ? "缺少近期同价月销" : !accepted.length ? "暂无入选组合" :
      fit.passes ? (reviewCount?"按历史月销测算达标":"测算通过，需实单验证") : fit.gap ? "上架后单量不足" : short ? "上架前有缺口" : "贡献未覆盖固定费";
    const box=(name,value,hint)=>`<div><span>${name}</span><strong>${value}</strong><small>${hint}</small></div>`;
    $("verdict").innerHTML=`<div class="arr-banner ${fit.passes&&!reviewCount?"pass":""}"><b>${s.manual?"":"模拟 · "}${outcome}</b>
      ${reviewCount?`<b class="arr-negative">${reviewCount} 组入选商品需复查月销</b>`:""}
      <span>入选 ${fit.links} 款 · 开售后每天还差 ${fmt(fit.gap)} 单${short?` · 开售前 ${lost} 天共缺 ${fmt(short)} 单`:""}</span></div>
      <div class="arr-metrics">${box("全店目标 / 日","1,001 单","原有低谷 "+fmt(s.existing)+" 单")}
      ${fit.daily.map((d,i)=>box([m,n][i]+"上架后低谷 / 日",fmt(d.low),
        !d.count?"当月未开售":d.profit==null?"新品贡献待核":"新品贡献 R$"+cash(d.profit)+" / 日")).join("")}
      ${box("新品日均需卖出",fmt(target)+" 件","按有效率与低谷比例折算")}</div>`;
    $("summary").innerHTML=`${s.manual?"销售费请填每件实际支出，已计入综合成本的费用不再填写。裸到仓的货损和仓操请合入销售费。":
      `Shopee 模板按售价分档，广告 ${s.ads}%、税 ${s.tax}%，仅裸到仓价加计货损 ${s.loss}% 和仓操 R$${cash(s.ops)} / 件。`}
      ${accepted.length?"筛后新品预计贡献 "+fit.daily.map((d,i)=>months()[i]+" R$"+cash(d.full)).join("，")+"。":""}
      ${rows.some(r=>r.invalid)?'<b class="arr-warn">请核对标红输入，售价须在本行区间内。</b>':""}`;
    $("export").disabled=rows.some(r=>r.invalid)||!rows.length;
    if($("tests").open) stress();
  }
  function packageTest() {
    const {land,price,fixed,extra,bill,before,after}=unit;
    const valid=k=>$("unit-"+k).validity.valid;
    const error=message=>`<p class="panel-note arr-warn">${message}</p>`;
    const budget=value=>value<0?`<span class="arr-warn">还差 ${cash(-value)}</span>`:cash(value);
    $("unit-caption").textContent=`每包预估 R$${cash(land)}，已含采购、物流、货损及仓库操作。以下为 Shopee 试算，单位 R$。`;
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
      <small>保本售价 · 广告 ${s.ads}% 时 R$${cash(minimumPrice("shopee",land,s))}，零广告时 R$${cash(minimumPrice("shopee",land,natural))}。未计表外开支。</small></div>`+
      table(["每包售价","保本最多可扣","保留 "+s.aim+"% 最多可扣","利润 · 广告 "+s.ads+"%","利润 · 零广告"],prices.map(p=>{
        const r=feeRoom(p,land,s.aim);
        return [p===price?`<b class="arr-ok">${cash(p)} · 当前</b>`:cash(p),budget(r.balance),budget(r.target),profit(p,s),profit(p,natural)];
      }));
    const matched=report.cover.filter(([p])=>p>=prices[0] && p<=prices.at(-1));
    const same=report.groups.filter(g=>g.group===FOOD && g.k);
    const samplePrice=matched.length?Math.round(median(matched.map(r=>r[0]))*100+1e-8)/100:null;
    const range=`R$${cash(prices[0])}–${cash(prices.at(-1))}`;
    const sameDay=matched.every(r=>r[3]===matched[0][3]);
    const identical=matched.every(r=>r[0]===samplePrice);
    $("near").innerHTML=`<div class="arr-sample">
      <div><b>${range} 同规格 · ${matched.length} 条</b>
      ${matched.length?`<span>${identical?"标价":"标价中位"} R$${cash(samplePrice)} · 保本可扣 R$${cash(feeRoom(samplePrice,land,0).balance)}</span>`:""}
      ${matched.length && matched.length<=3 && identical?`<span>${sameDay?matched[0][3]+" ":""}月销 ${matched.map(r=>fmt(r[1])).join(" / ")} 包</span>`:""}
      ${matched.length>=10?"":'<span class="arr-warn">样本偏少，仅供比价</span>'}</div>
      <button class="text-button" data-food>查看同规格商品 →</button>
    </div>`;
    if (!same.length) $("near").querySelector("button").disabled=true;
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
      tile("plan","开售后日缺口",fit.gap,`${fit.links} 款入选 · ${result.reviewCount?`<span class="arr-negative">${result.reviewCount} 组月销待复查</span>`:`目标 ${fmt(GOAL)} 单`}`);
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
  function peers() {
    const [a,b]=months(), info=report.info;
    const unitRate=s.weak*s.valid/10000/s.ticket;
    $("peers").innerHTML=`<p class="panel-note">${fmt(info.shops)} 家有月销，其中 ${fmt(info.multi)} 家有多个家用链接。仅为已采集样本。</p>`+
      table(["店铺编号","链接数","月销件数","首款占比","加权标价","保本可扣 / 件",a+"低谷单",b+"低谷单"],
      report.peers.map(r=>[`<button class="text-button" data-shop="${esc(r.shop)}">${esc(r.shop)} ↗</button>`,
        r.n,fmt(r.units),pct(r.share),cash(r.price),cash(feeRoom(r.price,unit.land,s.aim).balance),...r.daily.map(d=>fmt(Math.floor(d*unitRate)))]))+
      `<p class="panel-note">按预估综合成本 R$${cash(unit.land)} 反推。订单按同行水平换算，实际费用和利润未知。</p>`;
  }
  function source() {
    const t=report.info, years=report.benchmark.家用, mid=years.map(v=>median(v.map(x=>x[1])));
    const scale=Math.max(100,...mid);
    $("source").innerHTML=`<div class="arr-explain">
      <div class="arr-season">
        <div>
          <h2>到货后，家用品的需求怎么变？</h2>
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
      [],["目标单/日","原有低谷单/日",a+"筛后全店低谷",b+"筛后全店低谷","全期压力缺口","测算通过","入选组中月销待复查"],
      [GOAL,s.existing,...result.fit.daily.map(d=>d.low),result.fit.missing,result.fit.passes?"是":"否",result.reviewCount],[],
      specs.map(x=>x[1]),specs.map(([k])=>s[k])] :
      [["类别","细类","区间R$","有效月销数","总链接","动销店","中位价","中位月销","千件链接","前五店占比%",a+"件/日",b+"件/日","预估综合成本","目标贡献率%","保本可扣费","目标可扣费"],
      ...filtered.map(g=>[g.kind,g.group,bandText(report.bands,g.band),g.k,g.n,g.sell,g.price,g.p50,g.density,g.cr,...g.months.map(m=>m.p50),
        unit.land,s.aim,feeRoom(g.price,unit.land,s.aim).balance,feeRoom(g.price,unit.land,s.aim).target])];
    if(plan && result.rows.some(r=>r.ship)){
      lines.push([],["试单品类","价格带","路线","试单箱数","件数","外箱总体积 m³","毛重 kg","试单综合成本 R$","预算 R$","可用柜容 m³"],
        ...result.rows.filter(r=>r.ship).map(({group,band,ship:v})=>[group,bandText(report.bands,band),v.route==="air"?"空运":"海运",v.boxes,v.qty,v.volume.toFixed(4),Number.isFinite(v.weight)?v.weight:"",v.cost,cash(v.cost*v.qty),state.cube]));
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
  function attachTrial(g,price,box){
    if(result.rows.some(r=>r.invalid))return toast("请先修正千单组合中标红的输入。");
    if(box.cost>9999)return toast("综合成本超出千单组合的输入范围，请复核报价。");
    const {boxes,qty,weight,volume,cost,route}=box;
    const prev=state.plan.find(a=>keyOf(a)===keyOf(g));
    const row=prev||pair(g);
    Object.assign(row,{price,land:cost,inclusive:true,feeVerified:false,ship:{boxes,qty,weight,volume,cost,route}});
    if(!prev)state.plan.push(row);
    draw();calculate();switchView("plan");
    toast("已带入试单报价和箱规，组合款数按独立款式计算。");
  }
  async function showStudy(){
    const ticket=++studySeq, error=$("check-error"), area=$("verify");
    const ready=checkPressure() && groups.size>0;
    error.hidden=ready;
    area.hidden=!ready;
    if(!ready){error.textContent=groups.size?"请先修正上方压力条件。":"暂无可分析的家用品。";return;}
    try{
      if(!study){
        area.textContent="正在加载选品验证…";
        const {mountStudy}=await import("./selection.js?v=0.10.52-r3");
        if(selected!=="verify"||studySeq!==ticket)return;
        study=mountStudy(area,ui,{detail:openDetail,attach:attachTrial});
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
    else if(name==="source" && !$("source").firstElementChild) source();
    else if(name==="cost") packageTest();
    else if(name==="library") library();
    else if(name==="plan") portfolio();
    else if(name==="peers") peers();
  }
  function switchView(name) {
    tab(name);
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
    if (d.unit) {
      if (input.validity.valid) {
        unit[d.unit]=input.value===""?"":Number(input.value);
        if(!result.rows.some(r=>r.invalid)) save();
      }
      return packageTest();
    }
    if (input===$("mode")) {
      s.manual=input.value==="manual";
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
      a.inclusive=input.value==="total";a.feeVerified=false;
      draw();calculate();return;
    }
    if(d.row!==undefined) {
      const row=state.plan[Number(d.row)];
      if(d.key!=="n")row.feeVerified=false;
      row[d.key]=input.value==="" && ["land","fee"].includes(d.key) && !input.validity.badInput ? "" : input.validity.valid ? Number(input.value) : NaN;
      calculate();
    }
  };
  root.onclick=async e=>{
    const btn=e.target.closest("button");
    if (!btn) return;
    const d=btn.dataset;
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
    if (view && view!==selected && [...root.querySelectorAll("[data-tab]")].some(b=>b.dataset.tab===view)) tab(view);
    if (refresh || (!report && !loading)) return load(refresh);
    if (selected==="library" && result)picker.update(report);
  };
}
