"use strict";

const byId = id => document.getElementById(id);
const number = value => Number(value || 0).toLocaleString("zh-CN");
const platformName = value => ({ shopee: "Shopee", shein: "SHEIN", mercadolivre: "Mercado Livre" })[value] || value;
const money = value => Number(value) > 0 ? "R$ " + Number(value).toFixed(2) : "—";
const shortDate = value => value ? String(value).slice(0, 10) : "—";
const dateTime = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short", hourCycle: "h23" });
const priceDateTime = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "short", timeStyle: "medium", hourCycle: "h23", timeZone: "Etc/GMT+3"
});
const escapeCharacters = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, char => escapeCharacters[char]);
const titles = {
  dashboard: "经营仪表盘", products: "选品雷达", reviews: "评论洞察", tasks: "任务中心",
  sources: "采集助手", import: "数据导入", exports: "导出中心", logs: "运行日志"
};
const subtitles = {
  products: "Shopee 与 SHEIN 商品库",
  reviews: "本地已入库评论",
  sources: "巴西站采集助手"
};
const categorySource = { platform: "平台品类", title: "按商品标题分类", legacy: "历史品类", manual: "手动分类", unknown: "待整理" };
const listingSources = { category: "分类采集", search: "关键词搜索", newest: "最新上架排序", browse: "浏览识别" };
const collectionLabels = { new: "全新采集", existing: "已采集过" };
const discoveryViews = {
  all: "显示整个本地商品库。可继续按价格、销量和品类筛选。",
  recent: "过去 7 天首次入库的商品。上架日期仍以平台提供的时间为准。",
  growth: "比较近 7 天已采到的累计销量。精确增长优先，档位变化单独标记。",
  price: "按最近调价排序。商品再次采集到公开售价时会同步价格。"
};
const priceSources = { card: "网页标价", detail: "商品详情", list: "商品列表", import: "数据导入" };

const products = {
  page: 1, pages: 1, items: [], request: 0, categoryGroups: [], entry: "", discovery: "",
  pageSize: 50, facetKey: "", controller: null,
  listingGroups: [], listingPeriods: new Set(), pendingPeriods: new Set(),
  collectionPaths: [], collectionPathIndex: new Map(),
  view: "cards"
};
const reviews = { page: 1, pages: 1, scope: "", request: 0, keyword: null };
let currentPage = "dashboard";
let lastCapture = null;
let editingProduct = null;
let priceHistoryRequest = 0;
let productDetailsRequest = 0;
let activeProductDetails = null;
let monthlyPrices = new Map();
let toastTimer;

try {
  const view = localStorage.getItem("latam-product-view");
  if (view === "table" || view === "cards") products.view = view;
  if (localStorage.getItem("latam-product-page-size") === "100") products.pageSize = 100;
} catch {
  // The view still works when the browser disallows local storage.
}
byId("product-page-size").value = String(products.pageSize);

function webUrl(value) {
  try {
    const url = new URL(String(value || ""));
    if (url.protocol === "http:" || url.protocol === "https:") return url.href;
  } catch {
    // Imported data can contain invalid or relative URLs.
  }
  return "";
}

function localTimestamp(value, formatter = dateTime) {
  if (!value) return "—";
  const sqliteTimestamp = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value);
  const date = new Date(sqliteTimestamp ? value.replace(" ", "T") + "Z" : value);
  return Number.isNaN(date.getTime()) ? String(value) : formatter.format(date);
}

async function api(url, options) {
  const response = await fetch(url, options).catch(() => { throw new Error("无法连接本地服务"); });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof data.detail === "string" ? data.detail : `请求失败（${response.status}）`);
  return data;
}

function jsonOptions(method, body) {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

function toast(message) {
  const element = byId("toast");
  element.textContent = message;
  element.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { element.hidden = true; }, 3700);
}

function emptyState(message, details = "", action = "") {
  return `<div class="empty"><strong>${escapeHtml(message)}</strong>${details ? `<p>${escapeHtml(details)}</p>` : ""}${action}</div>`;
}

function productImage(product, classes = "", target = webUrl(product.product_url)) {
  const src = webUrl(product.image_url);
  const image = src ? `<img src="${escapeHtml(src)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">` : "";
  const fallback = `<span class="image-fallback"${src ? " hidden" : ""}>${src ? "图片不可用" : "暂无图片"}</span>`;
  return target
    ? `<a class="product-image ${classes}" href="${escapeHtml(target)}" target="_blank" rel="noreferrer" aria-label="打开原商品 ${escapeHtml(product.title)}">${image}${fallback}</a>`
    : `<span class="product-image ${classes}">${image}${fallback}</span>`;
}

document.addEventListener("error", event => {
  const image = event.target;
  if (!image.matches?.(".product-image img")) return;
  image.hidden = true;
  image.nextElementSibling.hidden = false;
}, true);

function platformTag(platform) {
  const modifier = platform === "shopee" || platform === "shein" ? platform : "";
  return `<span class="platform-tag ${modifier}">${escapeHtml(platformName(platform) || "未知平台")}</span>`;
}

function barRow(label, value, maximum, href = "") {
  const width = maximum > 0 ? Math.min(100, value * 100 / maximum) : 0;
  const tag = href ? "a" : "div";
  const link = href ? ` href="${escapeHtml(href)}" data-route` : "";
  return `<${tag} class="bar-row"${link}>
    <span>${escapeHtml(label)}</span>
    <span class="bar" aria-hidden="true"><span class="bar-fill" style="width:${width}%"></span></span>
    <strong>${number(value)}</strong>
  </${tag}>`;
}

function delta(value) {
  const amount = Number(value || 0);
  if (!amount) return '<span class="muted">—</span>';
  return `<span class="delta ${amount > 0 ? "up" : "down"}">${amount > 0 ? "+" : "−"}${number(Math.abs(amount))}</span>`;
}

function priceChange(value) {
  const amount = Number(value || 0);
  if (!amount) return '<span class="muted">—</span>';
  return `<span class="price-movement ${amount > 0 ? "price-up" : "price-down"}">${amount > 0 ? "涨" : "降"} ${money(Math.abs(amount))}</span>`;
}

function updateSubtitle() {
  const element = byId("page-subtitle");
  const subtitle = currentPage === "dashboard"
    ? (lastCapture ? `最近采集 · ${localTimestamp(lastCapture)}` : "等待首次采集")
    : subtitles[currentPage];
  element.textContent = subtitle || "";
  element.hidden = !subtitle;
}

async function loadService() {
  const status = byId("service-status");
  try {
    const system = await api("/api/system");
    status.textContent = "本地服务运行中";
    status.dataset.state = "ready";
    byId("app-version").textContent = `v${system.version}`;
  } catch {
    status.textContent = "本地服务未连接";
    status.dataset.state = "offline";
  }
}

async function loadStats() {
  try {
    const stats = await api("/api/stats");
    for (const key of ["products", "qualified", "reviews", "favorites", "captures", "tasks"]) {
      byId("stat-" + key).textContent = number(stats[key]);
    }
    lastCapture = stats.last_capture;
    updateSubtitle();
  } catch (error) { toast(error.message); }
}

