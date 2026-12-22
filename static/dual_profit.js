import {platformDefaults, logistics, costing, measure, minimumPrice, inspectRows} from "./platform_costs.js?v=0.10.49";

const names={tk:"TK",shopee:"Shopee"};
const fmt=n=>Number.isFinite(n)?n.toFixed(2):"—";
const brl=n=>Number.isFinite(n)?"R$ "+fmt(n):"—";
const asPct=n=>Number.isFinite(n)?fmt(n)+"%":"—";
const signed=n=>`<span class="${n<0?"pf-bad":""}">${fmt(n)}</span>`;
export const blank=()=>({...logistics,mode:"total",total:5,
  shopee:{...platformDefaults.shopee,price:null},tk:{...platformDefaults.tk,price:null}});
// A blank sale price is platform-specific even before the first keystroke.
export const fieldOwner=(data,kind,key)=>["price","target","ads","tax","creator"].includes(key) ? data[kind] : data;
const fields={
  price:"成交价 R$",target:"目标利润率 %",ads:"广告 %",tax:"税费 %",creator:"达人佣金 %",
  total:"预估综合成本 R$",land:"到仓成本 R$",
  unit:"采购单价 ¥",qty:"每份采购件数",rate:"每元兑 R$",length:"箱长 cm",width:"箱宽 cm",
  height:"箱高 cm",pack:"每箱销售份数",cbm:"海运 ¥/m³",inland:"内陆运费 ¥/份",
  loss:"到仓货损 %",warehouse:"仓库操作 R$/份"
};
const inputs=keys=>`<div class="pf-fields">${keys.map(key=>`<label>${fields[key]}
  <input type="number" name="${key}" required min="0" step="${key==="qty"?1:"any"}" ${["ads","tax","creator","loss","target"].includes(key)?'max="100"':""}></label>`).join("")}</div>`;
const costFields={total:["total"],land:["land","loss","warehouse"],
  carton:["unit","qty","rate","length","width","height","pack","cbm","inland","loss","warehouse"]};

