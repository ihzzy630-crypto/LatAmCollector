"use strict";

const byId = id => document.getElementById(id);
const quantity = new Intl.NumberFormat("zh-CN");
const number = value => quantity.format(Number(value || 0));
const platformName = value => value?.startsWith("amazon_bsr:") ? byId("platform").selectedOptions[0]?.textContent : ({ amazon_br: "Amazon 巴西", shopee: "Shopee", shein: "SHEIN", mercadolivre: "Mercado Livre" })[value] || value;
const money = value => Number(value) > 0 ? "R$ " + Number(value).toFixed(2) : "—";
const shortDate = value => value ? String(value).slice(0, 10) : "—";
const dateTime = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short", hourCycle: "h23" });
const priceDateTime = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "short", timeStyle: "medium", hourCycle: "h23", timeZone: "Etc/GMT+3"
});
const escapeCharacters = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, char => escapeCharacters[char]);
const titles = {
  profit: "利润核算", batch: "批量采集", dashboard: "经营概览", products: "选品雷达", reviews: "评论洞察", tasks: "任务中心",
  sources: "采集助手", import: "数据导入", exports: "导出中心", logs: "运行日志"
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
  page: 1, pages: 1, items: [], request: 0, categoryGroups: [], entry: null, discovery: "",
  pageSize: 50, facetKey: "", controller: null,
  listingGroups: null, listingPeriods: new Set(), pendingPeriods: new Set(),
  view: "cards"
};
const reviews = { page: 1, pages: 1, scope: "", request: 0, keyword: null };
let currentPage = "dashboard";
let reviewTools;
let locationsRequest;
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

// Only mount image URLs near the viewport. Disconnect the previous list on a redraw.
const thumbnails = "IntersectionObserver" in window ? new IntersectionObserver(entries => {
  for (const { target, isIntersecting } of entries) {
    if (!isIntersecting || !target.isConnected || !target.dataset.src) continue;
    thumbnails.unobserve(target);
    target.src = target.dataset.src;
    delete target.dataset.src;
  }
}, { rootMargin: "200px 0px" }) : null;

function observeImages(container) {
  if (!thumbnails) return;
  thumbnails.disconnect();
  container.querySelectorAll("img[data-src]").forEach(image => thumbnails.observe(image));
}

function productImage(product, classes = "", target = webUrl(product.product_url), priority = false) {
  const src = webUrl(product.image_url);
  const thumb = classes.includes("thumb");
  const size = thumb || window.devicePixelRatio <= 1 ? 160 : 320;
  const thumbnail = product.id ? `/api/products/${product.id}/image?size=${size}&v=${encodeURIComponent(src)}` : src;
  const defer = !priority && thumbnails && !classes.includes("context-thumb");
  const image = src ? `<img ${defer ? "data-src" : "src"}="${escapeHtml(thumbnail)}" alt="" width="${size}" height="${size}"
      loading="${defer || priority ? "eager" : "lazy"}" fetchpriority="${priority ? "high" : "auto"}" decoding="async" referrerpolicy="no-referrer">` : "";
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
  const subtitle = currentPage === "dashboard" && lastCapture ? `最近采集 · ${localTimestamp(lastCapture)}` : "";
  element.textContent = subtitle || "";
  element.hidden = !subtitle;
}