async function loadAnalytics() {
  try {
    const data = await api("/api/analytics");
    const categories = data.categories.filter(category => category.monthly_sales > 0);
    const maxSales = Math.max(0, ...categories.map(category => category.monthly_sales));
    byId("category-bars").innerHTML = categories.length
      ? categories.map(category => barRow(category.category, category.monthly_sales, maxSales,
        "?page=products&category=" + encodeURIComponent(category.category))).join("")
      : emptyState("暂无月销量", "入库商品有月销量后，这里会显示按品类汇总的数据。");
    const quality = [
      ["exact", "精确月销量", data.sales_quality.exact_count],
      ["estimated", "估算档位", data.sales_quality.estimated_count],
      ["missing", "暂缺月销量", data.sales_quality.missing_count]
    ];
    const segments = quality.filter(([, , value]) => value > 0).map(([kind, , value]) =>
      `<span class="part quality-${kind}" style="flex-grow:${Number(value)}"></span>`).join("");
    const available = Number(data.sales_quality.exact_count || 0) + Number(data.sales_quality.estimated_count || 0);
    const total = available + Number(data.sales_quality.missing_count || 0);
    const coverage = total ? Math.round(available / total * 100) + "%" : "—";
    byId("quality-box").innerHTML = `<div class="quality-summary"><strong>${coverage}</strong><span>商品有月销量记录</span></div>
      <div class="quality-strip" aria-hidden="true">${segments}</div>
      <div class="quality-rows">${quality.map(([kind, label, value]) => `<div class="quality-row"><span class="quality-dot quality-${kind}" aria-hidden="true"></span><span>${label}</span><strong>${number(value)}</strong></div>`).join("")}</div>
      <p class="muted small">估算值取「1千+」等公开档位的下限。</p>`;
    byId("mover-rows").innerHTML = data.movers.map(product => `<tr>
      <td><div class="table-product">${productImage(product, "thumb")}<b class="product-title" title="${escapeHtml(product.title)}">${escapeHtml(product.title)}</b></div></td>
      <td class="tabular">${product.monthly_sold > 0 ? number(product.monthly_sold) : "—"}</td>
      <td>${delta(product.monthly_sold_delta)}</td><td>${delta(product.historical_sold_delta)}</td>
      <td>${priceChange(product.price_delta)}</td><td class="muted small">${escapeHtml(localTimestamp(product.last_changed_at || product.imported_at))}</td>
    </tr>`).join("") || '<tr><td class="empty" colspan="6">重复采集后，这里会显示销量或价格有变化的商品。</td></tr>';
  } catch (error) { toast(error.message); }
}

async function loadOptions() {
  try {
    const data = await api("/api/product-options");
    const region = byId("location");
    const selected = region.value;
    region.replaceChildren(new Option("全部地区", ""), ...data.locations.map(name => new Option(name, name)));
    region.value = data.locations.includes(selected) ? selected : "";
  } catch (error) { toast(error.message); }
}

function fillCategorySelect(select, selected, counts) {
  const options = [];
  if (counts) {
    const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
    options.push(new Option(`全部分类（${number(total)}）`, ""));
  }
  for (const [group, labels] of products.categoryGroups) {
    const section = document.createElement("optgroup");
    section.label = group;
    for (const label of labels) {
      section.append(new Option(counts ? `${label}（${number(counts[label])}）` : label, label));
    }
    options.push(section);
  }
  select.replaceChildren(...options);
  if (products.categoryGroups.some(([, labels]) => labels.includes(selected))) select.value = selected;
}

function updateSalesLabel() {
  byId("min-sales-label").textContent = byId("sales-metric").value === "historical" ? "最低累计销量" : "最低月销量";
}

function applyPlatformPreset() {
  const platform = byId("platform").value;
  byId("category").value = "";
  byId("collection-parent").value = "";
  byId("collection-child").value = "";
  if (platform === "shein" || platform === "shopee") {
    const metric = platform === "shein" ? "historical" : "monthly";
    byId("sales-metric").value = metric;
    if (!products.discovery) {
      byId("sort-by").value = metric + "_sold";
      byId("min-sales").value = platform === "shein" ? "0" : "1000";
    }
  }
  updateSalesLabel();
  loadProducts();
}

function readField(id) {
  const input = byId(id);
  return input.type === "number" && input.value ? String(input.valueAsNumber) : input.value.trim();
}

function productParams(page) {
  const filterIds = ["q", "platform", "category", "min-price", "max-price", "sales-metric", "sales-quality", "min-sales",
    "min-rating", "min-reviews", "location", "favorite", "image-state", "collection-status",
    "collection-parent", "collection-child", "sort-by"];
  const params = new URLSearchParams({ page, page_size: products.pageSize, compact: "true" });
  for (const id of filterIds) params.set(id.replaceAll("-", "_"), readField(id));
  params.set("listing_periods", [...products.listingPeriods].sort().join(","));
  if (products.discovery) params.set("discovery", products.discovery);
  return params;
}

function resetProductFilters({ defaults = false } = {}) {
  byId("product-filter").reset();
  products.listingPeriods.clear();
  products.pendingPeriods.clear();
  if (!defaults) {
    byId("min-price").value = "";
    byId("min-sales").value = "";
  }
  const sort = { recent: "first_seen", growth: "discovery_growth", price: "price_changed" };
  byId("sort-by").value = sort[products.discovery] || "monthly_sold";
  updateSalesLabel();
}

function clearProductFilters() {
  resetProductFilters();
  byId("workspace-query").value = "";
  if (products.entry) {
    products.entry = products.discovery ? "discovery=" + products.discovery : "";
    history.replaceState(null, "", "?page=products" + (products.entry ? "&" + products.entry : ""));
  }
  loadProducts();
}

function applyProductEntry(params) {
  const entry = new URLSearchParams();
  for (const name of ["q", "category", "favorite"]) {
    if (params.get(name)) entry.set(name, params.get(name));
  }
  const mode = params.get("discovery");
  if (Object.hasOwn(discoveryViews, mode)) entry.set("discovery", mode);
  const key = entry.toString();
  if (key === products.entry) return;
  products.entry = key;
  products.discovery = entry.get("discovery") || "";
  renderDiscoveryView();
  resetProductFilters({ defaults: !key });
  byId("q").value = entry.get("q") || "";
  byId("workspace-query").value = byId("q").value;
  byId("favorite").value = entry.get("favorite") === "1" ? "1" : "";
  const category = entry.get("category");
  if (category) {
    const select = byId("category");
    if (![...select.options].some(option => option.value === category)) select.add(new Option(category, category));
    select.value = category;
  }
  products.page = 1;
}

