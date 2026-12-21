let sequence = 0;
const bandText = band => band.low ? `${band.low}–<${band.high}` : `<${band.high}`;
const pct = n => n == null ? "—" : `${n}%`;
const cover = s => s.count ? Math.round(100*s.known/s.count) : null;

function columns(values, unit) {
  const scale = Math.max(...values, 110);
  return `<div class="ar-months" style="--baseline:${10000/scale}%">${values.map((v, i) =>
    `<div title="${i+1} 月 ${v}${unit}"><b>${v}</b><i style="height:${100*v/scale}%" class="${v >= 100 ? "above" : ""}"></i><span>${i+1}月</span></div>`).join("")}</div>`;
}

export async function mount(root, ui, refresh) {
  const { api, jsonOptions, escapeHtml: esc, number, money, productImage, observeImages, showSalesHistory,
    showPriceHistory, toast, navigate } = ui;
  const seq = ++sequence;
  const params = new URLSearchParams(location.search);
  const group = params.get("group") || "", band = Number(params.get("band") ?? -1);
  const q = params.get("q") || "", order = params.get("order") || "units";
  const fmt = v => v == null ? "—" : number(v);
  function url(changes) {
    const p = new URLSearchParams(params);
    p.delete("pageNo");
    for (const [k,v] of Object.entries(changes)) {
      if (v == null || v === "" || (k === "band" && v < 0)) p.delete(k);
      else p.set(k, v);
    }
    return "?" + p.toString();
  }
  if (!document.getElementById("apparel-style")) {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.id = "apparel-style";
    link.href = "/static/apparel.css?v=0.10.48";
    document.head.append(link);
  }
  root.innerHTML = '<div class="panel panel-body" role="status">正在读取本机商品和逐次销量…</div>';
  let report;
  try {
    const opts = new URLSearchParams({group, band, q, order, page: params.get("pageNo") || 1, refresh});
    report = await api("/api/radar/apparel?" + opts, { cache: "no-store" });
  } catch (error) {
    if (seq === sequence) root.innerHTML = `<div class="panel panel-body">${esc(error.message)}　<a href="?page=apparel" data-route>重试</a>　<a href="?page=products" data-route>返回商品库</a></div>`;
    return;
  }
  if (seq !== sequence || root.hidden) return;
  const { summary: s, trend: t, groups, bands, shortlist, excluded, items, page, pages } = report;
  const label = i => `R$ ${esc(bandText(bands[i]))}`;
  const chip = (text, change) => `<a class="btn small soft" data-route href="${url(change)}">${text} ×</a>`;
  const head = `<section class="panel ar-head">
    <div><a class="text-link small" href="?page=products" data-route>← 选品雷达</a> <a href="?page=arrival" class="btn soft small" data-route>到货选品 · 家用</a>
    <h2>服装分析 <span>单件展示价 &lt; R$40</span></h2>
    ${group ? chip(esc(group),{group:""}) : ""}${band>=0 ? chip(label(band),{band:-1}) : ""}
    ${q ? chip(esc(q),{q:""}) : ""}</div>
    <form id="ar-search"><input id="apparel-search" placeholder="葡语标题词，如 vestido midi" aria-label="葡语标题词" type="search" maxlength="80" value="${esc(q)}"><button class="btn">筛选</button>
    <a class="btn secondary" data-route href="?page=apparel">全部服装</a></form>
    <p class="small muted">Shopee 巴西站 · 截至 ${report.as_of}，近 30 天有标价的本机样本。按标题初筛单件，全库排除疑似组合装 ${number(excluded.multi||0)} 条、明确多价 ${number(excluded.variants||0)} 条。下单前核对规格和实际单价。</p>
  </section>`;
  const metric = (label, value, note) => `<div><span>${label}</span><strong>${value}</strong><small>${note}</small></div>`;
  const stats = `<section class="panel ar-stats">
    ${metric("商品链接 / 店铺",`${number(s.count)} / ${number(s.shops)}`,`展示价中位数 ${money(s.price)}`)}
    ${metric("单链接月销中位数",fmt(s.typical),`${number(s.known)} 条有明确月销 · 覆盖 ${pct(cover(s))}`)}
    ${metric("累计销量中位数",fmt(s.lifetime),`有 ${number(s.lifetime_count)} 条有效累计读数`)}
    ${metric("每千件月销对应链接",fmt(s.density),`月销明确的店铺 ${number(s.selling_shops)} 家`)}
    ${metric("前五店月销占比",pct(s.top5),`样本月销合计 ${fmt(s.units)}`)}
  </section>`;
  const leads = shortlist.length ? `<section class="panel"><div class="panel-head"><h2>优先复查</h2>
    <span class="small muted">按月销中位数排序 · 点击下钻</span></div>
    <div class="ar-leads">${shortlist.map(a => `<a href="${url({group:a.group,band:a.band})}" data-route>
      <b>${esc(a.group)}　${label(a.band)} →</b>
      <span>月销中位 ${fmt(a.typical)} · 前五店 ${pct(a.top5)}</span>
      <small>有月销 ${a.known}/${a.count} 条 · 每千件 ${fmt(a.density)} 条链接</small></a>`).join("")}</div>
    <p class="panel-note">初筛条件为明确月销 ≥ 30 条、覆盖 ≥ 50%、有读数的店铺 ≥ 20 家、前五店占比 ≤ 35%。入选仍需复查销量变化。</p></section>` : "";
  function compare(byGroup) {
    const rows = byGroup ? [...groups].sort((a,b) => b.count-a.count) : bands;
    return `<section class="panel"><div class="panel-head"><h2>${byGroup ? "品类对比" : "价格带 · R$"}</h2>
      <span class="muted small">${byGroup ? "点击品类查看对应价格带" : "含下限，不含上限"}</span></div>
      <div class="table-scroll ar-scroll"><table><thead><tr><th>${byGroup ? "品类" : "标价"}</th><th>链接</th><th>店铺</th><th>月销覆盖</th><th>月销中位</th><th title="每千件明确月销对应的链接数">每千件链接</th><th>前五店</th></tr></thead>
      <tbody>${rows.map((a,i) => {
        const active = byGroup ? a.name === group : i === band;
        const href = url(byGroup ? {group:active ? "" : a.name} : {band: active ? -1 : i});
        return `<tr ${active ? 'class="ar-selected"' : ""}><td><a class="text-link" href="${href}" data-route>${esc(byGroup ? a.name : bandText(a))}</a></td>
          <td>${fmt(a.count)}</td><td>${fmt(a.shops)}</td><td title="${a.known} 条有明确月销">${pct(cover(a))}</td>
          <td><b>${fmt(a.typical)}</b></td><td>${fmt(a.density)}</td><td>${pct(a.top5)}</td></tr>`;
      }).join("")}</tbody></table></div></section>`;
  }
  const hist = `<section class="panel"><div class="panel-head"><h2>历史需求 · 本机</h2><span class="muted small">巴西时间</span></div>
    <div class="panel-body ar-history">
      <p>${s.first ? `有效月销采于 ${s.first} 至 ${s.last}。` : "近 30 天没有明确月销。"}累计销量有 <b>${fmt(s.paired)}</b> 条可比较，${fmt(s.declined)} 条出现回落，已排除出增量和累计统计。</p>
      <p class="ar-advice">${s.comparable ? `${fmt(s.comparable)} 条观察满 24 小时，日均新增的中位数为 ${fmt(s.daily)} 件。` : "暂无满 24 小时且累计未回落的可比链接，无法判断持续增长。"} 收藏后可用助手复查同一商品。</p>
      <div class="table-scroll ar-history-table"><table><thead><tr><th>采集月份</th><th>链接数</th><th>滚动月销中位数</th></tr></thead>
      <tbody>${[...t.months].reverse().map(m=>`<tr><td>${m.month}</td><td>${number(m.count)}</td><td>${fmt(m.typical)}</td></tr>`).join("")||'<tr><td colspan="3">没有可用的月销读数</td></tr>'}</tbody></table></div>
      <p class="small muted">每个链接每月取最后一次明确月销。样本数量会变，不能将这些数相加或直接推算环比。累计销量受上架时长影响。</p>
    </div></section>`;
  const seasonal = `<section class="panel"><div class="panel-head"><h2>季节性 · 巴西行业参考</h2>
      <a href="https://sidra.ibge.gov.br/tabela/8882" target="_blank" rel="noreferrer" class="small text-link">IBGE 8882 ↗</a></div>
    <div class="panel-body ar-history">
      <p>${t.seasonal.length ? `${t.years.join("–")} 年同一批 ${t.cohort} 条链接的月销季节指数` : `本机 ${t.years.join("–")} 年逐月齐全的链接只有 ${t.cohort} 条，未达到 10 条，暂不能判断所选服装的季节性。`}</p>
      ${t.seasonal.length ? columns(t.seasonal,"") : ""}
      <p><b>巴西纺织品、服装及鞋类零售</b> · 2023–2025 年</p>
      ${columns(t.benchmark,"")}
      <p class="small muted">每年平均为 100，取三年同月指数的中位数。全国全价位数据，包含线下渠道，无法代表所选 Shopee 商品。</p>
      <details><summary>查看行业原始指数（2022 年 = 100）</summary>
      <div class="table-scroll"><table><thead><tr><th>年份</th>${t.benchmark.map((_,i)=>`<th>${i+1}月</th>`).join("")}</tr></thead>
      <tbody>${Object.entries(t.national).map(([year, values])=>`<tr><td>${year}</td>${values.map(v=>`<td>${v.toFixed(2)}</td>`).join("")}</tr>`).join("")}</tbody></table></div></details>
    </div></section>`;
  const sortLink = (value, name) => `<a class="btn small ${order===value ? "soft" : "secondary"}" data-route href="${url({order:value})}#ar-products">${name}</a>`;
  const listings = `<section class="panel" id="ar-products"><div class="panel-head"><h2>核对商品 · ${number(s.count)} 条</h2>
    <div>${sortLink("units","月销优先")} ${sortLink("gain","累计增量优先")} ${s.comparable ? sortLink("daily","日均新增优先") : ""}</div></div>
    <div class="table-scroll"><table class="ar-products"><thead><tr><th>商品 / 店铺</th><th>展示价</th><th>月销 / 读数日期</th><th>累计</th><th>首末增量 / 间隔</th><th>复核</th></tr></thead>
    <tbody>${items.map(p=>`<tr><td><div class="ar-listing">${productImage(p,"thumb")}<div>
      <a ${p.product_url ? `href="${esc(p.product_url)}" target="_blank" rel="noreferrer"` : ""}>${esc(p.title)}</a>
      <small>${esc(p.group)} · ${esc(p.shop_name || p.shop_id)}</small></div></div></td>
      <td>${money(p.price)}<small>${p.price_date}</small></td><td>${fmt(p.units)}<small>${p.units!=null ? p.month_date : "缺明确读数"}</small></td>
      <td>${fmt(p.lifetime)}</td><td>${p.declined ? '<span class="ar-warn">累计回落</span>' : p.gain==null ? "待复查" : `+${fmt(p.gain)} / ${fmt(p.hours)} 小时`}<small>${p.daily!=null ? `日均 +${fmt(p.daily)}` : p.hours!=null ? "不足一天" : ""}</small></td>
      <td><div class="ar-actions"><button data-ar="sales" data-id="${p.id}" class="text-button">销量</button><button data-ar="price" data-id="${p.id}" class="text-button">价格</button>
      <button data-ar="star" data-id="${p.id}" class="btn secondary small" aria-pressed="${p.is_favorite}">${p.is_favorite?"已收藏":"收藏"}</button></div></td></tr>`).join("")}</tbody></table></div>
      <div class="pager">${page>1 ? `<a class="btn secondary" data-route href="${url({pageNo:page-1})}#ar-products">上一页</a>` : "<span></span>"}
        <span>${page} / ${pages}</span>${page<pages ? `<a class="btn secondary" data-route href="${url({pageNo:page+1})}#ar-products">下一页</a>` : "<span></span>"}</div></section>`;
  const note = `<p class="small muted">口径按当前展示价分组。${fmt(s.estimated)} 条仅有估算档位，${fmt(s.count-s.known-s.estimated)} 条无近期明确月销，均不计入月销统计。竞争密度 = 有明确月销的链接数 ÷ 其月销合计 × 1,000。数值越高，同等已观察销量对应的链接越多。前五店按样本月销合计排名，结果受采集范围影响。</p>`;
  root.innerHTML = head + (s.count ? stats + leads + `<div class="ar-grid">${compare(false)}${compare(true)}</div>` + note +
    `<div class="ar-grid">${hist}${seasonal}</div>` + listings :
    `<p class="panel panel-body">本机暂时没有符合条件的单件服装。可清空筛选，或重新采集 Shopee 商品列表。标题搜索支持葡语完整词。</p><div class="ar-grid">${hist}${seasonal}</div>`);
  root.querySelector("#ar-search").onsubmit = e => {
    e.preventDefault();
    navigate(url({q:root.querySelector("#apparel-search").value.trim()}));
  };
  root.onclick = async event => {
    const button = event.target.closest("[data-ar]");
    if (!button) return;
    const p = items.find(p=>p.id===Number(button.dataset.id));
    if (!p) return;
    if (button.dataset.ar==="sales") return showSalesHistory(p);
    if (button.dataset.ar==="price") return showPriceHistory(p);
    button.disabled = true;
    try {
      const selected = !p.is_favorite;
      await api(`/api/products/${p.id}`,jsonOptions("PATCH",{is_favorite:selected}));
      p.is_favorite = selected;
      button.textContent = selected ? "已收藏" : "收藏";
      button.setAttribute("aria-pressed",String(selected));
      toast(selected ? "已收藏，可用助手复查" : "已取消收藏");
    } catch (error) { toast(error.message); }
    finally { button.disabled = false; }
  };
  observeImages(root);
  if (location.hash==="#ar-products") root.querySelector("#ar-products")?.scrollIntoView();
}