async function loadService() {
  const status = byId("service-status");
  try {
    const system = await api("/api/system");
    status.textContent = "本地服务运行中";
    status.dataset.state = "ready";
    byId("app-version").textContent = "v"+system.version;
    byId("helper-dir").textContent = system.extension_dir || "";
    if (currentPage === "sources") checkHelper();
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
    const data = await api("/api/analytics?compact=true");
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
      <td><div class="table-product">${productImage(product, "thumb", webUrl(product.product_url), true)}<b class="product-title" title="${escapeHtml(product.title)}">${escapeHtml(product.title)}</b></div></td>
      <td class="tabular">${product.monthly_sold > 0 ? number(product.monthly_sold) : "—"}</td>
      <td>${delta(product.monthly_sold_delta)}</td><td>${delta(product.historical_sold_delta)}</td>
      <td>${priceChange(product.price_delta)}</td><td class="muted small">${escapeHtml(localTimestamp(product.last_changed_at || product.imported_at))}</td>
    </tr>`).join("") || '<tr><td class="empty" colspan="6">重复采集后，这里会显示销量或价格有变化的商品。</td></tr>';
  } catch (error) { toast(error.message); }
}

function loadLocations() {
  if (locationsRequest) return locationsRequest;
  locationsRequest = api("/api/product-options?locations_only=true").then(({ locations }) => {
    const region = byId("location");
    const selected = region.value;
    region.replaceChildren(new Option("全部地区", ""), ...locations.map(name => new Option(name, name)));
    region.value = locations.includes(selected) ? selected : "";
  }).catch(error => {
    locationsRequest = null;
    toast(error.message);
  });
  return locationsRequest;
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
  byId("min-sales-label").textContent = byId("sales-metric").value === "historical" ? "最低累计销量" : "最低月销";
}

function applyPlatformPreset() {
  const platform = byId("platform").value;
  byId("category").value = "";
  const ranked = platform.startsWith("amazon_bsr:");
  byId("bsr-order").hidden = !ranked;
  if (!ranked && byId("sort-by").value === "bsr") byId("sort-by").value = "monthly_sold";
  if (platform === "amazon_br" || ranked) {
    byId("min-sales").value = "0";
    byId("min-price").value = "0";
    byId("sales-metric").value = "monthly";
    byId("sort-by").value = ranked ? "bsr" : "first_seen";
  } else if (platform === "shein" || platform === "shopee") {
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
    "sort-by"];
  const params = new URLSearchParams({ page, page_size: products.pageSize, compact: "true", include_collection_paths: "false" });
  for (const id of filterIds) params.set(id.replaceAll("-", "_"), readField(id));
  params.set("listing_periods", [...products.listingPeriods].sort().join(","));
  if (products.discovery) params.set("discovery", products.discovery);
  return params;
}

function resetProductFilters({ defaults = false } = {}) {
  byId("product-filter").reset();
  byId("favorite").value = "";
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
    ["max-price", "价格 ≤ R$", params.get("max_price")],
    ["min-sales", params.get("sales_metric") === "historical" ? "累计销 ≥" : "月销 ≥", params.get("min_sales")],
    ["listing-periods", "上架", dateFilter], ["min-rating", "评分 ≥", params.get("min_rating")],
    ["min-reviews", "评论 ≥", params.get("min_reviews")], ["location", "地区", params.get("location")],
    ["sales-quality", "口径", ({ exact: "精确值", estimated: "估算档位" })[params.get("sales_quality")]],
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

function renderListingPeriods() {
  const container = byId("listing-period-options");
  if (byId("listing-periods").hidden) return;
  if (!products.listingGroups) {
    container.textContent = "正在读取上架时间…";
    return;
  }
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
  if (product.platform === "amazon_br" && key === "monthly" && value) {
    return '<strong title="过去一个月购买人数估算档位">' + number(value) + '+</strong>';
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

function rankBadge(product, all = false) {
  return (product.bsr || []).slice(0, all ? undefined : 1).map(row => {
    const label = escapeHtml(row.label);
    const date = escapeHtml(localTimestamp(row.observed_at, priceDateTime));
    return `<div class="bsr-rank" title="${label} · 最近记录 ${date}"><b>BSR #${Number(row.position)}</b> ${label}${all ? " · " + date : ""}</div>`;
  }).join("");
}

function salesButton(product) {
  return product.platform === "shopee" ? `<button type="button" class="text-button sales-link" data-product="${product.id}" data-product-action="sales">销量历史</button>` : "";
}