export function mount(root) {
  let kind="shopee", rows=[], data=blank(), edited=false;
  root.innerHTML=`<div class="panel pf-head">
    <button class="btn soft" data-read>导入双平台核算表</button>
    <input type="file" accept=".xlsx" hidden>
    <select aria-label="核算商品" disabled><option value="-1">手动核算</option></select>
    <button class="btn secondary small" data-new>手动核算</button>
    <span role="status" class="muted">仅本机读取，刷新后清空</span></div>
    <div class="pf-layout">
      <form class="panel">
        <div class="pf-subtitle"><b data-name></b><button type="button" data-restore class="text-button" hidden>恢复原表</button></div>
        <div data-rates></div>
        <div class="pf-subtitle"><b>成本口径</b>
          <select aria-label="成本口径" name="mode">
            <option value="total">综合成本（含货损、仓操）</option>
            <option value="land">到仓成本（未含货损、仓操）</option>
            <option value="carton">按采购和箱规核算</option>
          </select>
        </div>
        <div data-basis></div><p class="muted" data-help></p><p class="pf-bad" data-issues></p>
      </form>
      <div class="panel" data-result aria-live="polite"></div>
    </div>
    <details class="panel" data-audit hidden><summary>全部导入行的利润与压力测试</summary>
      <p class="muted">原表输入按一份销售规格测算，单位 R$。压力情景降价 10%，广告增加 5 个百分点。点击行号查看。</p>
      <div class="table-scroll" style="max-height:52vh"><table><thead><tr><th>行号及商品</th><th>综合成本</th><th>Shopee</th><th>压力后</th><th>TK</th><th>压力后</th></tr></thead><tbody></tbody></table></div>
    </details>`;
  const $=sel=>root.querySelector(sel), form=$("form"), result=$("[data-result]"), sku=$("select");
  const status=$("[role=status]"), file=$("[type=file]"), browse=$("[data-read]");
  function update() {
    const c=costing(data), r=data[kind], p=r.price;
    const priceValid=Number.isFinite(p) && p>0 && Math.abs(p*100-Math.round(p*100))<1e-6;
    const m=measure(kind,p,c?.total,r);
    if(!form.checkValidity() || !priceValid || !c || !m || !Number.isFinite(r.target)) {
      result.textContent=!priceValid ? "请填写该平台的成交价，最多两位小数。" : "请核对成本、费率与箱规，缺失值不会按零计。";
      return;
    }
    const floor=minimumPrice(kind,c.total,r);
    const goal=minimumPrice(kind,c.total,r,r.target,true);
    const stress=measure(kind,p,c.total,r,10,5);
    const natural=measure(kind,p,c.total,{...r,ads:0});
    const metrics=[["每份利润",brl(m.profit)],["利润率",asPct(m.margin)],["保本售价",brl(floor)],
      ["目标售价",brl(goal)],["保本 "+(kind==="tk"?"ROI":"ROAS"),fmt(m.roi)],["综合成本",brl(c.total)]];
    const parts=[
      ["采购",c.purchase],["海运及入仓",c.sea],["内陆运费",c.inland],
      ["到仓成本",c.land],["货损",c.damage],["仓库操作",c.warehouse],
      ["平台费（"+m.percent+"%"+(m.fixed?" + "+brl(m.fixed):"")+"）",m.platform],
      ["税费",m.tax],["广告",m.ads],["达人佣金",kind==="tk"?m.commission:null],["总成本",p-m.profit]];
    const message=m.profit< -1e-8?"预计亏损":Math.abs(m.profit)<1e-8?"刚好保本":
      m.margin>r.target+1e-8?"超过目标利润率":"未超过目标利润率";
    const ref=r.expected;
    const check=Number.isFinite(ref)?(edited?"原表利润 "+brl(ref)+"，当前为试算":
      Math.abs(m.profit-ref)<.00001?"已核对原表利润":"与原表缓存不符，请核对公式和费率"):"";
    result.innerHTML=`<div class="pf-metrics">${metrics.map(([name,value],i)=>`<div class="${i<2&&m.profit<0?"pf-neg":""}">${name}<strong>${value}</strong></div>`).join("")}</div>
      <b class="${m.profit<0?"pf-bad":""}">${message}</b>　${check}
      <p class="muted">目标利润率 &gt; ${r.target}%。${m.roi===null?"广告前已无正利润。":`保本广告占比约 ${asPct(m.adLimit)}。`}</p>
      <div class="table-scroll pf-compare"><table><thead><tr><th>情景</th><th>售价 R$</th><th>广告</th><th>利润 R$</th><th>利润率</th></tr></thead>
      <tbody>${[["原价",m],["无广告",natural],["压力",stress]].filter(([,v])=>v).map(([k,v])=>
        `<tr><td>${k}</td><td>${fmt(v.price)}</td><td>${asPct(v.ads/v.price*100)}</td><td>${signed(v.profit)}</td><td>${asPct(v.margin)}</td></tr>`).join("")}</tbody></table></div>
      <p class="muted">压力按降价 10%、广告增加 5 个百分点计算。保本和目标价取满足条件的最低售价，精确到分。跨档需重新核算。</p>
      <details class="pf-compare"><summary>逐项成本与平台费</summary>
      ${parts.filter(([,n])=>Number.isFinite(n)).map(([label,n])=>`<div class="pf-line">${label}<b>${brl(n)}</b></div>`).join("")}</details>`;
  }
  function render() {
    $("[data-name]").textContent=names[kind]+" · "+(data.label||"手动核算");
    $("[data-rates]").innerHTML=inputs(["price","target","ads","tax",...(kind==="tk"?["creator"]:[])]);
    $("[data-basis]").innerHTML=inputs(costFields[data.mode]);
    form.elements.mode.value=data.mode;
    for(const input of form.querySelectorAll("input")) {
      const k=input.name;
      input.value=fieldOwner(data,kind,k)[k]??"";
    }
    $("[data-help]").textContent=({total:"金额已含采购、物流、货损和仓库操作，不再另扣。请用报价替换预估值。",
      land:"在到仓成本上加一次货损和仓库操作费。",carton:"海运按箱体积加 3% 后除以每箱销售份数，采购与内陆运费均乘汇率。"}[data.mode])+
      " 平台扣费按导入模板分档，实际以结算为准。";
    $("[data-issues]").textContent=(data.warnings||[]).join("。");
    $("[data-restore]").hidden=!data.row;
    update();
  }
  function choose(index,product) {
    const row=rows[index];
    data=blank();
    if(row) {
      data={...data,...row,total:null,mode:"carton"};
      for(const k of ["shopee","tk"]) data[k]={...platformDefaults[k],...row[k]};
    } else if(product) {
      data.shopee.price=product.price;
      data.label=product.title;
    }
    sku.value=String(index);
    edited=false;
    render();
  }
  form.onsubmit=e=>e.preventDefault();
  form.oninput=({target:input})=>{
    const k=input.name;
    edited=true;
    if(k==="mode") {
      const c=costing(data);
      if(input.value==="total") data.total=c ? Number(c.total.toFixed(8)) : null;
      if(c?.land!=null && input.value==="land") data.land=Number(c.land.toFixed(8));
      data.mode=input.value;
      render();
      return;
    }
    fieldOwner(data,kind,k)[k]=input.valueAsNumber;
    update();
  };
  $("[data-new]").onclick=()=>choose(-1);
  $("[data-restore]").onclick=()=>choose(+sku.value);
  sku.onchange=()=>choose(+sku.value);
  browse.onclick=()=>file.click();
  file.onchange=async()=>{
    if(!file.files.length) return;
    browse.disabled=true;
    status.textContent="正在本机比对…";
    try {
      const res=await fetch("/api/profit/preview",{method:"POST",body:file.files[0]});
      const imported=await res.json();
      if(!res.ok) throw Error(imported.detail);
      if(imported[0]?.kind!=="dual") throw Error("保本模板请从「旧版 TK」导入。");
      const stats=inspectRows(imported);
      rows=imported;
      sku.replaceChildren(new Option("手动核算","-1"),...rows.map((r,i)=>new Option(r.label,i)));
      sku.disabled=false;
      status.textContent=`${rows.length} 行 · 一致项数　到仓 ${stats.land}　Shopee ${stats.shopee}　TK ${stats.tk}${stats.missing?"　缺值 "+stats.missing+" 项":""}${stats.diffs.length?"　差异 "+stats.diffs.join("、"):""}`;
      choose(0);
      const audit=$("[data-audit]");
      const dest=audit.querySelector("tbody");
      dest.replaceChildren();
      audit.hidden=false;
      for (const [i,x] of rows.entries()) {
        const tr=dest.insertRow(), link=document.createElement("button");
        link.className="text-button";
        link.textContent=x.label;
        link.onclick=()=>{choose(i); root.scrollIntoView({block:"start"});};
        tr.insertCell().append(link);
        const c=costing({...x,loss:logistics.loss});
        tr.insertCell().textContent=fmt(c?.total);
        for(const k of ["shopee","tk"]) for(const stress of [false,true]) {
          const v=measure(k,x[k].price,c?.total,x[k],stress?10:0,stress?5:0);
          tr.insertCell().innerHTML=signed(v?.profit);
        }
      }
    } catch(e) {status.textContent=e.message;}
    finally {browse.disabled=false; file.value="";}
  };
  return {select(k){kind=k;render();},product(p){choose(-1,p);}};
}
