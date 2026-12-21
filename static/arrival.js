import {GOAL, specs, defaults, examples, keyOf, schedule, rate, risk, screen, priceStress,
  feeRoom, bundle, reallocate} from "./arrival_model.js?v=0.10.48";

import {measure, minimumPrice} from "./platform_costs.js?v=0.10.48";

const FOOD = "食品保鲜罩 · 100只";
const newUnit = () => ({land:5,price:12,fixed:"",extra:0,bill:"",before:"",after:""});
const PVC = "洗衣机罩 · 100% PVC上开门";
const fmt = (x,d=0) => x==null || !Number.isFinite(x) ? "—" :
  x.toLocaleString("zh-CN",{minimumFractionDigits:d,maximumFractionDigits:d});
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
const pair = (g,n=1) => ({group:g.group,band:g.band,n,price:g.price,land:"",fee:""});
const ymd = d => d.toISOString().slice(0,10);
let stopPrevious;

function readState(storage) {
  const today = new Date();
  const send = ymd(new Date(Date.UTC(today.getFullYear(),today.getMonth()+1,0)));
  const result = {send, params:{...defaults, manual:true}, plan:null, pvcCost:"", unit:newUnit()};
  try {
    const data = JSON.parse(localStorage.getItem(storage) || localStorage.getItem(storage.replace("-v2-home","-v1")));
    if (!data) return result;
    result.legacy=!localStorage.getItem(storage);
    if (typeof data.params?.manual==="boolean") result.params.manual=data.params.manual;
    for (const k of Object.keys(result.unit)) {
      const x=data.unit?.[k];
      if (Number.isFinite(x) && x>=0 && x<=1e9 && (!["price","land"].includes(k) ||
          x>0 && x<=(k==="price"?39.99:9999))) result.unit[k]=x;
    }
    if (Number.isFinite(data.pvcCost) && data.pvcCost>0) result.pvcCost=data.pvcCost;
    for (const [k,,v,min,max,step] of specs) {
      // Migrate the plan and quotes. Old percentages were based on gross sales.
      if (data.params?.platform!=null && ["ads","tax","ops","loss"].includes(k)) continue;
      const x = data.params?.[k];
      result.params[k] = Number.isFinite(x) && x>=min && x<=max && (!step || Number.isInteger(x)) ? x : v;
    }
    if (schedule(data.send,result.params.days,result.params.buffer) && data.send >= "2000-01-01" && data.send <= "2098-12-31") result.send=data.send;
    if (Array.isArray(data.plan)) {
      const keys = new Set();
      result.plan = data.plan.filter(a=>{
        if (!a || typeof a.group!=="string" || !Number.isInteger(a.band) || a.band<0 || a.band>5 ||
          !Number.isFinite(a.n) || !Number.isFinite(a.price) || !(a.land==="" || Number.isFinite(a.land)) ||
          keys.has(keyOf(a))) return false;
        if (!Number.isFinite(a.fee)) a.fee="";
        keys.add(keyOf(a));
        return true;
      });
    }
  } catch { /* The analysis is still available without persistent storage. */ }
  return result;
}