function productPrice(product) {
  const changed = product.price_delta ? `<span class="cell-detail">${priceChange(product.price_delta)}</span>` : "";
  return `<div class="product-price">
    <span class="price">${money(product.price)}</span>${changed}
    <button type="button" class="text-button price-record-button" data-product="${product.id}" data-product-action="price">${product.platform === "amazon_br" ? "月购与价格" : "价格记录"}</button>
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

function productCard(product, index) {
  const shop = escapeHtml(product.platform === "amazon_br" ? "ASIN " + product.item_id : product.shop_name || "店铺未知");
  const date = product.listed_at_brazil;
  const dateText = date ? `<time datetime="${escapeHtml(date)}" title="${escapeHtml(listingLabel(product))} · 巴西利亚时间">${escapeHtml(shortDate(date))} 上架</time>` : "";
  return `<article class="panel product-card">
    ${productImage(product, "", webUrl(product.product_url), index < 4)}
    <div class="card-content">
      ${productTitle(product, true)}
      <div class="card-meta">${platformTag(product.platform)}<span class="shop-line" title="${shop}">${shop}</span></div>
      ${rankBadge(product)}
      <div class="card-price-line"><strong class="price">${money(product.price)}</strong>${platformRating(product)}</div>
      <div class="card-sales">
        <div>${product.platform === "amazon_br" ? "月购约" : "月销"} ${salesMarkup(product, "monthly")}</div>
        ${product.platform === "amazon_br"
          ? `<button type="button" class="text-button" data-product="${product.id}" data-product-action="price">月购历史</button>`
          : `<div>累计 ${salesMarkup(product, "historical")}</div>`}
      </div>
      ${salesButton(product)}
      ${dateText ? `<div class="card-date muted">${dateText}</div>` : ""}
      ${products.discovery === "growth" ? `<div class="card-growth">近 7 天 ${growthEvidence(product)}</div>` : ""}
      <div class="product-main-actions">
        <a class="text-link" href="${escapeHtml(productReviewLink(product.id))}" data-route>查看评论</a>
        <button type="button" class="text-button" data-product="${product.id}" data-product-action="details">详情</button>
        <button type="button" class="text-button" data-product="${product.id}" data-product-action="profit">核算</button>
        ${favoriteButton(product)}
      </div>
    </div>
  </article>`;
}

async function showProductQuickDetails(product) {
  const dialog = byId("product-quick-details");
  const body = byId("product-quick-details-body");
  const request = ++productDetailsRequest;
  activeProductDetails = product;
  body.innerHTML = `
    ${productTitle(product, true)}
    <div class="card-meta">${platformTag(product.platform)}${collectionBadge(product)}${productCategory(product)}</div>
    <p class="muted small">${escapeHtml([product.shop_name, product.shop_location].filter(Boolean).join(" · "))}</p>
    ${productPrice(product)}
    ${rankBadge(product,true)}${salesButton(product)}
    <dl class="card-facts">
      <div><dt>${product.platform === "amazon_br" ? "ASIN" : "商品 ID"}</dt><dd>${escapeHtml(product.item_id)}</dd></div>
      <div><dt>上架时间</dt><dd>${escapeHtml(listingLabel(product))}</dd></div>
      <div><dt>估算累计销额</dt><dd>${estimatedTurnover(product, "historical")}</dd></div>
      <div><dt>估算月销额</dt><dd>${estimatedTurnover(product, "monthly")}</dd></div>
    </dl>
    ${product.note ? `<p class="muted small">${escapeHtml(product.note)}</p>` : ""}
    <div id="quick-trend" role="status" class="muted small">正在读取走势…</div>
    <button type="button" class="text-button" data-product="${product.id}" data-product-action="profit">核算</button><div class="product-edits">${productEditButtons(product)}</div>`;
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
  const shop = escapeHtml(product.platform === "amazon_br" ? "ASIN " + product.item_id : product.shop_name || "店铺未知");
  return `<tr>
    <td><div class="table-product">${productImage(product, "thumb")}
      <div>
        ${productTitle(product)}
        <div class="table-meta">${platformTag(product.platform)}<span class="shop-line" title="${shop}">${shop}</span></div>
        <div class="table-meta muted small">${collectionBadge(product)}${discoverySource(product)}<span>采集 ${number(product.capture_count)} 次</span></div>
        ${product.note ? `<span class="cell-detail product-row-note" title="${escapeHtml(product.note)}">备注 · ${escapeHtml(product.note)}</span>` : ""}
      </div>
    </div></td>
    <td>${productCategory(product)}${rankBadge(product)}
      <span class="cell-detail" title="巴西利亚时间">${escapeHtml(listingLabel(product))}</span></td>
    <td>${productPrice(product)}${salesButton(product)}</td>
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
  if (currentPage === "products") observeImages(byId(showCards ? "product-cards" : "product-rows"));
  document.querySelectorAll("[data-view]").forEach(button => {
    button.setAttribute("aria-pressed", String(button.dataset.view === products.view));
  });
}