function renderDiscoveryView() {
  const mode = products.discovery;
  document.querySelectorAll("[data-discovery]").forEach(link => {
    if (link.dataset.discovery === mode) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
  const details = byId("discovery-description");
  details.textContent = discoveryViews[mode] || "";
  details.hidden = !mode;
  byId("discovery-growth-sort").hidden = mode !== "growth";
  byId("product-change-title").textContent = mode === "growth" ? "近 7 天增长" : "本次变化";
}

function renderProductFilterSummary(params) {
  const selectedPeriods = params.get("listing_periods").split(",").filter(Boolean);
  const dateFilter = selectedPeriods.length > 3 ? `已选 ${selectedPeriods.length} 项`
    : selectedPeriods.map(value => value === "unknown" ? "时间未知" : value).join(" / ");
  const conditions = [
    ["q", "搜索", params.get("q")], ["platform", "平台", platformName(params.get("platform"))],
    ["category", "品类", params.get("category")], ["min-price", "价格 ≥ R$", params.get("min_price")],
    ...["collection-parent", "collection-child"].map(id => [id, "", byId(id).selectedOptions[0]?.dataset.label]),
    ["max-price", "价格 ≤ R$", params.get("max_price")],
    ["min-sales", params.get("sales_metric") === "historical" ? "累计销 ≥" : "月销 ≥", params.get("min_sales")],
    ["listing-periods", "上架", dateFilter], ["min-rating", "评分 ≥", params.get("min_rating")],
    ["min-reviews", "评论 ≥", params.get("min_reviews")], ["location", "地区", params.get("location")],
    ["sales-quality", "口径", ({ exact: "精确值", estimated: "估算档位" })[params.get("sales_quality")]],
    ["favorite", "", params.get("favorite") === "1" ? "只看收藏" : ""],
    ["image-state", "", ({ with: "有图", missing: "缺图" })[params.get("image_state")]],
    ["collection-status", "", collectionLabels[params.get("collection_status")]]
  ];
  const panel = byId("product-filter-summary");
  panel.innerHTML = conditions.filter(([, , value]) => value).map(([field, label, value]) => {
    const text = (label ? label + " " : "") + value;
    return `<button type="button" class="filter-chip" data-remove-product-filter="${field}" aria-label="清除${escapeHtml(text)}">
      <span>${escapeHtml(text)}</span><span aria-hidden="true">×</span>
    </button>`;
  }).join("");
  panel.hidden = !panel.childElementCount;
  byId("favorite-scope").setAttribute("aria-pressed", String(params.get("favorite") === "1"));
}

function removeProductFilter(field) {
  if (field === "listing-periods") {
    products.listingPeriods.clear();
    products.pendingPeriods.clear();
    renderListingPeriods();
  } else byId(field).value = "";
  if (field === "collection-parent") byId("collection-child").value = "";
  if (field === "q") byId("workspace-query").value = "";
  const entry = new URLSearchParams(products.entry);
  if (entry.has(field)) {
    entry.delete(field);
    const url = new URL(location.href);
    url.searchParams.delete(field);
    history.replaceState(null, "", url.href);
    products.entry = entry.toString();
  }
  loadProducts();
}

function renderCollectionFilters() {
  const parent = byId("collection-parent");
  const child = byId("collection-child");
  const current = products.collectionPaths.find(path => path.key === parent.value);
  const parentOptions = products.collectionPaths.map(path => {
    const label = platformName(path.key.split(":")[0]) + " · " + path.label;
    return { ...path, label };
  });
  for (const [select, blankLabel, facets] of [
    [parent, "全部采集大类", parentOptions],
    [child, current?.children.length ? "全部采集小类" : parent.value ? "暂无小类记录" : "先选采集大类", current?.children || []]
  ]) {
    const key = select.value;
    const label = select.selectedOptions[0]?.dataset.label;
    const options = [new Option(blankLabel, "")];
    for (const facet of facets) {
      const kind = facet.named ? "" : " · 商品内容";
      const option = new Option(`${facet.label}${kind}（${number(facet.count)}）`, facet.key);
      option.dataset.label = facet.label;
      options.push(option);
    }
    if (key && label && !facets.some(facet => facet.key === key)) {
      const option = new Option(`${label}（0）`, key);
      option.dataset.label = label;
      options.push(option);
    }
    select.replaceChildren(...options);
    select.value = key;
  }
  child.disabled = !child.value && !current?.children.length;
  renderCollectionInspector(current, child.value);
}

function renderCollectionInspector(parent, selectedChild) {
  const inspector = byId("collection-inspector");
  inspector.hidden = !parent;
  if (!parent || !inspector.open) return;
  const selected = parent.children.find(child => child.key === selectedChild);
  const identity = byId("collection-identity");
  const examples = byId("collection-examples");
  const buttons = byId("collection-children");
  buttons.innerHTML = parent.children.map(child =>
    `<button type="button" class="collection-child" data-collection-child="${escapeHtml(child.key)}"
        aria-pressed="${child.key === selectedChild}" title="${escapeHtml(child.examples.join(" / "))}">
        <span>${escapeHtml(child.label)}</span><small>${child.named ? "" : "商品内容 · "}${number(child.count)} 件</small>
      </button>`
  ).join("");
  buttons.hidden = !parent.children.length;
  const missing = parent.children.filter(child => !child.named).length;
  const hint = missing ? ` · ${number(missing)} 个按已采商品内容显示` : "";
  const current = selected || parent;
  const source = current.named ? "平台类目名称" : "按已采商品内容概括，平台名称待补";
  const code = current.key.split(":").at(-1);
  const identifier = /^\d+(?:\.\d+)*$/.test(code) ? ` · 类目编号 ${code}` : "";
  identity.textContent = selected ? `${source}${identifier} · 已采商品示例`
    : parent.children.length ? `${number(parent.children.length)} 个采集小类${hint}`
    : `暂无小类记录 · ${source}${identifier} · 已采商品示例`;
  examples.hidden = (parent.children.length > 0 && !selected) || !current.examples.length;
  examples.innerHTML = examples.hidden ? "" : current.examples.map(title => `<li>${escapeHtml(title)}</li>`).join("");
}

function renderListingPeriods() {
  const container = byId("listing-period-options");
  const active = document.activeElement?.dataset.listingPeriod;
  const pending = products.pendingPeriods;
  const counts = new Map(products.listingGroups.map(({ month, count }) => [month || "unknown", count]));
  for (const value of pending) if (!counts.has(value)) counts.set(value, 0);
  const byYear = new Map();
  for (const [value, count] of [...counts].sort(([a], [b]) => b.localeCompare(a))) {
    if (value === "unknown") continue;
    const year = value.slice(0, 4);
    if (!byYear.has(year)) byYear.set(year, []);
    if (value.length === 7) byYear.get(year).push({ value, count });
  }
  const option = (value, caption, count, covered = false) =>
    `<label><input type="checkbox" data-listing-period="${escapeHtml(value)}"
        ${pending.has(value) || covered ? "checked" : ""} ${covered ? "disabled" : ""}>
        ${escapeHtml(caption)}<small class="muted">${number(count)} 件</small></label>`;
  container.innerHTML = [...byYear].map(([year, months]) => {
    const total = months.reduce((sum, month) => sum + month.count, 0);
    return `<fieldset class="listing-year"><legend>${escapeHtml(year)} 年</legend><div class="listing-months">
      ${option(year, "全年", total)}
      ${months.map(({ value, count }) => option(value, `${Number(value.slice(5))} 月`, count, pending.has(year))).join("")}
    </div></fieldset>`;
  }).join("") + (counts.has("unknown") ? `<div class="listing-months">${option("unknown", "时间未知", counts.get("unknown"))}</div>` : "");
  if (!container.childElementCount) container.innerHTML = '<span class="muted small">当前筛选范围内暂无上架时间记录。</span>';
  byId("listing-period-summary").textContent = products.listingPeriods.size ? `· ${products.listingPeriods.size} 项` : "";
  if (active) [...container.querySelectorAll("input")].find(input => input.dataset.listingPeriod === active)
    ?.focus({ preventScroll: true });
}

function listingLabel(product) {
  return product.listed_at_brazil?.replace("T", " ") || "上架时间未知";
}

function salesMarkup(product, key, showText = false) {
  const value = Number(product[key + "_sold"] || 0);
  const text = product[key + "_sold_text"];
  const quality = product[key + "_sold_quality"];
  if (quality === "未知" || (!value && !text)) {
    const label = key === "monthly" && product.platform === "shein" ? "未公开" : "暂无数据";
    return `<span class="sale-number muted small">${label}</span>`;
  }
  const badge = quality === "估算" ? '<span class="pill warn">估算</span>' : "";
  const detail = showText && text ? `<span class="sale-detail">${escapeHtml(text)}</span>` : "";
  return `<span class="sale-number"><strong>${number(value)}</strong>${badge}</span>${detail}`;
}

function favoriteButton(product) {
  const label = product.is_favorite ? "取消收藏" : "收藏商品";
  return `<button type="button" class="favorite-button" data-product="${product.id}" data-product-action="favorite"
      aria-label="${label}" title="${label}" aria-pressed="${Boolean(product.is_favorite)}">${product.is_favorite ? "★" : "☆"}</button>`;
}

function productReviewLink(productId) {
  return `?page=reviews&product=${encodeURIComponent(productId)}`;
}

function productTitle(product, heading = false) {
  const title = escapeHtml(product.title);
  const url = webUrl(product.product_url);
  const name = url ? `<a href="${escapeHtml(url)}" target="_blank" rel="noreferrer">${title}</a>` : title;
  const tag = heading ? "h3" : "b";
  return `<${tag} class="product-title" lang="pt-BR" title="${title}">${name}</${tag}>`;
}

function productEditButtons(product) {
  return `
    <button type="button" class="text-button" data-product="${product.id}" data-product-action="category">改品类</button>
    <button type="button" class="text-button" data-product="${product.id}" data-product-action="note">备注</button>`;
}

function productPrice(product) {
  const changed = product.price_delta ? `<span class="cell-detail">${priceChange(product.price_delta)}</span>` : "";
  return `<div class="product-price">
    <span class="price">${money(product.price)}</span>${changed}
    <button type="button" class="text-button price-record-button" data-product="${product.id}" data-product-action="price">价格记录</button>
  </div>`;
}

function productCategory(product) {
  const origin = categorySource[product.category_origin] || categorySource.unknown;
  return `<span class="pill" title="${escapeHtml(origin)}">${escapeHtml(product.category || "未分类")}</span>`;
}

function platformRating(product) {
  return product.rating > 0 ? `<span class="star-value" title="平台商品评分">★ ${Number(product.rating).toFixed(2)}</span>` : '<span class="muted small">暂无评分</span>';
}

function discoverySource(product) {
  const source = listingSources[product.listing_source];
  if (!source) return "";
  const tip = product.first_seen_at ? "首次入库 · " + localTimestamp(product.first_seen_at) : "已识别采集入口";
  return `<span class="pill discovery-source" title="${escapeHtml(tip)}">${source}</span>`;
}

function collectionBadge(product) {
  return product.collection_status === "new"
    ? `<span class="pill good" title="升级后首次入库">${collectionLabels.new}</span>`
    : `<span class="pill" title="升级前已入库">${collectionLabels.existing}</span>`;
}

function growthEvidence(product) {
  const from = number(product.growth_from_sold);
  const to = number(product.growth_to_sold);
  const period = escapeHtml(localTimestamp(product.growth_started_at) + " → " + localTimestamp(product.growth_observed_at));
  return product.growth_estimated
    ? `<span class="pill warn" title="${period}">档位上升</span><span class="cell-detail">${from} → ${to}</span>`
    : `<span class="delta up" title="${period}">+${number(product.growth_delta)}</span><span class="cell-detail">${from} → ${to}</span>`;
}

function collectionPath(product) {
  if (product.collection_path) return { label: product.collection_path.join(" › "), named: product.collection_path_named };
  const [parentKey, childKey] = product.collection_path_keys || [];
  const parent = products.collectionPathIndex.get(parentKey);
  if (!parent) return { label: "", named: false };
  const child = parent.children.find(entry => entry.key === childKey);
  return { label: child ? parent.label + " › " + child.label : parent.label, named: parent.named && (!child || child.named) };
}

function estimatedTurnover(product, metric) {
  const amount = Number(product.price) * Number(product[metric + "_sold"]);
  return Number.isFinite(amount) && amount > 0 ? "R$ " + amount.toLocaleString("pt-BR", {
    minimumFractionDigits: 2, maximumFractionDigits: 2
  }) : '<span class="muted">—</span>';
}

function trendMarkup(trend) {
  const labels = { sold: "累计销量走势", sold_estimated: "累计销量走势 · 估算档位", price: "采价走势" };
  const label = labels[trend?.kind];
  if (!label) return '<div class="card-trend card-trend-empty">暂无可比走势</div>';
  const { kind, points } = trend;
  const format = kind === "price" ? money : number;
  const first = points[0];
  const last = points.at(-1);
  return `<div class="card-trend">
    <div class="card-trend-heading"><strong>${label}</strong><span>${format(last[1])}</span></div>
    <canvas width="288" height="55" role="img" aria-label="${label}，${format(first[1])} 至 ${format(last[1])}"></canvas>
    <div class="card-trend-dates"><span>${escapeHtml(shortDate(first[0]))}</span><span>${escapeHtml(shortDate(last[0]))}</span></div>
  </div>`;
}

function drawProductTrend(canvas, trend) {
  const context = canvas?.getContext("2d");
  if (!trend || !context) return;
  const points = trend.points;
  const values = points.map(point => point[1]);
  const times = points.map(point => Date.parse(point[0]));
  const low = Math.min(...values);
  const range = Math.max(...values) - low;
  const elapsed = times.at(-1) - times[0];
  const color = getComputedStyle(canvas).color;
  let firstX, lastX, lastY;
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.beginPath();
  context.strokeStyle = color;
  context.lineWidth = 2.2;
  points.forEach((point, index) => {
    const progress = elapsed > 0 ? (times[index] - times[0]) / elapsed : index / (points.length - 1);
    const x = 5 + (canvas.width - 10) * progress;
    const y = range ? canvas.height - 5 - (canvas.height - 10) * (point[1] - low) / range : canvas.height / 2;
    if (index === 0) { firstX = x; context.moveTo(x, y); }
    else context.lineTo(x, y);
    lastX = x;
    lastY = y;
  });
  context.stroke();
  context.lineTo(lastX, canvas.height);
  context.lineTo(firstX, canvas.height);
  context.closePath();
  context.globalAlpha = .09;
  context.fillStyle = color;
  context.fill();
  context.globalAlpha = 1;
  context.beginPath();
  context.arc(lastX, lastY, 3, 0, Math.PI * 2);
  context.fill();
}

function productCard(product) {
  const shop = escapeHtml(product.shop_name || "店铺未知");
  return `<article class="panel product-card">
    <div class="image-stage">
      ${productImage(product)}
      <div class="image-overlay">${platformTag(product.platform)}${favoriteButton(product)}</div>
    </div>
    <div class="card-content">
      ${productTitle(product, true)}
      <p class="shop-line" title="${shop}">${shop}</p>
      <div class="card-price-line"><strong class="price">${money(product.price)}</strong>${platformRating(product)}</div>
      <div class="card-sales">
        <div><small>月销量</small>${salesMarkup(product, "monthly")}</div>
        <div><small>累计销量</small>${salesMarkup(product, "historical")}</div>
      </div>
      ${product.listed_at_brazil ? `<small class="card-date muted"><time datetime="${escapeHtml(product.listed_at_brazil)}" title="${escapeHtml(listingLabel(product))} · 巴西利亚时间">
        ${escapeHtml(shortDate(product.listed_at_brazil))}</time> 上架</small>` : ""}
      ${products.discovery === "growth" ? `<div class="card-growth">近 7 天 ${growthEvidence(product)}</div>` : ""}
      <div class="product-main-actions">
        <a class="text-link small" href="${escapeHtml(productReviewLink(product.id))}" data-route>查看评论</a>
        <button type="button" class="text-button" data-product="${product.id}" data-product-action="details">详情</button>
      </div>
    </div>
  </article>`;
}

async function showProductQuickDetails(product) {
  const dialog = byId("product-quick-details");
  const body = byId("product-quick-details-body");
  const request = ++productDetailsRequest;
  const path = collectionPath(product);
  activeProductDetails = product;
  body.innerHTML = `
    ${productTitle(product, true)}
    <div class="card-meta">${platformTag(product.platform)}${collectionBadge(product)}${productCategory(product)}</div>
    <p class="muted small">${escapeHtml([product.shop_name, product.shop_location].filter(Boolean).join(" · "))}</p>
    ${productPrice(product)}
    <dl class="card-facts">
      <div><dt>商品 ID</dt><dd>${escapeHtml(product.item_id)}</dd></div>
      <div><dt>上架时间</dt><dd>${escapeHtml(listingLabel(product))}</dd></div>
      ${path.label ? `<div><dt>采集类目</dt><dd>${escapeHtml(path.label)}${path.named ? "" : ' <span class="collection-source">商品内容</span>'}</dd></div>` : ""}
      <div><dt>估算累计销额</dt><dd>${estimatedTurnover(product, "historical")}</dd></div>
      <div><dt>估算月销额</dt><dd>${estimatedTurnover(product, "monthly")}</dd></div>
    </dl>
    ${product.note ? `<p class="muted small">${escapeHtml(product.note)}</p>` : ""}
    <div id="quick-trend" role="status" class="muted small">正在读取走势…</div>
    <div class="product-edits">${productEditButtons(product)}</div>`;
  dialog.showModal();
  const panel = byId("quick-trend");
  try {
    const { trend } = await api(`/api/products/${product.id}/trend`);
    if (request !== productDetailsRequest || !dialog.open) return;
    panel.innerHTML = trendMarkup(trend);
    drawProductTrend(panel.querySelector("canvas"), trend);
  } catch (error) {
    if (request === productDetailsRequest && dialog.open) panel.textContent = error.message;
  }
}

function productRow(product, metric) {
  const shop = escapeHtml(product.shop_name || "店铺未知");
  const path = collectionPath(product);
  return `<tr>
    <td><div class="table-product">${productImage(product, "thumb")}
      <div>
        ${productTitle(product)}
        <div class="table-meta">${platformTag(product.platform)}<span class="shop-line" title="${shop}">${shop}</span></div>
        <div class="table-meta muted small">${collectionBadge(product)}${discoverySource(product)}<span>采集 ${number(product.capture_count)} 次</span></div>
        ${product.note ? `<span class="cell-detail product-row-note" title="${escapeHtml(product.note)}">备注 · ${escapeHtml(product.note)}</span>` : ""}
      </div>
    </div></td>
    <td>${productCategory(product)}${path.label ? `<span class="cell-detail">${escapeHtml(path.label)}
      ${path.named ? "" : '<span class="collection-source">商品内容</span>'}</span>` : ""}
      <span class="cell-detail" title="巴西利亚时间">${escapeHtml(listingLabel(product))}</span></td>
    <td>${productPrice(product)}</td>
    <td>${salesMarkup(product, "monthly", true)}</td><td>${salesMarkup(product, "historical", true)}</td>
    <td>${products.discovery === "growth" ? growthEvidence(product) : delta(product[metric + "_sold_delta"])}</td>
    <td><strong class="score">${escapeHtml(product.opportunity_score)}</strong><span class="cell-detail">${escapeHtml(product.lifecycle)}</span></td>
    <td>${platformRating(product)}<span class="cell-detail">${number(product.review_count)} 条</span></td>
    <td><a class="btn soft small" href="${escapeHtml(productReviewLink(product.id))}" data-route>查看评论</a>
      <div class="product-edits">${productEditButtons(product)}${favoriteButton(product)}</div></td>
  </tr>`;
}

function renderProducts() {
  const showCards = products.view === "cards" && products.items.length > 0;
  const showTable = products.view === "table" && products.items.length > 0;
  byId("product-cards").hidden = !showCards;
  byId("product-table").hidden = !showTable;
  byId("product-cards").innerHTML = showCards ? products.items.map(productCard).join("") : "";
  byId("product-rows").innerHTML = showTable ? products.items.map(product => productRow(product, products.metric)).join("") : "";
  document.querySelectorAll("[data-view]").forEach(button => {
    button.setAttribute("aria-pressed", String(button.dataset.view === products.view));
  });
}

function focusFirstProduct() {
  const cards = products.view === "cards";
  const list = byId(cards ? "product-cards" : "product-table");
  const first = list.querySelector(cards ? ".product-card" : "tbody tr");
  if (!first) return;
  first.tabIndex = -1;
  first.focus({ preventScroll: true });
  const header = document.querySelector(".workspace-bar");
  const offset = getComputedStyle(header).position === "sticky" ? header.getBoundingClientRect().height : 0;
  const top = window.scrollY + list.getBoundingClientRect().top - offset - 12;
  window.scrollTo({ top, behavior: "instant" });
}

function updatePager(prefix, data) {
  const pages = Math.max(1, Math.ceil(data.total / data.page_size));
  byId(prefix + "-pager").hidden = !data.total;
  byId(prefix + "-page").textContent = `${data.page} / ${pages} 页`;
  byId(prefix + "-prev").disabled = data.page <= 1;
  byId(prefix + "-next").disabled = data.page >= pages;
  const from = (data.page - 1) * data.page_size + 1;
  const to = Math.min(data.page * data.page_size, data.total);
  byId(prefix + "-range").textContent = `显示 ${number(from)}–${number(to)} 条`;
  return pages;
}

async function loadProducts(page = 1, { focusFirst = false, reuseFacets = false } = {}) {
  if (!byId("product-filter").reportValidity()) return;
  const request = ++products.request;
  products.controller?.abort();
  const controller = new AbortController();
  products.controller = controller;
  byId("product-total").textContent = "正在读取…";
  const params = productParams(Math.max(1, Math.min(page, products.pages)));
  const filter = new URLSearchParams(params);
  for (const key of ["page", "page_size", "sort_by"]) filter.delete(key);
  const facetKey = filter.toString();
  const includeFacets = !reuseFacets || facetKey !== products.facetKey;
  if (!includeFacets) params.set("include_facets", "false");
  try {
    const data = await api("/api/products?" + params, { signal: controller.signal });
    if (request !== products.request) return;
    products.page = data.page;
    products.pages = updatePager("product", data);
    products.items = data.items;
    products.metric = params.get("sales_metric");
    if (includeFacets) {
      products.facetKey = facetKey;
      products.categoryGroups = Array.isArray(data.category_groups) ? data.category_groups : [];
      const category = byId("category");
      fillCategorySelect(category, category.value, data.category_counts || {});
      products.collectionPaths = data.collection_paths || [];
      products.collectionPathIndex = new Map(products.collectionPaths.map(path => [path.key, path]));
      products.listingGroups = data.listing_months || [];
      renderCollectionFilters();
      renderListingPeriods();
    }
    byId("product-total").textContent = `${number(data.total)} 件商品`;
    renderProductFilterSummary(params);
    byId("product-empty").hidden = data.items.length > 0;
    if (!data.items.length) {
      const hints = {
        recent: "采集分类或关键词列表后，新入库的商品会出现在这里。",
        growth: "在 7 天内重采同一商品。采到两次可比的累计销量并出现增长后，就会出现在这里。",
        price: "商品公开标价有变化并被重新采集时，会出现在这里。"
      };
      byId("product-empty").innerHTML = emptyState("没有符合条件的商品", hints[products.discovery] || "可扩大价格、销量或品类范围。",
        '<button type="button" class="btn secondary" data-clear-products>清空筛选</button>');
    }
    renderProducts();
    if (focusFirst && currentPage === "products") focusFirstProduct();
  } catch (error) {
    if (request !== products.request) return;
    byId("product-total").textContent = "读取失败";
    products.items = [];
    renderProducts();
    byId("product-pager").hidden = true;
    byId("product-empty").hidden = false;
    byId("product-empty").innerHTML = emptyState(error.message, "可以点击页面右上角重新读取。");
  }
}

async function toggleFavorite(button, product) {
  button.disabled = true;
  try {
    await api("/api/products/" + product.id, jsonOptions("PATCH", { is_favorite: !product.is_favorite }));
    await Promise.all([loadProducts(products.page), loadStats()]);
  } catch (error) {
    toast(error.message);
  } finally {
    button.disabled = false;
  }
}

function renderPriceChart(history) {
  const chart = byId("price-history-chart");
  chart.hidden = history.length < 2;
  if (chart.hidden) return;
  const points = [...history].reverse();
  const values = points.map(point => Number(point.price));
  const times = points.map(point => Date.parse(point.observed_at));
  const minimum = Math.min(...values);
  const maximum = Math.max(...values);
  const spread = maximum - minimum || 1;
  const elapsed = times.at(-1) - times[0] || 1;
  const context = chart.getContext("2d");
  if (!context) { chart.hidden = true; return; }
  context.clearRect(0, 0, chart.width, chart.height);
  context.strokeStyle = getComputedStyle(chart).color;
  context.lineWidth = 2.5;
  context.lineJoin = "round";
  context.beginPath();
  points.forEach((point, index) => {
    const x = 12 + (chart.width - 24) * (times[index] - times[0]) / elapsed;
    const y = chart.height - 12 - (chart.height - 24) * (values[index] - minimum) / spread;
    if (index === 0) context.moveTo(x, y);
    else context.lineTo(x, y);
  });
  context.stroke();
  chart.setAttribute("aria-label", `价格走势，最低 ${money(minimum)}，最高 ${money(maximum)}`);
}

async function showPriceHistory(product) {
  const dialog = byId("price-history");
  const request = ++priceHistoryRequest;
  byId("price-history-product").textContent = product.title;
  byId("price-history-latest").textContent = "正在读取价格记录…";
  for (const id of ["price-history-chart", "price-monthly", "price-events", "price-history-empty"]) byId(id).hidden = true;
  byId("price-events").open = false;
  dialog.showModal();
  try {
    const data = await api(`/api/products/${product.id}/price-history`);
    if (request !== priceHistoryRequest || !dialog.open) return;
    const checked = data.price_checked_at ? ` · 最近采集 ${localTimestamp(data.price_checked_at, priceDateTime)}` : "";
    byId("price-history-latest").textContent = `当前记录价 ${money(data.price)}${checked}`;
    monthlyPrices = new Map((data.months || []).map(entry => [entry.month, entry]));
    const years = [...new Set([...monthlyPrices.keys()].map(month => month.slice(0, 4)))];
    byId("price-history-year").replaceChildren(...years.map(year => new Option(year + " 年", year)));
    byId("price-monthly").hidden = !years.length;
    byId("price-events").hidden = !data.history.length;
    byId("price-history-empty").hidden = Boolean(data.history.length || years.length);
    if (years.length) renderMonthlyPrices();
    byId("price-history-rows").innerHTML = data.history.map(entry => {
      const change = entry.previous_price === null ? 0 : entry.price - entry.previous_price;
      return `<tr><td>${escapeHtml(localTimestamp(entry.observed_at, priceDateTime))}</td><td>${money(entry.price)}</td>
        <td>${priceChange(change)}${entry.previous_price === null ? "" : `<span class="cell-detail">原价 ${money(entry.previous_price)}</span>`}</td>
        <td>${escapeHtml(priceSources[entry.source] || "商品采集")}</td></tr>`;
    }).join("");
    renderPriceChart(data.history);
  } catch (error) {
    if (request === priceHistoryRequest && dialog.open) byId("price-history-latest").textContent = error.message;
  }
}

function renderMonthlyPrices() {
  const year = Number(byId("price-history-year").value);
  const rows = [];
  for (let month = 12; month >= 1; month--) {
    const key = `${year}-${String(month).padStart(2, "0")}`;
    const current = monthlyPrices.get(key);
    if (!current) {
      rows.push(`<tr><th scope="row">${key}</th><td colspan="4" class="muted">暂无采价</td></tr>`);
      continue;
    }
    const before = month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, "0")}`;
    const previous = monthlyPrices.get(before);
    const change = previous ? Math.round((current.latest_price - previous.latest_price) * 100) / 100 : null;
    rows.push(`<tr><th scope="row">${key}</th><td>${money(current.low)}</td><td>${money(current.high)}</td>
      <td><strong>${money(current.latest_price)}</strong><span class="cell-detail">${escapeHtml(localTimestamp(current.latest_at, priceDateTime))}</span></td>
      <td>${change === 0 ? "持平" : priceChange(change)}</td></tr>`);
  }
  byId("price-monthly-rows").innerHTML = rows.join("");
}

function editProduct(product, field) {
  editingProduct = { id: product.id, field };
  const category = field === "category";
  byId("editor-title").textContent = category ? "修改品类" : "选品备注";
  byId("editor-product").textContent = product.title;
  byId("edit-category-field").hidden = !category;
  byId("edit-note-field").hidden = category;
  byId("reset-category").hidden = !category;
  byId("editor-error").hidden = true;
  if (category) fillCategorySelect(byId("edit-category"), product.category);
  else byId("edit-note").value = product.note || "";
  byId("product-editor").showModal();
  byId(category ? "edit-category" : "edit-note").focus();
}

function setDialogBusy(dialog, busy) {
  dialog.dataset.busy = String(busy);
  dialog.querySelectorAll("button").forEach(button => { button.disabled = busy; });
}

async function saveProductEdit(resetCategory = false) {
  const dialog = byId("product-editor");
  if (!editingProduct || dialog.dataset.busy === "true") return;
  const { id, field } = editingProduct;
  const isCategory = field === "category";
  const value = isCategory ? (resetCategory ? null : byId("edit-category").value) : byId("edit-note").value;
  const error = byId("editor-error");
  error.hidden = true;
  setDialogBusy(dialog, true);
  try {
    await api("/api/products/" + id, jsonOptions("PATCH", { [field]: value }));
    dialog.close();
    toast(resetCategory ? "已恢复自动分类" : isCategory ? "品类已保存" : "备注已保存");
    loadProducts(products.page);
  } catch (failure) {
    error.textContent = failure.message;
    error.hidden = false;
  } finally {
    setDialogBusy(dialog, false);
  }
}

function resetReviewScope(scope) {
  if (scope === reviews.scope) return;
  reviews.scope = scope;
  reviews.page = 1;
  reviews.pages = 1;
  byId("review-filter").reset();
  reviews.keyword = null;
  renderReviewKeywordSelection();
  byId("review-platform-field").hidden = Boolean(scope);
  byId("review-item-field").hidden = Boolean(scope);
  byId("review-platform-field").parentElement.classList.toggle("scoped", Boolean(scope));
  byId("review-product").hidden = !scope;
  byId("review-pager").hidden = true;
  for (const [id, text] of [["review-rows", "正在读取评论…"], ["review-rating", "正在读取评分…"], ["review-insights", "正在读取评论主题…"]]) {
    byId(id).innerHTML = `<p class="empty">${text}</p>`;
  }
}

async function loadReviewProduct() {
  const productId = reviews.scope;
  if (!productId) return;
  const panel = byId("review-product");
  const allReviews = '<a class="btn secondary small" href="?page=reviews" data-route>全部评论</a>';
  panel.innerHTML = `<span class="muted">正在读取商品…</span>${allReviews}`;
  try {
    const product = await api("/api/products/" + productId);
    if (productId !== reviews.scope) return;
    const url = webUrl(product.product_url);
    panel.innerHTML = `<div class="review-product-main">
      ${productImage(product, "thumb context-thumb")}
      <div class="review-product-text">
        <div class="review-context-details">${platformTag(product.platform)}<span class="muted small">商品 ID ${escapeHtml(product.item_id)}</span></div>
        <h2 lang="pt-BR">${escapeHtml(product.title)}</h2>
        ${product.shop_name ? `<span class="muted small">${escapeHtml(product.shop_name)}</span>` : ""}
      </div>
    </div>
    <div class="actions">${allReviews}${url ? `<a class="btn small" href="${escapeHtml(url)}" target="_blank" rel="noreferrer">打开原商品 <span aria-hidden="true">↗</span></a>` : ""}</div>`;
  } catch (error) {
    if (productId === reviews.scope) panel.innerHTML = `<span class="muted">${escapeHtml(error.message)}</span>${allReviews}`;
  }
}

function reviewParams(page) {
  const from = readField("review-year-from");
  const to = readField("review-year-to");
  const params = new URLSearchParams({
    year_from: from || "1",
    year_to: to || "9999",
    all_years: !from && !to ? "true" : "false",
    sentiment: readField("review-sentiment"),
    topic: readField("review-topic"),
    has_media: readField("review-media"),
    q: readField("review-q"),
    page,
    page_size: "30"
  });
  if (reviews.keyword) params.set("keyword", reviews.keyword.key);
  if (reviews.scope) params.set("product_id", reviews.scope);
  else {
    params.set("platform", readField("review-platform"));
    params.set("item_id", readField("review-item"));
  }
  return params;
}

function renderReviewKeywordSelection() {
  byId("clear-review-keyword").hidden = !reviews.keyword;
  byId("selected-review-keyword").textContent = reviews.keyword?.label ?? "";
  byId("review-keywords").querySelectorAll("[data-keyword]").forEach(button => {
    button.setAttribute("aria-pressed", String(button.dataset.keyword === reviews.keyword?.key));
  });
}

function selectReviewKeyword(keyword) {
  reviews.keyword = keyword?.key === reviews.keyword?.key ? null : keyword;
  renderReviewKeywordSelection();
  loadReviews();
}

function stars(rating) {
  const value = Math.min(5, Math.max(0, Math.round(rating * 10) / 10));
  return `<span class="stars" aria-label="${value} 星" role="img"><span class="star-track" aria-hidden="true">★★★★★<span class="star-fill" style="width:${value * 20}%">★★★★★</span></span></span>`;
}

function renderReviewInsights(data) {
  const counts = [5, 4, 3, 2, 1].map(star => [star, Number(data.stars[star] || 0)]);
  const rated = counts.reduce((sum, [, count]) => sum + count, 0);
  const average = rated ? counts.reduce((sum, [star, count]) => sum + star * count, 0) / rated : 0;
  const ratingBars = counts.map(([star, count]) => barRow(star + " 星", count, rated)).join("");
  const stats = [["已入库", data.total], ["有文字", data.with_text], ["有图片或视频", data.with_media]];
  byId("review-rating").innerHTML = `<div class="rating-grid">
    <div class="rating-hero"><strong class="tabular">${rated ? average.toFixed(1) : "—"}</strong>
      ${rated ? stars(average) : ""}
      <span class="muted small">${rated ? `${number(rated)} 条有星级` : "暂无星级"}</span>
    </div>
    <div class="rating-bars">${ratingBars}</div>
  </div>
  <div class="rating-stats">${stats.map(([label, count]) => `<div><span>${label}</span><strong>${number(count)}</strong></div>`).join("")}</div>`;
  const topics = Object.entries(data.topics).sort((a, b) => b[1] - a[1]);
  byId("review-insights").innerHTML = topics.some(([, count]) => count > 0)
    ? `<div class="review-topics">${topics.map(([topic, count]) => barRow(topic, count, topics[0][1])).join("")}</div>`
    : emptyState("暂无主题记录", "含有相关葡语关键词的评论会显示在这里。");
}

function reviewItem(review) {
  const sentimentColor = { "正向": "good", "中性": "warn", "负向": "bad" }[review.sentiment] || "";
  const date = review.review_time ? escapeHtml(shortDate(review.review_time)) : "";
  const name = escapeHtml(review.title || (review.item_id ? `商品 ${review.item_id}` : "商品未关联"));
  const product = review.product_id ? `<a class="text-link" data-route href="${escapeHtml(productReviewLink(review.product_id))}" title="${name}">${name}</a>` : `<span>${name}</span>`;
  const original = review.comment?.trim() ? review.comment : "";
  const translation = review.translation && review.translation !== review.comment ? review.translation : "";
  return `<article class="review-item">
    <div class="review-item-top">
      <div>${review.rating > 0 ? stars(review.rating) : ""}<span class="pill ${sentimentColor}">${escapeHtml(review.sentiment)}</span></div>
      ${date ? `<time class="muted small tabular" datetime="${date}">${date}</time>` : ""}
    </div>
    <div class="review-copy${translation ? " bilingual" : ""}">
      ${translation ? `<p class="translated-review" lang="zh-CN"><span class="review-text-label">中文译文</span>${escapeHtml(translation)}</p>` : ""}
      <p class="review-body"${original ? ' lang="pt-BR"' : ""}>${translation ? '<span class="review-text-label" lang="zh-CN">葡语原文</span>' : ""}${escapeHtml(original || "（无文字）")}</p>
    </div>
    <div class="review-meta">
      ${review.topics.map(topic => `<span class="pill">${escapeHtml(topic)}</span>`).join("")}
      ${review.variant ? `<span class="muted small">规格 · ${escapeHtml(review.variant)}</span>` : ""}
      ${review.media_count > 0 ? `<span class="muted small">图片 / 视频 ${number(review.media_count)}</span>` : ""}
      ${review.likes > 0 ? `<span class="muted small">有帮助 ${number(review.likes)}</span>` : ""}
    </div>
    ${reviews.scope ? "" : `<div class="review-item-caption muted small">${product}${platformTag(review.platform)}</div>`}
  </article>`;
}

async function loadReviews(page = 1) {
  if (!byId("review-filter").reportValidity()) return;
  const from = readField("review-year-from");
  const to = readField("review-year-to");
  if (from && to && Number(from) > Number(to)) {
    toast("结束年份需要大于或等于起始年份");
    return;
  }
  const request = ++reviews.request;
  byId("review-total").textContent = "正在读取…";
  const params = reviewParams(Math.max(1, Math.min(page, reviews.pages)));
  const insights = new URLSearchParams(params);
  insights.delete("page");
  insights.delete("page_size");
  try {
    const [data, summary] = await Promise.all([api("/api/reviews?" + params), api("/api/review-insights?" + insights)]);
    if (request !== reviews.request) return;
    reviews.page = data.page;
    reviews.pages = updatePager("review", data);
    byId("review-total").textContent = `${number(data.total)} 条评论`;
    byId("review-rows").innerHTML = data.items.length ? data.items.map(reviewItem).join("")
      : emptyState("没有符合条件的评论", reviews.keyword ? "可取消关键词筛选或调整其他条件。"
        : reviews.scope ? "可清空筛选，或前往原商品查看评论。" : "可清空筛选，或从数据导入页导入评论 JSON。");
    renderReviewInsights(summary);
  } catch (error) {
    if (request !== reviews.request) return;
    byId("review-total").textContent = "读取失败";
    byId("review-rows").innerHTML = emptyState(error.message);
    byId("review-pager").hidden = true;
    byId("review-rating").innerHTML = '<p class="empty">评分读取失败</p>';
    byId("review-insights").innerHTML = '<p class="empty">评论主题读取失败</p>';
  }
}

async function loadTasks() {
  try {
    const items = await api("/api/tasks");
    byId("task-rows").innerHTML = items.map(task => `<tr>
      <td>${escapeHtml(task.name)}</td><td>${platformTag(task.platform)}</td><td>${escapeHtml(task.task_type)}</td>
      <td>${escapeHtml(task.schedule)}</td><td><span class="pill">${escapeHtml(task.status)}</span></td>
      <td>${escapeHtml(localTimestamp(task.created_at))}</td>
    </tr>`).join("") || '<tr><td class="empty" colspan="6">暂无任务计划</td></tr>';
  } catch (error) { toast(error.message); }
}

async function saveTask(event) {
  event.preventDefault();
  const dialog = byId("task-modal");
  const error = byId("task-error");
  if (dialog.dataset.busy === "true") return;
  const task = {
    name: readField("task-name"), platform: readField("task-platform"),
    task_type: readField("task-type"), schedule: readField("task-schedule")
  };
  error.hidden = true;
  setDialogBusy(dialog, true);
  try {
    await api("/api/tasks", jsonOptions("POST", task));
    dialog.close();
    toast("任务计划已保存");
    loadTasks();
    loadStats();
  } catch (failure) {
    error.textContent = failure.message;
    error.hidden = false;
  } finally {
    setDialogBusy(dialog, false);
  }
}

async function loadCaptureStatus() {
  const status = byId("capture-status");
  try {
    const { totals, last } = await api("/api/capture-status");
    status.innerHTML = `<div class="rating-stats capture-totals">
      <div><span>捕获响应</span><strong>${number(totals.events)}</strong></div>
      <div><span>识别商品</span><strong>${number(totals.products)} 条次</strong></div>
      <div><span>识别评论</span><strong>${number(totals.reviews)} 条次</strong></div>
    </div><p class="muted small">${last
      ? `最近采集 · ${escapeHtml(localTimestamp(last.captured_at))} · ${escapeHtml(last.source_type)} · 新增 ${number(last.new_product_count)} 件商品、${number(last.new_review_count)} 条评论`
      : "暂无采集记录"}</p>`;
  } catch (error) { status.textContent = error.message; }
}

async function loadLogs() {
  try {
    const items = await api("/api/logs");
    byId("log-rows").innerHTML = items.map(log => `<div class="log">
      <span class="muted small tabular">${escapeHtml(localTimestamp(log.created_at))}</span>
      <div><span class="pill">${escapeHtml(log.level)}</span> <b>${escapeHtml(log.source)}</b> · ${escapeHtml(log.message)}</div>
    </div>`).join("") || emptyState("暂无运行日志");
  } catch (error) { toast(error.message); }
}

async function importFile(input) {
  const file = input.files[0];
  if (!file) return;
  const state = byId("import-state");
  input.disabled = true;
  state.hidden = false;
  state.textContent = "正在导入 " + file.name + "…";
  try {
    const body = await file.text();
    const data = await api("/api/import/json", { method: "POST", headers: { "Content-Type": "application/json" }, body });
    state.textContent = data.message;
    loadStats();
    loadOptions();
  } catch (error) {
    state.textContent = "导入失败 · " + error.message;
  } finally {
    input.disabled = false;
    input.value = "";
  }
}

const pageLoaders = {
  dashboard: loadAnalytics,
  products: () => loadProducts(products.page),
  reviews: () => { loadReviewProduct(); loadReviews(reviews.page); reviewTools.show(reviews.scope); },
  tasks: loadTasks,
  sources: loadCaptureStatus,
  logs: loadLogs
};

function renderRoute({ focus = false } = {}) {
  const params = new URLSearchParams(location.search);
  const requested = params.get("page");
  currentPage = Object.hasOwn(titles, requested) ? requested : "dashboard";
  if (currentPage === "products") applyProductEntry(params);
  if (currentPage === "reviews") {
    const scope = params.get("product") ?? "";
    resetReviewScope(/^[1-9]\d{0,17}$/.test(scope) ? scope : "");
  }
  document.querySelectorAll(".page").forEach(section => { section.hidden = section.id !== currentPage; });
  document.querySelectorAll(".navigation [data-page]").forEach(link => {
    if (link.dataset.page === currentPage) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
  const title = byId("page-title");
  title.textContent = titles[currentPage];
  byId("workspace-current").textContent = titles[currentPage];
  document.title = titles[currentPage] + " · Leida";
  byId("refresh-page").hidden = !pageLoaders[currentPage];
  updateSubtitle();
  if (currentPage !== "reviews") reviewTools.show(null);
  pageLoaders[currentPage]?.();
  if (focus) {
    title.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
}

function setDisclosure(button, expanded) {
  if (expanded && button.closest(".filter-disclosures")) {
    for (const sibling of button.parentElement.querySelectorAll('[aria-expanded="true"]')) {
      if (sibling !== button) setDisclosure(sibling, false);
    }
  }
  button.setAttribute("aria-expanded", String(expanded));
  byId(button.dataset.disclosure).hidden = !expanded;
}

function navigate(href) {
  const url = new URL(href, location.href);
  if (location.href !== url.href) history.pushState(null, "", url.href);
  renderRoute({ focus: true });
}

document.addEventListener("click", event => {
  const link = event.target.closest("a[data-route]");
  if (link && !event.defaultPrevented && event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    navigate(link.href);
    return;
  }
  const button = event.target.closest("button");
  if (!button) return;
  const { disclosure, view, product: id, productAction, close, clearProducts } = button.dataset;
  if (disclosure) setDisclosure(button, button.getAttribute("aria-expanded") !== "true");
  if (view && view !== products.view) {
    products.view = view;
    try { localStorage.setItem("latam-product-view", view); } catch { /* Keep the in-memory setting. */ }
    renderProducts();
  }
  if (close) byId(close).close();
  if (clearProducts !== undefined) clearProductFilters();
  if (!id) return;
  const quickDetails = byId("product-quick-details");
  const fromDetails = quickDetails.contains(button);
  const product = fromDetails ? activeProductDetails : products.items.find(item => String(item.id) === id);
  if (!product) return;
  if (fromDetails) quickDetails.close();
  if (productAction === "favorite") toggleFavorite(button, product);
  else if (productAction === "price") showPriceHistory(product);
  else if (productAction === "details") showProductQuickDetails(product);
  else editProduct(product, productAction);
});

window.addEventListener("popstate", () => renderRoute());
byId("workspace-search").addEventListener("submit", event => {
  event.preventDefault();
  const query = readField("workspace-query");
  if (query) {
    products.entry = "";
    navigate("?page=products&q=" + encodeURIComponent(query));
  }
});
document.addEventListener("keydown", event => {
  if (event.key.toLowerCase() === "k" && (event.ctrlKey || event.metaKey) && !document.querySelector("dialog[open]")) {
    event.preventDefault();
    const field = byId("workspace-query");
    field.focus();
    field.select();
  }
});
byId("refresh-page").addEventListener("click", () => {
  loadService();
  loadStats();
  pageLoaders[currentPage]?.();
});
byId("product-filter").addEventListener("submit", event => {
  event.preventDefault();
  products.listingPeriods = new Set(products.pendingPeriods);
  if (event.submitter?.id === "apply-listing-periods") {
    const disclosure = document.querySelector('[data-disclosure="listing-periods"]');
    setDisclosure(disclosure, false);
    disclosure.focus();
  }
  loadProducts();
});
byId("review-filter").addEventListener("submit", event => { event.preventDefault(); loadReviews(); });
for (const form of ["product-filter", "review-filter"]) {
  byId(form).addEventListener("invalid", event => {
    const content = event.target.closest(".filter-advanced[hidden]");
    if (content) setDisclosure(byId(form).querySelector(`[data-disclosure="${content.id}"]`), true);
  }, true);
}
byId("clear-product-filters").addEventListener("click", clearProductFilters);
byId("listing-period-options").addEventListener("change", event => {
  const value = event.target.dataset.listingPeriod;
  if (!value) return;
  const pending = products.pendingPeriods;
  if (event.target.checked) {
    pending.add(value);
    if (value.length === 4) {
      for (const month of pending) if (month.startsWith(value + "-")) pending.delete(month);
    }
  } else pending.delete(value);
  renderListingPeriods();
});
byId("clear-listing-periods").addEventListener("click", () => {
  products.pendingPeriods.clear();
  renderListingPeriods();
});
byId("price-history-year").addEventListener("change", renderMonthlyPrices);
byId("product-filter-summary").addEventListener("click", event => {
  const chip = event.target.closest("[data-remove-product-filter]");
  if (chip) removeProductFilter(chip.dataset.removeProductFilter);
});
byId("favorite-scope").addEventListener("click", () => {
  const select = byId("favorite");
  if (select.value === "1") removeProductFilter("favorite");
  else {
    select.value = "1";
    loadProducts();
  }
});
byId("clear-review-filters").addEventListener("click", () => {
  byId("review-filter").reset();
  selectReviewKeyword(null);
});
byId("clear-review-keyword").addEventListener("click", () => selectReviewKeyword(null));
byId("review-keywords").addEventListener("click", event => {
  const button = event.target.closest("[data-keyword]");
  if (button) selectReviewKeyword({ key: button.dataset.keyword, label: button.firstElementChild.textContent });
});
byId("sales-metric").addEventListener("change", updateSalesLabel);
byId("platform").addEventListener("change", applyPlatformPreset);
byId("collection-parent").addEventListener("change", () => {
  byId("collection-child").value = "";
  renderCollectionFilters();
  loadProducts();
});
byId("collection-child").addEventListener("change", () => loadProducts());
byId("collection-inspector").addEventListener("toggle", () => {
  const parent = products.collectionPathIndex.get(byId("collection-parent").value);
  renderCollectionInspector(parent, byId("collection-child").value);
});
byId("collection-children").addEventListener("click", event => {
  const button = event.target.closest("[data-collection-child]");
  if (!button) return;
  const select = byId("collection-child");
  select.value = select.value === button.dataset.collectionChild ? "" : button.dataset.collectionChild;
  loadProducts();
});
byId("product-page-size").addEventListener("change", event => {
  products.pageSize = Number(event.target.value);
  try { localStorage.setItem("latam-product-page-size", event.target.value); } catch { /* Keep the in-memory setting. */ }
  loadProducts(1, { reuseFacets: true });
});
byId("sort-by").addEventListener("change", () => loadProducts(1, { reuseFacets: true }));
for (const [direction, offset] of [["prev", -1], ["next", 1]]) {
  byId("product-" + direction).addEventListener("click", () => loadProducts(products.page + offset, { focusFirst: true, reuseFacets: true }));
  byId("review-" + direction).addEventListener("click", () => loadReviews(reviews.page + offset));
}

byId("product-editor-form").addEventListener("submit", event => { event.preventDefault(); saveProductEdit(); });
byId("reset-category").addEventListener("click", () => saveProductEdit(true));
byId("new-task").addEventListener("click", () => {
  byId("task-form").reset();
  byId("task-error").hidden = true;
  byId("task-modal").showModal();
});
byId("task-form").addEventListener("submit", saveTask);
document.querySelectorAll("dialog").forEach(dialog => dialog.addEventListener("cancel", event => {
  if (dialog.dataset.busy === "true") event.preventDefault();
}));
byId("json-file").addEventListener("change", event => importFile(event.target));

loadService();
loadStats();
loadOptions();
renderRoute();