export async function mount(root, ui, refresh) {
  stopPrevious?.();
  let active=true, request=0, detailSeq=0, timer, loading=false;
  const {api, jsonOptions, escapeHtml:esc, toast} = ui;
  const $ = id => root.querySelector("#arr-"+id);
  const washer = new URLSearchParams(location.search).get("focus")==="washer";
  const params = new URLSearchParams(location.search);
  const refShop = params.get("shop"), refItem = params.get("item");
  const hasRef = washer && [refShop,refItem].every(v=>/^\d{1,30}$/.test(v));
  let benchmark, refError;
  const storage = "leida-arrival-v2-home"+(washer?"-washer":"");
  const state = readState(storage), s = state.params, unit=state.unit;
  let selected=washer?"washer":"library";
  let report, groups, timing, result, filtered=[], viewed, items=[], page=1;
  if (!document.getElementById("arrival-style")) {
    const style = document.createElement("link");
    style.rel="stylesheet";
    style.href="/static/arrival.css?v=0.10.48";
    style.id="arrival-style";
    document.head.append(style);
  }
  const controls = list => list.map(([k,title,,min,max,step])=>field(k,s[k],title,min,max,step || ".01")).join("");
  const unitInput=(k,label,attrs,placeholder="")=>`<label>${label}<input type="number" id="arr-unit-${k}" data-unit="${k}" value="${unit[k]}" placeholder="${placeholder}" ${attrs}></label>`;
  const optionalMoney='min="0" max="9999999" step="0.01"';
  const quantity='min="1" max="100000000" step="1"';
  root.innerHTML=`
    <section class="panel">
      <header class="panel-head">
        <div class="actions"><a href="?page=products" data-route class="text-link">← 选品雷达</a>
        <h2>到货选品</h2><span class="arr-tag">家用 · 单件低于 R$40</span></div>
        <div class="actions"><span id="arr-store" class="small muted">仅保存在此浏览器</span>
        <button id="arr-changed" class="btn soft small" hidden>有新采集，更新分析</button>
        <a class="btn small secondary" data-route href="${washer?'?page=arrival':'?page=arrival&amp;focus=washer'}">${washer?"返回家用选品":"洗衣机罩 · 材质对比"}</a></div>
      </header>
      <div id="arr-fields" class="panel-body">
        <div class="arr-schedule">
          <label>发货日期<input type="date" id="arr-send" required min="2000-01-01" max="2098-12-31" value="${state.send}"></label>
          <div id="arr-dates"></div>
          ${unitInput("land","预估综合成本 R$ / 件",'required min=".01" max="9999" step=".01"')}
          ${controls(specs.slice(3,4))}
          <button class="btn small secondary" id="arr-toggle" aria-expanded="false" aria-controls="arr-settings">调整参数</button>
        </div>
        <div id="arr-settings" hidden>
          <h3>物流与全店目标</h3>
          <div class="arr-settings">${controls([...specs.slice(0,3),...specs.slice(4,8),...specs.slice(-1)])}</div>
          <details><summary>模拟费率 <span id="arr-rates"></span></summary>
            <div class="arr-settings">${controls(specs.slice(8,-1))}</div>
            <p>Shopee 模板按成交价分档。单包综合成本已含货损和仓操。洗衣机罩与组合模拟使用未含这两项的到仓报价。</p>
          </details>
        </div>
      </div>
    </section>
    <div id="arr-message" role="status" class="panel panel-body">正在读取本机家用品…</div>
    <div id="arr-content" class="panel" hidden>
      <nav class="arr-tabs" aria-label="选品分析">
        ${washer?'<button data-tab="washer">洗衣机罩</button>':""}
        <button data-tab="library">同价选品</button>
        <button data-tab="cost">单包成本</button>
        <button data-tab="plan">千单组合 <span id="arr-badge"></span></button>
        <button data-tab="peers">同行店铺</button>
        <button data-tab="source">历史与季节性</button>
      </nav>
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
      <section data-part="washer" id="arr-washer" hidden>
        <header class="panel-head"><h2>上开门洗衣机罩 · 材质核验</h2><span id="arr-proof" class="arr-warn"></span></header>
        <form class="actions arr-tools" id="arr-ref-form">
          <input type="search" id="arr-ref-url" placeholder="粘贴已采集的 Shopee 洗衣机罩链接" maxlength="2048" aria-label="洗衣机罩对标链接">
          <button class="btn secondary small">核对单品</button>
          <span class="muted small">对标商品独立测算，不计入低价组合</span>
        </form>
        <div id="arr-ref" hidden></div>
        <div id="arr-fabrics"></div>
        <p class="panel-note">只按标题明示材质分组，最终看规格表与实样。Vinil 仅为卖家用词，防水、加绒、拉链均不能确定成分。点细类看商品与逐次记录。小数表示模拟日均水平，不能保证每日出单。</p>
        <header class="panel-head">
          <h2>透明 PVC 罩 · 单件成本压力测试</h2>
          <label class="arr-quote">到仓价（未含货损和仓操）R$ <input id="arr-pvc" type="number" step=".01" min=".01" max="9999" value="${state.pvcCost}" placeholder="待报价"></label>
        </header>
        <div id="arr-matrix"></div>
        <p class="panel-note">各价位只测利润。压力情景按降价 10%、广告多 5 个百分点。到仓上限包含采购、头程、关税及入仓，另计货损和仓操。上限向下取整到分。报价不改变销量证据。询价时分开写面层成分、厚度、背衬材质、尺寸、拉链、包装毛重和箱规。</p>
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
        <div id="arr-plan"></div>
        <div class="panel-note" id="arr-summary"></div>
        <details class="arr-fold" id="arr-tests"><summary>千单压力测试与迟到风险</summary><div id="arr-stress"></div></details>
      </section>
      <div data-part="library" id="arr-library" hidden>
          <div class="arr-tools actions">
            <input id="arr-query" type="search" placeholder="搜家用品，如保鲜罩" aria-label="搜细类">
            <select id="arr-band" aria-label="价格带"></select>
            <select id="arr-scope" aria-label="样本范围"><option value="valid">有明确月销</option><option value="solid">样本充足且分散</option><option value="room">有销售费用空间</option><option value="fit">已报价且入选</option><option value="">含缺失读数</option></select>
            <select id="arr-order" aria-label="排序"><option value="evidence">样本可靠优先</option><option value="units">较弱月销量优先</option><option value="cap">费用空间优先</option><option value="coverage">样本多优先</option><option value="cr">竞争分散优先</option></select>
            <span class="small muted" id="arr-found"></span>
            <button class="text-button" id="arr-csv">导出筛选结果</button>
          </div>
          <div id="arr-options"></div>
          <p class="panel-note" id="arr-lib-note"></p>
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
  $("mode").value=s.manual?"manual":"simulate";
  const initial=params.get("view");
  if ([...root.querySelectorAll(".arr-tabs button")].some(b=>b.dataset.tab===initial)) selected=initial;
  function settings(open) {
    $("settings").hidden=!open;
    $("toggle").setAttribute("aria-expanded",String(open));
    $("toggle").textContent=open?"收起参数":"调整参数";
  }
  if (washer) {
    $("query").value="洗衣机";
    $("add-demo").textContent="补入纯 PVC 样本";
    if(hasRef) $("ref-url").value=`https://shopee.com.br/product/${refShop}/${refItem}`;
    $("ref-form").onsubmit=e=>{
      e.preventDefault();
      try {
        const link=new URL($("ref-url").value.trim());
        const ids=link.pathname.match(/(?:\/product\/(\d+)\/(\d+)|-i\.(\d+)\.(\d+))\/?$/);
        if(!ids || !/^(www\.)?shopee\.com\.br$/.test(link.hostname)) throw Error();
        location.search=new URLSearchParams({page:"arrival",focus:"washer",shop:ids[1]||ids[3],item:ids[2]||ids[4]});
      } catch {toast("请粘贴 Shopee 巴西站完整商品链接");}
    };
  }
  const observer = new MutationObserver(()=>{ if(root.hidden) stop(); });
  observer.observe(root,{attributes:true,attributeFilter:["hidden"]});
  function stop() {
    active=false;
    clearInterval(timer);
    observer.disconnect();
    modal.close();
    root.oninput=root.onclick=root.onchange=null;
  }
  stopPrevious=stop;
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
  const openGroup = a => `<button class="text-button" data-group="${esc(keyOf(a))}">${esc(a.group)}</button>`;
  const months = () => report.months.map(monthly);
  const low = (g,i) => g?.months[i].p50*s.real*s.valid*s.weak/1000000/s.ticket;
  function dates() {
    const windows=timing.windows;
    $("dates").innerHTML=`<span>到港 <b>${timing.port}</b></span><span>可售 <b>${timing.sale}</b></span>
      <small>${windows.map(w=>monthly(w.month)+"可售 "+(w.span-w.lost)+" 天").join("　")}</small>`;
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
    if (washer) {
      const rows=report.groups.filter(g=>g.group===PVC && g.k).sort((a,b)=>b.k-a.k);
      const exact=rows[0];
      if (exact && !present.has(keyOf(exact))) state.plan.push(pair(exact));
      return;
    }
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
      if(!active || id!==request) return;
      if (hasRef) {
        let row, error;
        try {
          row=await api("/api/radar/arrival?"+new URLSearchParams({month,shop:refShop,item:refItem}),{cache:"no-store"});
        } catch(e) { error=e.message; }
        if(!active || id!==request) return;
        benchmark=row;
        refError=error;
      }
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
      if(active && id===request) alertText(e.message+"　请点击顶部刷新重试。");
    } finally { if(id===request) loading=false; }
  }
  function draw() {
    const cell=(i,k,v,min,max,step,desc)=>`<input aria-label="${title(state.plan[i])} ${desc}" type="number"
      data-row="${i}" data-key="${k}" min="${min}" max="${max}" step="${step}" value="${esc(v)}" ${["land","fee"].includes(k)?'placeholder="待填"':"required"}>`;
    const [m,n]=months();
    $("plan").innerHTML=state.plan.length ? table(["细类 · R$","款数","售价","到仓（不含货损和仓操）",...(s.manual?["销售费 / 件"]:[]),s.manual?"目标可扣费":"目标到仓上限","单件贡献",m+"低谷单",n+"低谷单","结果",""],
      state.plan.map((a,i)=>[
        (groups.has(keyOf(a))?openGroup(a):esc(a.group))+`<small>${esc(bandText(report.bands,a.band))}</small>`,
        cell(i,"n",a.n,1,500,1,"款数"),cell(i,"price",a.price,report.bands[a.band]||.01,report.bands[a.band+1]-.01,.01,"售价"),
        cell(i,"land",a.land,.01,9999,.01,"到仓成本"),
        ...(s.manual?[cell(i,"fee",a.fee??"",0,9999,.01,"销售费")]:[]),
        ...["cap","margin","first","second","status"].map(k=>`<span id="arr-${k}${i}"></span>`),
        `<button class="text-button" data-drop="${i}">移除</button>`
      ])) : '<p class="panel-note">从同价选品加入家用品，按实填入到仓成本和销售费用。</p>';
  }
  function calculate() {
    if(!report) return;
    result=screen(state.plan,groups,s,timing,report.bands);
    const {rows}=result;
    $("badge").textContent=rows.length?"("+rows.length+")":"";
    tab(selected);
    if(!rows.some(r=>r.invalid)) save();
  }
  function portfolio() {
    const {rows,fit,accepted,target}=result, [m,n]=months();
    $("count").textContent=` · ${accepted.length} / ${rows.length} 组入选`;
    rows.forEach((r,i)=>{
      const put=(k,v,warn=false)=>{
        const el=$(k+i);
        el.textContent=v;
        el.className=warn?"arr-warn":k==="status"?"arr-ok":"";
      };
      const head=s.manual ? feeRoom(r.price,r.land,s.aim) : null;
      const cap=s.manual?head?.target:r.cap;
      put("cap",r.invalid?"—":cash(cap),cap<0);
      put("margin",cash(r.margin),r.margin!=null && r.margin<=0);
      put("first",r.usable && fit.daily[0].count?fmt(r.n*low(r.g,0),2):"—");
      put("second",r.usable && fit.daily[1].count?fmt(r.n*low(r.g,1),2):"—");
      put("status",r.reason || (s.manual?"入选":"模拟入选"),!!r.reason);
      $(`cap${i}`).title=s.manual?"保本可扣 R$"+cash(head?.balance):"保本到仓成本上限 R$"+cash(r.balance);
    });
    const lost=fit.daily.reduce((n,w)=>n+w.lost,0);
    const short=lost*Math.max(0,GOAL-s.existing);
    const outcome=!report.info.ready ? "缺少近期同价月销" : !accepted.length ? "暂无入选组合" :
      fit.passes ? "测算通过，需实单验证" : fit.gap ? "上架后单量不足" : short ? "上架前有缺口" : "贡献未覆盖固定费";
    const box=(name,value,hint)=>`<div><span>${name}</span><strong>${value}</strong><small>${hint}</small></div>`;
    $("verdict").innerHTML=`<div class="arr-banner ${fit.passes?"pass":""}"><b>${s.manual?"":"模拟 · "}${outcome}</b>
      <span>入选 ${fit.links} 款 · 开售后每天还差 ${fmt(fit.gap)} 单${short?` · 开售前 ${lost} 天共缺 ${fmt(short)} 单`:""}</span></div>
      <div class="arr-metrics">${box("全店目标 / 日","1,001 单","原有低谷 "+fmt(s.existing)+" 单")}
      ${fit.daily.map((d,i)=>box([m,n][i]+"上架后低谷 / 日",fmt(d.low),
        !d.count?"当月未开售":d.profit==null?"新品贡献待核":"新品贡献 R$"+cash(d.profit)+" / 日")).join("")}
      ${box("新品日均需卖出",fmt(target)+" 件","按有效率与低谷比例折算")}</div>`;
    $("summary").innerHTML=`${s.manual?"销售费包含平台、履约、广告、税费和损耗。缺费用或报价的组只参与压力测试。":
      `Shopee 模板按售价分档，广告 ${s.ads}%、税 ${s.tax}%，另计到仓货损 ${s.loss}% 和仓操 R$${cash(s.ops)} / 件。`}
      ${accepted.length?"筛后新品预计贡献 "+fit.daily.map((d,i)=>months()[i]+" R$"+cash(d.full)).join("，")+"。":""}
      ${rows.some(r=>r.invalid)?'<b class="arr-warn">请核对标红输入，售价须在本行区间内。</b>':""}`;
    $("export").disabled=rows.some(r=>r.invalid)||!rows.length;
    if($("tests").open) stress();
  }
  function washerTest() {
    const fabrics=report.groups.filter(g=>g.group.startsWith("洗衣机罩 · ") && g.k);
    const pure=fabrics.filter(g=>g.group===PVC);
    const n=pure.reduce((v,g)=>v+g.k,0);
    const reference=groups.get("洗衣机防护罩/3");
    const [a,b]=months();
    $("proof").textContent=n ? "低于 R$40 · 标题明示 100% PVC 且上开门 · 有月销 "+n+" 条" :
      "R$40 以下样本中，暂无标题明示 100% PVC 上开门的有效月销";
    if(hasRef) {
      const box=$("ref"), r=benchmark;
      box.hidden=false;
      if (!r) box.textContent=refError;
      else {
        const units = r.rates.map(k=>r.units*k/30);
        const projections = [...new Set([30,50,s.real,100])].sort((x,y)=>x-y).map(reach=>{
          const avg=units.map(n=>n*reach*s.valid/10000/s.ticket);
          const low=avg.map(n=>Math.floor(n*s.weak/100+1e-8));
          const show=(v,i)=>result.fit.daily[i].count?v:"未开售";
          return [reach+"%"+(reach===s.real?" · 当前":""),...avg.map((x,i)=>show(fmt(x,1),i)),...low.map(show),
            ...low.map((v,i)=>show(fmt(Math.max(0,GOAL-s.existing-v)),i))];
        });
        box.innerHTML=`<div class="arr-item">${ui.productImage(r,"thumb")}<div>
          <a href="${esc(r.product_url)}" target="_blank" rel="noreferrer">${esc(r.title)} ↗</a>
          <small>${esc(r.shop_name)} · 核价 ${r.checked||"—"} · R$${cash(r.price)} ${r.price>=40?"（超限）":""}
          ${r.previous?` · ${r.changed} 从 R$${cash(r.previous)} 调价`:""} · 本机评论 ${r.reviews} 条</small></div></div>
          <div class="actions">明确月销 ${fmt(r.units)}（${r.day||"—"}） · 累计 ${fmt(r.lifetime)}（${r.lifetime_day||"—"}）
          <button class="text-button" data-ref="sales">逐次销量</button><button class="text-button" data-ref="price">价格记录</button></div>
          ${units.length?table(["达到对标水平",a+"日均单",b+"日均单",a+"低谷单",b+"低谷单",a+"还差 / 日",b+"还差 / 日"],projections):"没有近 30 天一致的明确月销，暂不外推。"}
          <small>${r.changed_after?"月销早于调价，不能当作现价销量。":""}用行业季节性做压力测试，不推定降价会带来同等销量。缺口按开售后全店每天 1,001 单扣除原有低谷单和本款估算单量计算。</small>`;
        ui.observeImages(box);
      }
    }
    const detail=g=>[openGroup(g),g.k,cash(g.price),fmt(g.p50,1),
      ...[0,1].map(i=>result.fit.daily[i].count?fmt(low(g,i),2):"未开售"),
      g.group===PVC ? (risk(g)||"同材质") : "分开参照"];
    const lines=[...pure.map(detail),...fabrics.filter(g=>g.group!==PVC).map(detail)];
    if (!n) lines.unshift(["100% PVC 上开门",0,"—","—","—","—","待采集"]);
    if (reference?.k) lines.push([openGroup(reference)+"（材质未明）",reference.k,cash(reference.price),
      fmt(reference.p50),"—","—","只看 R$25–<30 大类"]);
    $("fabrics").innerHTML=table(["材质与开口","有效月销数","中位价","月销中位",a+"低谷单 / 款",b+"低谷单 / 款","用途"],lines);
    const rows=[27.49,28.90,29.99,30.90,34.90,37.90,39.90].map(p=>{
      const base=priceStress(s,p,state.pvcCost), bad=priceStress(s,p,state.pvcCost,10,5);
      const verdict=!state.pvcCost ? "待报价" : state.pvcCost>base.cap || base.contribution<=0 ? "未达目标" :
        state.pvcCost>bad.cap || bad.contribution<=0 ? "承压不足" : "成本过线";
      return [cash(p),cash(base.balance),cash(base.cap),cash(bad.cap),cash(base.contribution),cash(bad.contribution),verdict];
    });
    $("matrix").innerHTML=table(["假设售价 R$","保本上限","目标成本上限","压力下目标上限","单件贡献","压力下单件贡献","成本判断"],rows);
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
  function library() {
    const band=$("band").value, scope=$("scope").value;
    const term=$("query").value.trim().toLowerCase();
    const current=new Map(result.rows.map(r=>[keyOf(r),r]));
    const ceiling=g=>feeRoom(g.price,unit.land,s.aim).target;
    filtered=report.groups.filter(g=>{
      if(band!=="" && +band!==g.band || !g.group.toLowerCase().includes(term)) return false;
      if(scope==="solid") return !risk(g);
      if(scope==="room") return g.k && ceiling(g)>0;
      if(scope==="fit") return current.get(keyOf(g))?.eligible;
      return scope==="" || g.k;
    });
    const sort=$("order").value;
    if(sort==="evidence") filtered.sort((a,b)=>Number(!!risk(a))-Number(!!risk(b)));
    if(sort==="cap") filtered.sort((a,b)=>ceiling(b)-ceiling(a));
    if(sort==="coverage") filtered.sort((a,b)=>b.k-a.k);
    if(sort==="cr") filtered.sort((a,b)=>(a.cr??101)-(b.cr??101));
    $("found").textContent=`${filtered.length} 组`;
    $("csv").disabled=!filtered.length;
    const [m,n]=months();
    $("lib-note").textContent=`按预估综合成本 R$${cash(unit.land)}、目标贡献率 ${s.aim}% 反推每件可扣的销售费。点细类看商品、历史和竞争密度。`;
    $("options").innerHTML=filtered.length ? table(["细类 · 价格带 R$","中位价","月销样本","月销中位","动销店","前五占比",m+"件/日",n+"件/日","目标可扣费","判断",""],
      filtered.map(g=>{
        const key=keyOf(g), row=current.get(key), head=ceiling(g);
        return [openGroup(g)+`<small>${esc(bandText(report.bands,g.band))}</small>`,cash(g.price),g.k,
          fmt(g.p50,1),g.sell,pct(g.cr),...g.months.map(v=>fmt(v.p50,1)),head<0?"不足 "+cash(-head):cash(head),
          `<span class="${risk(g)||head<=0?"arr-warn":"arr-ok"}">${head<=0?"空间不足":risk(g)||"可询价"}</span>`,
          `<button class="btn small secondary" data-add="${esc(key)}" ${row||!g.k?"disabled":""}>${row?"已加入":g.k?"加入":"仅参照"}</button>`];
      })) : '<p class="panel-note">没有符合条件的同价组。可放宽筛选，或复采新数据。</p>';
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
      if (!active || id!==detailSeq || !modal.open) return;
      if (d.revision!==report.revision) $("changed").hidden=false;
      items=d.items; page=d.page;
      $("pages").textContent=`${d.total} 条 · ${page} / ${d.pages} 页`;
      $("prev").disabled=page<=1;
      $("next").disabled=page>=d.pages;
      $("items").innerHTML=items.length ? table(["商品与店铺","R$","月销","采集日","累计","日增","评分","跟踪"],
        items.map((r,i)=>[`<div class="arr-item">${ui.productImage(r,"thumb")}<div><a href="${esc(r.product_url)}" target="_blank" rel="noreferrer">${esc(r.title)}</a><small>店铺 ${esc(r.shop_id)} · ${esc(r.group)} · 核价 ${r.checked}</small></div></div>`,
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
    const lines=plan ? [["发货","到港","可售","品类","区间R$","款数","售价","到仓成本","费用来源","销售费/件","目标可扣费","目标到仓上限","单件贡献",a+"低谷单",b+"低谷单","筛选"],
      ...result.rows.map(r=>[state.send,timing.port,timing.sale,r.group,bandText(report.bands,r.band),r.n,r.price,r.land,
        s.manual?"实填":"模拟",s.manual?r.fee:r.margin==null?"":(r.price-r.margin-r.land).toFixed(2),feeRoom(r.price,r.land,s.aim)?.target,r.cap,
      r.margin?.toFixed(2),...[0,1].map(i=>r.usable && result.fit.daily[i].count?(r.n*low(r.g,i)).toFixed(2):""),r.reason||"入选"]),
      [],["目标单/日","原有低谷单/日",a+"筛后全店低谷",b+"筛后全店低谷","全期压力缺口","测算通过"],
      [GOAL,s.existing,...result.fit.daily.map(d=>d.low),result.fit.missing,result.fit.passes?"是":"否"],[],
      specs.map(x=>x[1]),specs.map(([k])=>s[k])] :
      [["类别","细类","区间R$","有效月销数","总链接","动销店","中位价","中位月销","千件链接","前五店占比%",a+"件/日",b+"件/日","预估综合成本","目标贡献率%","保本可扣费","目标可扣费"],
      ...filtered.map(g=>[g.kind,g.group,bandText(report.bands,g.band),g.k,g.n,g.sell,g.price,g.p50,g.density,g.cr,...g.months.map(m=>m.p50),
        unit.land,s.aim,feeRoom(g.price,unit.land,s.aim).balance,feeRoom(g.price,unit.land,s.aim).target])];
    const csv=lines.map(line=>line.map(x=>'"'+String(x??"").replaceAll('"','""')+'"').join(",")).join("\r\n");
    const link=document.createElement("a");
    link.href=URL.createObjectURL(new Blob(["\ufeff"+csv],{type:"text/csv;charset=utf-8"}));
    link.download="Leida-"+a+(plan?"-组合.csv":"-同价选品.csv");
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),1500);
  }
  function tab(name) {
    selected=name;
    root.querySelectorAll(".arr-tabs button").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.tab===name)));
    root.querySelectorAll("[data-part]").forEach(x=>x.hidden=x.dataset.part!==name);
    if(!result) return;
    if(name==="source" && !$("source").firstElementChild) source();
    else if(name==="cost") packageTest();
    else if(name==="library") library();
    else if(name==="plan") portfolio();
    else if(name==="peers") peers();
    else if(name==="washer" && washer) washerTest();
  }
  function switchView(name) {
    tab(name);
    const url=new URL(location.href);
    url.searchParams.set("view",name);
    history.replaceState(history.state,"",url);
  }
  $("tests").ontoggle=()=>{ if(result && $("tests").open) stress(); };
  $("toggle").onclick=()=>settings($("settings").hidden);
  $("search").onsubmit=e=>{e.preventDefault();detailPage(1);};
  root.oninput=e=>{
    const input=e.target, d=input.dataset;
    if (input===$("pvc")) {
      state.pvcCost=input.value && input.validity.valid ? Number(input.value) : "";
      washerTest();
      if (input.validity.valid && !result.rows.some(r=>r.invalid)) save();
      return;
    }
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
    if(input.closest("#arr-library .arr-tools")) return library();
    if(d.row!==undefined) {
      const row=state.plan[Number(d.row)];
      row[d.key]=input.value==="" && ["land","fee"].includes(d.key) && !input.validity.badInput ? "" : input.validity.valid ? Number(input.value) : NaN;
      calculate();
    }
  };
  root.onclick=async e=>{
    const btn=e.target.closest("button");
    if (!btn) return;
    const d=btn.dataset;
    if (d.tab) return switchView(d.tab);
    if (d.food!==undefined) {
      $("query").value="保鲜罩";
      $("band").value="";
      $("scope").value="valid";
      return switchView("library");
    }
    if (d.group) return openDetail(groups.get(d.group));
    if (d.ref) return d.ref==="sales"?ui.showSalesHistory(benchmark):ui.showPriceHistory(benchmark);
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
    if (btn===$("changed")) return load(true);
    if (btn===$("close")) return modal.close();
    if (btn===$("prev")) return detailPage(page-1);
    if (btn===$("next")) return detailPage(page+1);
    if (btn===$("find")) {switchView("library"); $("query").focus(); return;}
    if (btn===$("export") || btn===$("csv")) return download(btn===$("export"));
    if (d.add && !state.plan.some(a=>keyOf(a)===d.add)) {
      state.plan.push(pair(groups.get(d.add)));
      toast(groups.get(d.add).group+" 已加入候选");
    } else if (d.drop!==undefined) state.plan.splice(Number(d.drop),1);
    else if(btn===$("add-demo")) demos();
    else return;
    draw();
    calculate();
  };
  timer=setInterval(async()=>{
    if (document.hidden || !report || loading || !$("changed").hidden) return;
    try {
      const r=await api("/api/radar/arrival/revision",{cache:"no-store"});
      if(active && r.revision!==report.revision) $("changed").hidden=false;
    } catch { /* Keep the current plan visible if the local service restarts. */ }
  },60000);
  await load(refresh);
}