function focusFirstProduct() {
  const cards = products.view === "cards";
  const list = byId(cards ? "product-cards" : "product-table");
  if (!cards) list.scrollTop = 0;
  const first = list.querySelector(cards ? ".product-card" : "tbody tr");
  if (!first) return;
  first.tabIndex = -1;
  first.focus({ preventScroll: true });
  const header = document.querySelector(".workspace-bar");
  const offset = getComputedStyle(header).position === "sticky" ? header.getBoundingClientRect().height : 0;
  const top = window.scrollY + byId("products").querySelector(".results-toolbar").getBoundingClientRect().top - offset - 10;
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
  if (prefix === "product") {
    byId("page-jump").hidden = pages <= 1;
    byId("jump-page").max = pages;
    byId("jump-page").value = data.page;
    byId("jump-total").textContent = `/ ${number(pages)}`;
    byId("jump-prev").disabled = data.page <= 1;
    byId("jump-next").disabled = data.page >= pages;
  }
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
  if (!reuseFacets || facetKey !== products.facetKey) {
    products.facetController?.abort();
    products.facetController = null;
    products.facetKey = "";
    products.listingGroups = null;
    products.facetFilter = null;
    renderListingPeriods();
  }
  params.set("include_facets", "false");
  try {
    const data = await api("/api/products?" + params, { signal: controller.signal });
    if (request !== products.request) return;
    if (products.page !== data.page) byId("product-table").scrollTop = 0;
    products.page = data.page;
    products.pages = updatePager("product", data);
    products.items = data.items;
    const boards = byId("bsr-options");
    const selectedPlatform = byId("platform").value;
    boards.replaceChildren(...(data.boards || []).map(b => new Option("BSR · " + b.label, "amazon_bsr:" + b.board)));
    boards.hidden = !boards.children.length;
    byId("platform").value = selectedPlatform;
    byId("bsr-order").hidden = !selectedPlatform.startsWith("amazon_bsr:");
    products.metric = params.get("sales_metric");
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
    if (facetKey !== products.facetKey) loadProductFacets(filter, facetKey);
  } catch (error) {
    if (request !== products.request) return;
    byId("product-total").textContent = "读取失败";
    products.items = [];
    renderProducts();
    byId("product-pager").hidden = true;
    byId("page-jump").hidden = true;
    byId("product-empty").hidden = false;
    byId("product-empty").innerHTML = emptyState(error.message, "可以点击页面右上角重新读取。");
  }
}

async function loadProductFacets(filter, key) {
  const controller = new AbortController();
  products.facetController = controller;
  products.facetKey = key;
  products.facetFilter = new URLSearchParams(filter);
  filter.set("facets_only", "true");
  const withMonths = !byId("listing-periods").hidden;
  filter.set("include_listing_months", String(withMonths));
  try {
    const data = await api("/api/products?" + filter, { signal: controller.signal });
    if (products.facetController !== controller) return;
    products.categoryGroups = data.category_groups;
    const category = byId("category");
    fillCategorySelect(category, category.value, data.category_counts);
    if (withMonths) products.listingGroups = data.listing_months;
    renderListingPeriods();
  } catch (error) {
    if (controller.signal.aborted) return;
    products.facetKey = "";
    if (withMonths) byId("listing-period-options").textContent = "无法读取上架时间，请重新展开或刷新";
    toast("筛选统计读取失败，可刷新重试。");
  }
}

