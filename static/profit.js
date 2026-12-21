export function calculate(x) {
  const {price, unit, qty, rate, length, width, height, pack, cbm, inland, warehouse, service} = x;
  const volume = length * width * height / 1e6;
  const sea = x.override === "" ? volume * rate * cbm * 1.03 / pack : Number(x.override);
  const freight = inland / rate + (x.extra ? inland : 0);
  const purchase = unit * qty * rate;
  const fixed = purchase + sea + freight + warehouse + service;
  const share = (x.platform + x.tax + x.loss + x.sfp + x.creator + x.ads) / 100;
  const cost = fixed + price * share;
  const profit = price - cost;
  const available = profit + price * x.ads / 100;
  const valid = available > 1e-9 && price > 0;
  const target = margin => share + margin >= 1 ? null : Math.ceil(fixed / (1 - share - margin) * 100 - 1e-8) / 100;
  return {purchase, sea, freight, cost, profit, margin:profit / price * 100,
    roi:valid ? price / available : null, budget:valid ? Math.max(300, Math.round(price*1000)/100) : null,
    floor:target(0), goal:target(x.target/100), available};
}

const groups = [
  ["定价与采购", {price:"售价 R$",unit:"出厂单价 ¥",qty:"每单套数",rate:"每元兑 R$",target:"目标利润率 %"}],
  ["装箱与物流", {length:"长 cm",width:"宽 cm",height:"高 cm",pack:"每箱套数",cbm:"海运 ¥/m³",inland:"内陆运费（表值）",override:"手填海运 R$/单",warehouse:"仓库操作 R$",service:"成交费 R$"}],
  ["按售价计费 · %", {platform:"平台佣金",tax:"公司税务",loss:"货损",sfp:"SFP 运费",creator:"达人佣金",ads:"广告消耗"}]
];
const defaults = kind => ({
  price:"",unit:"",qty:1,rate:0.8,target:10,length:"",width:"",height:"",pack:"",inland:0,
  override:"",warehouse:3.8,service:6,platform:10,tax:8,loss:3,sfp:6,
  ...(kind === "普货" ? {cbm:5000,creator:3,ads:15} : {cbm:5600,creator:15,ads:23})
});
const fmt = n => Number.isFinite(n) ? n.toFixed(2) : "—";
const money = n => Number.isFinite(n) ? "R$ " + fmt(n) : "—";
let setProduct;
export function mount(root, product) {
  if (setProduct) { if (product) setProduct(product); return; }
  root.innerHTML = `
    <div class="panel pf-head">
      <select aria-label="核算模板"><option>普货</option><option>纺织品</option></select>
      <button type="button" class="btn soft">导入保本.xlsx</button><input type="file" accept=".xlsx" hidden>
      <select aria-label="选择 SKU" disabled><option>导入后选择 SKU</option></select>
      <button type="button" class="btn soft">重置</button>
      <span class="muted" role="status">仅在本机解析，刷新后清空。费率按 TK 模板，可修改。</span>
    </div>
    <h3 class="pf-name"></h3>
    <div class="pf-layout"><form class="panel">
      ${groups.map(([title,fields]) => `<h3>${title}</h3><div class="pf-fields">${Object.entries(fields).map(([key,label]) =>
        `<label>${label}<input name="${key}" type="number" min="0" step="${["pack","qty"].includes(key)?1:"any"}" ${key==="override"?'placeholder="留空按箱计算"':"required"}></label>`).join("")}</div>`).join("")}
      <label><input type="checkbox" name="extra"> 普货按原表额外加一次内陆运费</label>
      <p class="muted">采购乘汇率，内陆运费除汇率。按箱海运含 3% 加成，手填海运会覆盖按箱计算。</p>
    </form><div class="panel pf-results" aria-live="polite"></div></div>`;
  const form = root.querySelector("form"), el = form.elements;
  const [kind, sku] = root.querySelectorAll("select");
  const [browse, reset] = root.querySelectorAll("button");
  const file = root.querySelector('[type=file]'), status = root.querySelector('[role=status]');
  const result = root.querySelector(".pf-results"), name = root.querySelector(".pf-name");
  let rows = [];
  function update() {
    const manual = el.override.value !== "";
    for (const k of ["pack","length","width","height","cbm"]) el.namedItem(k).disabled = manual;
    const x = Object.fromEntries(Array.from(el, input => [input.name, input.valueAsNumber]));
    x.override = el.override.value;
    x.extra = el.extra.checked;
    if (!form.checkValidity() || !x.price || !x.qty || !x.rate || (!manual && !(x.pack && x.length && x.width && x.height))) {
      result.textContent = "请填写有效售价、出厂单价、套数和汇率。海运可填箱规或直接填每单金额。";
      return;
    }
    const r = calculate(x);
    const metrics = [["单件利润",money(r.profit)],["利润率",fmt(r.margin)+"%"],["保本售价",money(r.floor)],["目标售价",money(r.goal)],["保本 ROI",fmt(r.roi)],["TK 推荐日预算",money(r.budget)]];
    const parts = [["采购",r.purchase],["海运",r.sea],["内陆运费合计",r.freight],["仓储与成交",x.warehouse+x.service],
      ...Object.entries(groups[2][1]).map(([k,label]) => [label,x.price*x[k]/100]),["总成本",r.cost]];
    result.innerHTML = `<div class="pf-metrics">${metrics.map(([k,v])=>`<div>${k}<strong>${v}</strong></div>`).join("")}</div>
      <p class="${r.profit < 0 ? "pf-bad" : ""}">${r.profit < -1e-8 ? "预计亏损" : r.margin+1e-8 >= x.target ? "已达到目标利润率" : "低于目标利润率"} · 广告前可用金额 ${money(r.available)}</p>
      ${r.goal===null?"<p>费率与目标合计达到或超过 100%，无法反推目标售价。</p>":""}
      ${r.roi===null?"<p>广告前已无利润，不建议投放。</p>":""}
      ${x.platform===0?"<p class='pf-bad'>当前未计平台佣金，请核实。</p>":""}
      <h3>单件成本明细</h3>${parts.map(([k,v])=>`<div class="pf-line">${k}<b>${money(v)}</b></div>`).join("")}
      <p class="muted">保本售价含广告费，向上取整到分。保本 ROI 按广告前可用金额计算。日预算按表取售价的 10 倍，最低 R$ 300。</p>`;
  }
  function fill(row = {}) {
    if (row.kind) kind.value = row.kind;
    const values = {...defaults(kind.value), ...row};
    for (const k of Object.keys(defaults(kind.value))) el.namedItem(k).value = values[k] ?? "";
    el.extra.checked = kind.value === "普货";
    el.extra.disabled = kind.value !== "普货";
    name.textContent = row.label || "手动核算";
    sku.value = String(rows.indexOf(row));
    update();
    if (row.expected != null && form.checkValidity()) {
      const total = result.querySelector(".pf-line:last-of-type b");
      if (total && total.textContent !== money(row.expected)) status.textContent = "与工作簿总成本不同，请核对该行公式。";
    }
  }
  setProduct = p => fill({price:p.price, label:p.title + " · 仅带入售价，请核对 TK 费率与成本"});
  form.oninput = update;
  form.onsubmit = e => e.preventDefault();
  kind.onchange = () => {
    const d = defaults(kind.value);
    for (const k of ["cbm","creator","ads","platform","service"]) el.namedItem(k).value=d[k];
    el.extra.checked = kind.value==="普货";
    el.extra.disabled = !el.extra.checked;
    sku.value="-1";
    update();
  };
  reset.onclick = () => fill();
  sku.onchange = () => fill(rows[sku.value]);
  browse.onclick = () => file.click();
  file.onchange = async () => {
    if (!file.files.length) return;
    browse.disabled = true;
    status.textContent = "正在本机读取…";
    try {
      const response = await fetch("/api/profit/preview",{method:"POST", body:file.files[0]});
      const data = await response.json();
      if (!response.ok) throw Error(data.detail);
      if (data[0]?.kind==="dual") throw Error("双平台表请在 Shopee 或 TK 栏导入。");
      rows = data;
      sku.replaceChildren(new Option("选择 SKU","-1"),...rows.map((r,i)=>new Option(r.label,i)));
      sku.disabled = false;
      status.textContent = "已读取 " + rows.length + " 行 · 仅本次页面有效";
      fill(rows[0]);
    } catch(e) { status.textContent = e.message; }
    finally { file.value=""; browse.disabled=false; }
  };
  if (product) setProduct(product); else fill();
}