async function toggleFavorite(button, product) {
  button.disabled = true;
  try {
    const selected = !product.is_favorite;
    await api("/api/products/" + product.id, jsonOptions("PATCH", { is_favorite: selected }));
    if (currentPage !== "products") return;
    const current = products.items.find(item => item.id === product.id);
    if (!current) return;
    current.is_favorite = selected;
    if (!selected && byId("favorite").value === "1") {
      await loadProducts(products.page);
      return;
    }
    // Preserve the grid, scroll position, focus and already decoded images.
    const star = document.querySelector(`[data-product="${product.id}"][data-product-action="favorite"]`);
    if (star) {
      star.textContent = selected ? "★" : "☆";
      star.title = selected ? "取消收藏" : "收藏商品";
      star.setAttribute("aria-label", star.title);
      star.setAttribute("aria-pressed", String(selected));
    }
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

let salesRequest = 0;
function salesTrend(rows, monthly) {
  const points = [...new Map(rows.map(row => [row.at.slice(0,10),row])).values()];
  if (points.length < 2) return "";
  const start = points[0], end = points.at(-1);
  const time = r => Date.parse(r.at.slice(0,10));
  const x = r => 26 + 508*(time(r)-time(start))/(time(end)-time(start));
  const max = Math.max(1,...rows.map(r=>r.value));
  const y = r => 104-88*r.value/max;
  const dots = rows.map(r=>`<circle cx="${x(r)}" cy="${y(r)}" r="4" fill="${r.estimated ? '#bf690e':'var(--accent)'}"><title>${r.at.slice(0,10)} · ${number(r.value)}</title></circle>`).join("");
  let label = "增长率不可比";
  if (start.value && ![start,end].some(r=>r.estimated)) {
    const rate = 100*(end.value-start.value)/start.value;
    label = `首末增长 ${rate>0?"+":""}${rate.toFixed(1)}%`;
  }
  const base = points.slice(0,-1).reverse().find(r=>time(end)-time(r)>=7*86400000);
  const hot = monthly && base && time(end)-time(base)<=14*86400000 &&
    ![base,end].some(r=>r.estimated) && base.value>0 &&
    end.value>=50 && end.value>=base.value*1.5 && end.value-base.value>=20;
  return `<p><b>${label}</b> · ${points.length} 个采样日${hot?" · <strong>爆款候选</strong>":""}</p>
    <svg viewBox="0 0 560 134" width="100%" role="img" aria-label="销量采样趋势">
    <path stroke="#cedbdf" d="M26 104H534"/>${dots}
    <g font-size="12" fill="currentColor"><text x="20" y="127">${start.at.slice(0,10)}</text>
    <text x="540" y="127" text-anchor="end">${end.at.slice(0,10)}</text></g></svg>
    ${monthly?'<p class="muted small">爆款候选按末次月销 ≥ 50，较 7–14 天前最近一次有效对照增加 ≥ 20 件且增长 ≥ 50% 标记。仅供筛选。</p>':""}`;
}


async function showSalesHistory(product) {
  const dialog = byId("sales-history"), body = byId("sales-body"), controls = byId("sales-switch");
  const request = ++salesRequest;
  byId("sales-name").textContent = product.title;
  controls.hidden = true;
  body.textContent = "正在读取销量记录…";
  dialog.showModal();
  try {
    const data = await api(`/api/products/${product.id}/sales-history`);
    if (request !== salesRequest || !dialog.open) return;
    const draw = metric => {
      for (const button of controls.querySelectorAll("button")) {
        button.setAttribute("aria-pressed", String(button.dataset.series === metric));
      }
      const monthly = metric === "monthly", rows = data[metric];
      const hint = monthly ? "近月销量为滚动值，各次记录不能相加。" : "变化为两次采集间累计计数的差值，不能当作单日销量。";
      if (!rows.length) {
        body.innerHTML = '<p>尚未读到这个字段。下次采集到可用数据后会自动记录。</p>';
        return;
      }
      const trend = salesTrend(rows, monthly);
      const max = Math.max(1, ...rows.map(row=>row.value));
      const values = rows.map((row,i)=>{
        const prev = rows[i-1];
        const diff = !prev || prev.estimated !== row.estimated ? "—" :
          (row.value > prev.value ? "+" : "") + number(row.value - prev.value);
        const kind = row.estimated ? "估算档位" : "数值";
        return `<tr><td>${escapeHtml(localTimestamp(row.at,priceDateTime))}</td>
          <td><div class="sales-value"><span style="width:${100*row.value/max}%"></span><b>${number(row.value)}</b></div></td>
          <td>${diff}</td><td>${kind}${row.legacy ? " · 旧记录" : ""}</td></tr>`;
      });
      body.innerHTML = `${trend}<p>${rows.length===1 ? "仅有一次记录，再次采集同一商品后可对比。" : hint}</p>
        <div class="table-wrap"><table><thead><tr><th>采集时间</th><th>${monthly?"近月":"累计"}销量</th><th>较上次</th><th>口径</th></tr></thead>
        <tbody>${values.reverse().join("")}</tbody></table></div>`;
    };
    controls.hidden = false;
    controls.onclick = event => {
      const metric = event.target.closest("button")?.dataset.series;
      if (metric) draw(metric);
    };
    draw(data.historical.length || !data.monthly.length ? "historical" : "monthly");
  } catch (error) {
    if (request === salesRequest) body.textContent = error.message;
  }
}

async function showPriceHistory(product) {
  const dialog = byId("price-history");
  const request = ++priceHistoryRequest;
  const amazon = product.platform === "amazon_br";
  byId("price-history-title").textContent = amazon ? "月购与价格记录" : "价格记录";
  byId("amazon-history").hidden = true;
  byId("price-history-product").textContent = product.title;
  byId("price-history-latest").textContent = "正在读取价格记录…";
  for (const id of ["price-history-chart", "price-monthly", "price-events", "price-history-empty"]) byId(id).hidden = true;
  byId("price-events").open = false;
  dialog.showModal();
  try {
    const data = await api(`/api/products/${product.id}/price-history`);
    if (request !== priceHistoryRequest || !dialog.open) return;
    if (amazon) {
      byId("amazon-history-rows").innerHTML = (data.badges || []).map(row =>
        `<tr><td>${escapeHtml(row.observed_day)}</td><td>${number(row.threshold)}+</td></tr>`
      ).join("") || '<tr><td colspan="2">尚未采集到公开月购档位</td></tr>';
      byId("amazon-history").hidden = false;
    }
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
  if (category && !products.categoryGroups.length) {
    toast("品类仍在读取，请稍后重试");
    return;
  }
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

const reviewPicker = { page: 1, q: "", request: 0, controller: null };

async function loadReviewPicker(page = reviewPicker.page) {
  const request = ++reviewPicker.request;
  reviewPicker.controller?.abort();
  const controller = new AbortController();
  reviewPicker.controller = controller;
  const results = byId("review-product-results");
  const pager = byId("review-product-pages");
  pager.hidden = true;
  results.innerHTML = '<p class="muted" role="status">正在读取商品…</p>';
  try {
    const data = await api("/api/review-products?" + new URLSearchParams({ page, q: reviewPicker.q }), { signal: controller.signal });
    if (request !== reviewPicker.request || reviews.scope || currentPage !== "reviews") return;
    reviewPicker.page = data.page;
    results.innerHTML = data.items.length ? data.items.map((product, index) => `
      <a class="panel review-product-card" title="${escapeHtml(product.title)}" href="?page=reviews&product=${product.id}" data-route>
        ${productImage(product, "", null, index < 4)}
        <div class="card-content">
          <strong lang="pt-BR" class="product-title">${escapeHtml(product.title)}</strong>
          <span class="card-meta">${platformTag(product.platform)}<span>${number(product.local_review_count)} 条评论</span></span>
        </div>
      </a>`).join("") : '<p class="muted">没有找到商品。</p>';
    observeImages(results);
    pager.hidden = data.pages < 2;
    byId("review-product-page").textContent = `${data.page} / ${data.pages}`;
    byId("review-product-prev").disabled = data.page <= 1;
    byId("review-product-next").disabled = data.page >= data.pages;
  } catch (error) {
    if (request === reviewPicker.request) results.textContent = error.message;
  }
}

byId("review-product-search").addEventListener("submit", event => {
  event.preventDefault();
  reviewPicker.q = byId("review-product-query").value.trim();
  loadReviewPicker(1);
});
function changePickerPage(offset) {
  loadReviewPicker(reviewPicker.page + offset);
  window.scrollTo(0, 0);
}

byId("review-product-prev").addEventListener("click", () => changePickerPage(-1));
byId("review-product-next").addEventListener("click", () => changePickerPage(1));

function resetReviewScope(scope) {
  if (scope === reviews.scope) return;
  ++reviewPicker.request;
  reviewPicker.controller?.abort();
  ++reviews.request;
  reviews.scope = scope;
  reviews.page = 1;
  reviews.pages = 1;
  byId("review-filter").reset();
  reviews.keyword = null;
  renderReviewKeywordSelection();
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
  const allReviews = '<a class="btn secondary small" href="?page=reviews" data-route>返回商品列表</a>';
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
  params.set("product_id", reviews.scope);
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
  </article>`;
}

async function loadReviews(page = 1) {
  if (!reviews.scope || !byId("review-filter").reportValidity()) return;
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
        : "可清空筛选，或前往原商品查看评论。");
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
  } catch (failure) {
    error.textContent = failure.message;
    error.hidden = false;
  } finally {
    setDialogBusy(dialog, false);
  }
}

let helperTimer;
function checkHelper() {
  clearTimeout(helperTimer);
  helperTimer = setTimeout(()=>{
    byId("helper-state").textContent="当前页面未连接助手。安装后请刷新此页。";
    byId("helper-state").dataset.ok="false";
    byId("helper-setup").hidden=false;
    byId("helper-progress").hidden=true;
  },1000);
  window.dispatchEvent(new Event("leida-assistant-check"));
}
window.addEventListener("leida-assistant-status", event=>{
  if (currentPage!=="sources") return;
  let s;
  try { s=JSON.parse(event.detail); } catch { return; }
  if (!s || !/^\d+\.\d+\.\d+$/.test(s.version)) return;
  clearTimeout(helperTimer);
  const ok=byId("app-version").textContent==="v"+s.version;
  const state=byId("helper-state"), progress=byId("helper-progress");
  state.textContent="助手已连接 · v"+s.version+(ok?"":" · 版本不一致，请重新加载助手");
  state.dataset.ok=String(ok);
  byId("helper-setup").hidden=ok;
  progress.hidden=false;
  const stamp=ms=>new Date(ms).toLocaleString("zh-CN",{hour12:false});
  progress.textContent=["Shopee 自动复查",s.days?s.days+" 天周期":"",s.enabled?"已开启":s.days?"已暂停":"未开启",
    s.note==="已暂停"?"":s.note,s.days?"已处理 "+number(s.index)+" 页，回报 "+number(s.checked)+" 条次":"",
    s.lastAt?"最近回报 "+stamp(s.lastAt):"",s.enabled && s.until>Date.now()?"下轮 "+stamp(s.until):"",
    s.enabled?"":"在 Chrome 工具栏点击 Leida 助手开启或继续"].filter(Boolean).join(" · ");
});
byId("check-helper").onclick=checkHelper;
async function copySetup(value) {
  if (!value) return toast("目录暂不可用，请刷新页面");
  try { await navigator.clipboard.writeText(value); toast("已复制"); }
  catch { toast("请手动复制 "+value); }
}
byId("copy-helper").onclick=()=>copySetup(byId("helper-dir").textContent);
byId("copy-extensions").onclick=()=>copySetup("chrome://extensions");

async function loadCaptureStatus() {
  checkHelper();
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
    locationsRequest = null;
  } catch (error) {
    state.textContent = "导入失败 · " + error.message;
  } finally {
    input.disabled = false;
    input.value = "";
  }
}

async function showReviews() {
  const id = reviews.scope;
  byId("review-picker").hidden = Boolean(id);
  byId("review-workflow").hidden = !id;
  byId("review-workspace").hidden = !id;
  if (!id) {
    reviewTools?.show(null);
    return loadReviewPicker();
  }
  loadReviewProduct();
  loadReviews(reviews.page);
  try {
    if (!reviewTools) ({ reviewTools } = await import("./review_tools.js?v=0.10.38"));
    if (currentPage === "reviews" && id === reviews.scope) reviewTools.show(id);
  } catch {
    byId("review-translation-status").textContent = "评论工具加载失败，请刷新页面";
    toast("评论工具加载失败，请刷新页面");
  }
}

let profitProduct;
const pageLoaders = {
  profit: async () => {
    const { mount } = await import("./profit.js?v=0.10.38");
    mount(byId("profit"), profitProduct);
    profitProduct = null;
  },
  dashboard: () => Promise.all([loadStats(), loadAnalytics()]),
  products: () => {
    if (!byId("product-advanced").hidden) loadLocations();
    return loadProducts(products.page);
  },
  reviews: showReviews,
  tasks: loadTasks,
  sources: loadCaptureStatus,
  logs: loadLogs
};

let batchReturn = null;
let batchTimer;
let lastRoute = location.href;
function toggleBatch(show) {
  clearTimeout(batchTimer);
  if (show) {
    byId("batch-back").textContent = "← 返回" + (titles[batchReturn?.page] || "选品雷达");
    batchTimer = setTimeout(() => {
      byId("batch-help").textContent = "请打开顶部「采集助手」检查连接和安装目录，重新加载助手后刷新本页。";
    }, 2500);
  }
  window.dispatchEvent(new Event(show ? "leida-batch-show" : "leida-batch-hide"));
}
window.addEventListener("leida-batch-ready", () => {
  clearTimeout(batchTimer);
  byId("batch-help").hidden = true;
});
window.addEventListener("leida-batch-open", () => {
  if (currentPage !== "batch") navigate("?page=batch");
});
byId("batch-back").onclick = () => {
  if (history.state?.fromLeida && batchReturn) history.back();
  else { batchReturn = null; navigate("?page=products"); }
};

function renderRoute({ focus = false } = {}) {
  const previous = currentPage;
  const params = new URLSearchParams(location.search);
  const requested = params.get("page");
  currentPage = Object.hasOwn(titles, requested) ? requested : "dashboard";
  if (currentPage === "batch" && previous !== "batch") {
    batchReturn = lastRoute === location.href ? null : { page: previous, url: lastRoute, y: scrollY };
  }
  const restore = previous === "batch" && currentPage === "products" &&
    batchReturn?.page === "products" && batchReturn.url === location.href && products.items.length > 0;
  lastRoute = location.href;
  if (currentPage === "products" && !restore) applyProductEntry(params);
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
  const ownSearch = currentPage === "batch" || currentPage === "products" || currentPage === "reviews";
  byId("page-header").classList.toggle("visually-hidden", ownSearch);
  byId("workspace-search").hidden = ownSearch;
  document.title = titles[currentPage] + " · Leida";
  byId("refresh-page").hidden = !pageLoaders[currentPage];
  updateSubtitle();
  thumbnails?.disconnect();
  if (currentPage !== "reviews") {
    reviewTools?.show(null);
    ++reviewPicker.request;
    reviewPicker.controller?.abort();
    ++reviews.request;
  }
  if (currentPage !== "products" && currentPage !== "batch") {
    ++products.request;
    products.controller?.abort();
    products.facetController?.abort();
  }
  if (currentPage === "batch" || previous === "batch") toggleBatch(currentPage === "batch");
  if (restore) {
    observeImages(byId(products.view === "cards" ? "product-cards" : "product-rows"));
    window.scrollTo(0, batchReturn.y);
    return;
  }
  const loading = pageLoaders[currentPage]?.();
  if (focus) {
    title.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
  return loading;
}

function setDisclosure(button, expanded) {
  if (expanded && button.closest(".filter-disclosures")) {
    for (const sibling of button.parentElement.querySelectorAll('[aria-expanded="true"]')) {
      if (sibling !== button) setDisclosure(sibling, false);
    }
  }
  button.setAttribute("aria-expanded", String(expanded));
  const panel = button.dataset.disclosure;
  byId(panel).hidden = !expanded;
  if (expanded && panel === "product-advanced") loadLocations();
  if (expanded && panel === "listing-periods") {
    renderListingPeriods();
    if (!products.listingGroups && products.facetFilter) {
      products.facetController?.abort();
      loadProductFacets(products.facetFilter, products.facetKey);
    }
  }
}

function navigate(href) {
  const url = new URL(href, location.href);
  if (currentPage === "batch" && url.search === "?page=products" && batchReturn?.page === "products") {
    return byId("batch-back").click();
  }
  if (location.href !== url.href) {
    lastRoute = location.href;
    history.pushState(url.search === "?page=batch" ? { fromLeida: true } : null, "", url.href);
  }
  renderRoute({ focus: true });
}

document.addEventListener("click", event => {
  const link = event.target.closest("a[data-route]");
  if (link && !event.defaultPrevented && event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    if (link.hasAttribute("data-discovery")) products.entry = null;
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
  else if (productAction === "profit") { profitProduct = product; navigate("?page=profit"); }
  else if (productAction === "sales") showSalesHistory(product);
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
    const field = currentPage === "products" ? byId("q") :
      currentPage === "reviews" ? byId(reviews.scope ? "review-q" : "review-product-query") : byId("workspace-query");
    field.focus();
    field.select();
  }
});
byId("refresh-page").addEventListener("click", () => {
  loadService();
  if (currentPage === "products") locationsRequest = null;
  pageLoaders[currentPage]?.();
});
byId("product-filter").addEventListener("submit", event => {
  event.preventDefault();
  products.listingPeriods = new Set(products.pendingPeriods);
  if (!byId("listing-periods").hidden) {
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
byId("page-jump").addEventListener("submit", event => {
  event.preventDefault();
  const page = byId("jump-page").valueAsNumber;
  if (Number.isInteger(page) && page !== products.page) loadProducts(page, { reuseFacets: true });
});
byId("jump-page").addEventListener("focus", event => event.target.select());
byId("product-page-size").addEventListener("change", event => {
  products.pageSize = Number(event.target.value);
  try { localStorage.setItem("latam-product-page-size", event.target.value); } catch { /* Keep the in-memory setting. */ }
  loadProducts(1, { reuseFacets: true });
});
byId("sort-by").addEventListener("change", () => loadProducts(1, { reuseFacets: true }));
for (const [direction, offset] of [["prev", -1], ["next", 1]]) {
  byId("product-" + direction).addEventListener("click", () => loadProducts(products.page + offset, { focusFirst: true, reuseFacets: true }));
  byId("jump-" + direction).addEventListener("click", () => loadProducts(products.page + offset, { reuseFacets: true }));
  byId("review-" + direction).addEventListener("click", async () => {
    await loadReviews(reviews.page + offset);
    if (currentPage === "reviews" && reviews.scope) byId("review-list-title").scrollIntoView({ block: "start" });
  });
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
renderRoute();
