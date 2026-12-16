"use strict";

const embedded = window !== window.top;
const dashboardOrigin = "http://127.0.0.1:8765";
if (embedded && (window.parent !== window.top || location.ancestorOrigins[0] !== dashboardOrigin || location.search)) {
  document.body.replaceChildren();
  throw new Error("仅支持 Leida 本地平台");
}
let panelActive = true;
let pendingRender = false;
if (embedded) document.body.classList.add("integrated");
const core = globalThis.LatAmQueue;
const keywordGroups = globalThis.LatAmShopeeKeywords;
const taskId = new URLSearchParams(location.search).get("current") || "";
const currentMode = /^[a-f0-9-]{36}$/i.test(taskId);
const STATE_KEY = currentMode ? core.CURRENT_TASK_PREFIX + taskId : "latamShopeeQueueV1";
const stateStore = currentMode ? chrome.storage.session : chrome.storage.local;
const WORKER_KEY = "latamShopeeQueueTab";
const CONTROL_KEY = "leidaControl:" + STATE_KEY;
const LOCK = "latam-shopee-queue";
const LOCAL_SYSTEM = "http://127.0.0.1:8765/api/system";
const ENTRY_LABELS = { queued: "等待", running: "采集中", paused: "已暂停", done: "已结束" };
const el = (id) => document.getElementById(id);
const setText = (id, text) => { el(id).textContent = text; };
const number = new Intl.NumberFormat("zh-CN");

let state = { status: "idle", message: "", entries: [], currentKey: "", pageLimit: 4, includeChildren: true, needsReview: false };
let controller = null;
let choices = [];
let editing = false;
let discovering = false;
let openLists = [];
let scanId = 0;
let scannedLists = false;
let source = "opened";

const tabs = [...document.querySelectorAll("#source-tabs button")];
function switchSource(tab) {
  source = tab.getAttribute("aria-controls");
  const isAmazon = ["amazon","bsr"].includes(source);
  el("listing-views").hidden = isAmazon;
  el("source-home").href = isAmazon ? "https://www.amazon.com.br/" : core.HOME;
  el("source-home").textContent = isAmazon ? "打开 Amazon 巴西站 ↗" : "打开 Shopee 巴西站 ↗";
  if (source === "bsr") {
    el("source-home").href = "https://www.amazon.com.br/gp/bestsellers";
    el("source-home").textContent = "打开巴西畅销榜 ↗";
  }
  for (const button of tabs) {
    const active = button === tab;
    button.setAttribute("aria-selected", String(active));
    button.tabIndex = active ? 0 : -1;
    el(button.getAttribute("aria-controls")).hidden = !active;
  }
  setText("edit-feedback", "");
  render();
}
tabs.forEach((tab, index) => {
  tab.onclick = () => switchSource(tab);
  tab.onkeydown = event => {
    const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: tabs.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const target = tabs[(next + tabs.length) % tabs.length];
    target.focus();
    switchSource(target);
  };
});

function renderCategories() {
  const roots = new Map();
  for (const [index, entry] of choices.entries()) {
    let level = roots;
    let node;
    for (const id of entry.scope.slice("category:".length).split(".")) {
      if (!level.has(id)) level.set(id, { name: "分类 " + id, children: new Map(), indices: [] });
      node = level.get(id);
      level = node.children;
    }
    // Keep distinct sort and price variants selectable under their category.
    node.name = entry.label;
    node.indices.push(index);
  }
  function draw(level, parent) {
    const sorted = [...level.values()].sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
    for (const node of sorted) {
      let content = parent;
      if (node.children.size) {
        const group = document.createElement("details");
        const summary = document.createElement("summary");
        const toggle = document.createElement("button");
        toggle.type = "button";
        toggle.dataset.edit = "";
        toggle.className = "quiet";
        summary.append(node.name, " · " + node.children.size + " 个子类", toggle);
        content = document.createElement("div");
        content.className = "branch";
        group.append(summary, content);
        parent.append(group);
        toggle.onclick = event => {
          event.preventDefault();
          const check = Boolean(content.querySelector("input:not(:checked)"));
          for (const box of content.querySelectorAll("input")) box.checked = check;
          updateGroups();
          render();
        };
      }
      for (const index of node.indices) {
        const label = document.createElement("label");
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.checked = true;
        checkbox.value = String(index);
        label.append(checkbox, node.children.size ? "本级 · " + node.name : node.name);
        label.title = choices[index].url;
        content.append(label);
      }
      draw(node.children, content);
    }
  }
  const rows = document.createDocumentFragment();
  draw(roots, rows);
  el("category-choices").replaceChildren(rows);
  updateGroups();
}

function updateGroups() {
  for (const group of el("category-choices").querySelectorAll("details")) {
    const total = group.querySelectorAll("input").length;
    const count = group.querySelectorAll("input:checked").length;
    const action = count === total ? "取消整组" : "全选整组";
    group.querySelector("summary button").textContent = `${action} ${count}/${total}`;
  }
}

function checkedCategories() {
  return [...el("category-choices").querySelectorAll("input:checked")].map(input => choices[Number(input.value)]);
}

async function scanLists() {
  if (currentMode) return;
  if (!panelActive) return;
  const id = ++scanId;
  try {
    const tabs = await chrome.tabs.query({ url: ["https://shopee.com.br/*", "https://www.shopee.com.br/*"] });
    if (id !== scanId) return;
    const lists = core.discoveryEntries(tabs.map(tab => core.listingEntry(tab.url)), "original");
    if (scannedLists && lists.length === openLists.length &&
        lists.every((entry, i) => entry.key === openLists[i].key && entry.label === openLists[i].label)) return;
    scannedLists = true;
    openLists = lists;
    el("open-names").replaceChildren(...openLists.map(entry => {
      const label = document.createElement("span");
      label.textContent = entry.label;
      label.title = entry.url;
      return label;
    }));
    setText("open-count", `识别到 ${openLists.length} 个不同列表 · 从首页开始`);
  } catch {
    if (id !== scanId) return;
    scannedLists = false;
    openLists = [];
    setText("open-count", "读取失败，请重新打开队列。");
  }
  render();
}

async function load() {
  const data = await stateStore.get(STATE_KEY);
  if (data[STATE_KEY]) state = data[STATE_KEY];
  // Legacy BSR runs saved comma-separated ASINs and could mark a lazy tail as complete.
  if (!currentMode && state.status !== "running") {
    for (const entry of state.entries) {
      if (entry.kind !== "bsr" || !entry.pages.length || entry.pages[0].startsWith("bsr:")) continue;
      const sizes = entry.pages.map(page=>page.split(",").length);
      if (sizes.length === 2 && sizes[0] === 50 && [30,38,46].includes(sizes[1])) {
        entry.pages.pop();
        entry.saved = Math.max(0,entry.saved-sizes[1]);
        entry.status = "queued";
        entry.message = "旧版末页未确认完整，继续时从第 2 页补采";
        if (state.status === "done") state.status = "idle";
        if (state.status !== "paused") state.message = entry.message;
      }
      entry.pages = entry.pages.map((_,i)=>"bsr:"+(i+1));
    }
  }
}

function hasPending() {
  return state.entries.some((entry) => entry.status !== "done");
}

function pageLimit(value) {
  return Math.max(1, Math.min(50, Math.trunc(Number(value)) || 4));
}

function render() {
  if (!panelActive) { pendingRender = true; return; }
  pendingRender = false;
  const running = state.status === "running" || controller !== null;
  const locked = running || editing;
  const current = state.entries.find((entry) => entry.key === state.currentKey);
  let done = 0, saved = 0, added = 0, skipped = 0;
  for (const entry of state.entries) {
    if (entry.status === "done") done++;
    saved += entry.saved || 0;
    added += entry.added || 0;
    skipped += entry.skipped || 0;
  }
  for (const input of document.querySelectorAll("[data-edit],#category-choices input")) input.disabled = locked;
  el("discover").disabled = locked || discovering;
  const selected = checkedCategories();
  el("add-categories").disabled = locked || !selected.length;
  el("toggle-all").hidden = !choices.length;
  el("toggle-all").textContent = selected.length === choices.length ? "取消全选" : "全选";
  el("open-lists").hidden = !hasPending() || !openLists.length;
  const available = source === "opened" ? openLists.length : source === "categories" && selected.length;
  if (choices.length) setText("discovery-feedback", `已选 ${selected.length} / ${choices.length} 个分类`);
  el("complete-sorts").disabled = locked || !state.entries.some(item => !item.site);
  el("complete-sorts").hidden = ["amazon","bsr"].includes(source);
  el("include-children").closest("label").hidden = ["amazon","bsr"].includes(source);
  el("clear-done").disabled = locked || done === 0;
  el("requeue-done").disabled = locked || done === 0;
  el("start").disabled = locked || discovering || (!hasPending() && !available);
  el("start").textContent = state.status === "paused" ? "继续采集" : "一键开始";
  if (!hasPending() && !currentMode) {
    if (source === "categories" && selected.length) el("start").textContent = `采集勾选的 ${selected.length} 个分类`;
    else if (source === "opened" && openLists.length) el("start").textContent = `采集已打开的 ${openLists.length} 个列表`;
  }
  el("return-worker").hidden = currentMode || !current || state.status !== "paused";
  el("return-worker").disabled = locked;
  const stopping = controller?.signal.aborted || (!controller && editing);
  el("pause").disabled = !running || stopping;
  el("stop").disabled = stopping || (!running && state.status !== "paused" && !state.needsReview);
  if (state.status === "stopped" && !running && hasPending()) el("start").textContent = "重新开始";
  el("show-worker").disabled = currentMode ? !state.entries.length : !current && !state.entries.some((entry) => entry.pages.length);
  if (document.activeElement !== el("page-limit")) el("page-limit").value = state.pageLimit;
  el("include-children").checked = state.includeChildren;
  setText("queue-stats", `已结束 ${done}/${state.entries.length} 个入口 · 入库 ${number.format(saved)} 条次 · 新增 ${number.format(added)} 件 · 跳过 ${number.format(skipped)} 条次`);
  el("queue-status").dataset.status = state.status;
  el("completion").max = state.entries.length || 1;
  el("completion").value = done;
  el("completion").hidden = currentMode || !state.entries.length;
  const message = running && current ? `${current.label} · ${current.message}` : state.message;
  const hint = {
    opened: openLists.length ? "同一列表的不同分页只采一次。" : "请先打开 Shopee 分类页或搜索结果页。",
    categories: selected.length ? "按所选排序采集勾选的分类。" : "读取分类后，展开大类勾选需要的子类。",
    bsr: "选择畅销榜加入队列，或添加浏览器中已打开的分类榜单。",
    amazon: "添加 Amazon 关键词或公开商品页面后开始采集。",
    keywords: "先将关键词或链接添加到队列。"
  }[source];
  let statusText = message || "已加入队列，点击开始采集。";
  if (currentMode) statusText = message || "等待当前列表加载。";
  else if (!hasPending()) statusText = state.status === "done" ? "队列已完成。可重采已结束的入口。" : hint;
  if (state.needsReview && !running && !currentMode) {
    statusText += " 如需结束，点「停止队列」或直接移除入口。";
  }
  if (controller?.signal.aborted) statusText = controller.signal.reason === "stop" ? "正在停止…" : "正在暂停…";
  setText("queue-status", statusText);

  renderEntries();
}

let selectionAnchor = null;

function selectedKeys() {
  return new Set([...el("entries").querySelectorAll("input[data-select-entry]:checked:enabled")]
    .map(box => box.dataset.selectEntry));
}

function updateSelection(locked = false) {
  const all = el("select-visible");
  const count = locked === true ? 0 : selectedKeys().size;
  const total = locked === true ? 0 : el("entries").querySelectorAll("input[data-select-entry]:enabled").length;
  all.disabled = !total;
  all.indeterminate = count > 0 && count < total;
  all.checked = total > 0 && count === total;
  el("remove-selected").disabled = !count;
  setText("remove-selected", count ? `批量移除（${count}）` : "批量移除");
}

// Reuse unchanged rows during progress updates, including their checkbox and focus.
let rowCache = new Map();
function renderEntries() {
  const locked = state.status === "running" || controller !== null || editing;
  const selected = locked ? null : selectedKeys();
  const query = el("find-entry").value.trim().toLowerCase();
  const filter = el("entry-filter").value;
  const rows = [];
  const nextCache = new Map();
  for (const entry of state.entries) {
    if (filter && entry.status !== filter) continue;
    if (query && ![entry.label, entry.url].some(value => value.toLowerCase().includes(query))) continue;

    const cached = rowCache.get(entry.key);
    if (cached && cached.locked === locked &&
        cached.status === entry.status && cached.message === entry.message && cached.pages === entry.pages.length &&
        cached.saved === entry.saved && cached.added === entry.added && cached.skipped === entry.skipped &&
        cached.label === entry.label && cached.url === entry.url && cached.refresh === entry.refreshProducts) {
      rows.push(cached.row);
      nextCache.set(entry.key, cached);
      continue;
    }
    const row = document.createElement("tr");
    nextCache.set(entry.key, { row, locked, status: entry.status, message: entry.message,
      pages: entry.pages.length, saved: entry.saved, added: entry.added, skipped: entry.skipped,
      label: entry.label, url: entry.url, refresh: entry.refreshProducts });
    row.dataset.key = entry.key;
    row.dataset.state = entry.status;
    const listing = row.insertCell();
    const tag = document.createElement("span");
    tag.className = "entry-kind";
    const kind = entry.kind === "category" ? "分类" : "搜索";
    const sortBy = new URL(entry.url).searchParams.get("sortBy");
    const sort = " · " + ({ ctime: "最新", sales: "热销", price: "价格" }[sortBy] || (sortBy ? "原排序" : "热门"));
    tag.textContent = entry.site === "amazon_br" ? "Amazon · " + (entry.kind === "asin" ? "商品" : entry.kind === "bsr" ? "BSR" : "搜索") :
      kind + sort + (entry.refreshProducts ? " · 更新销量" : "");
    const link = document.createElement("a");
    link.href = entry.url;
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = entry.label;

    if (!currentMode) {
      const box = document.createElement("input");
      box.type = "checkbox";
      box.dataset.selectEntry = entry.key;
      box.disabled = locked;
      box.checked = !box.disabled && selected.has(entry.key);
      box.setAttribute("aria-label", `选择 ${entry.label} ${tag.textContent}`);
      box.title = "按住 Shift 点击另一项，可连续勾选或取消";

      listing.append(box);
    }
    listing.append(tag, link);
    const status = row.insertCell();
    status.textContent = ENTRY_LABELS[entry.status];
    if (entry.message) {
      const detail = document.createElement("span");
      detail.className = "entry-message";
      detail.textContent = entry.message;
      status.append(detail);
    }
    row.insertCell().textContent = String(entry.pages.length);
    row.insertCell().textContent = number.format(entry.saved);
    row.insertCell().textContent = number.format(entry.added);
    row.insertCell().textContent = number.format(entry.skipped || 0);
    if (!currentMode) {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "quiet";
      remove.textContent = "移除";
      remove.dataset.remove = entry.key;
      remove.setAttribute("aria-label", `移除 ${entry.label}`);
      remove.disabled = locked;
      const actions = row.insertCell();
      if (entry.status === "done") {
        const retry = document.createElement("button");
        retry.type = "button";
        retry.className = "quiet";
        retry.textContent = "重采";
        retry.dataset.retry = entry.key;
        retry.disabled = locked;
        retry.title = "将此入口放到队尾，开始后更新销量和价格";
        actions.append(retry);
      }
      actions.append(remove);
    }
    rows.push(row);
  }
  el("reset-filter").hidden = !filter && !query;
  setText("match-count", filter || query ? `匹配 ${rows.length} 个入口，筛选仅影响显示` : "");
  if (!rows.length) {
    const row = document.createElement("tr");
    const cell = row.insertCell();
    cell.colSpan = currentMode ? 6 : 7;
    cell.className = "empty";
    cell.textContent = state.entries.length ? "没有匹配的采集入口" : "队列为空";
    rows.push(row);
  }
  rowCache = nextCache;
  const body = el("entries");
  // Replace changed rows in place when the order is unchanged.
  let cursor = body.firstElementChild;
  for (const row of rows) {
    if (row === cursor) cursor = cursor.nextElementSibling;
    else if (cursor && cursor.dataset.key === row.dataset.key) {
      const next = cursor.nextElementSibling;
      cursor.replaceWith(row);
      cursor = next;
    } else body.insertBefore(row, cursor);
  }
  while (cursor) {
    const next = cursor.nextElementSibling;
    cursor.remove();
    cursor = next;
  }
  if (locked) selectionAnchor = null;
  updateSelection(locked);
}

async function save() {
  await stateStore.set({ [STATE_KEY]: state });
  // A completed edit is rendered when the writer releases its lock.
  if (!editing || state.status === "running") render();
}

function markInterrupted() {
  if (state.status !== "running") return;
  const current = state.entries.find((entry) => entry.key === state.currentKey);
  state.status = "paused";
  state.message = "上次采集已中断，可继续当前入口。";
  if (current) {
    current.status = "paused";
    current.message = state.message;
  }
}

async function exclusive(work, silent = false) {
  try {
    await navigator.locks.request(LOCK, { ifAvailable: true }, async (lock) => {
      if (!lock && silent) return;
      if (!lock) return setText(currentMode ? "queue-status" : "edit-feedback", "另一个采集窗口正在运行。请暂停后再开始。");
      editing = true;
      try {
        await load();
        markInterrupted();
        await work();
      } finally {
        editing = false;
        render();
      }
    });
  } catch (error) {
    setText(currentMode ? "queue-status" : "edit-feedback", error?.message || "无法更新采集队列");
  }
}

function addEntries(entries) {
  const existing = new Set(state.entries.map((entry) => core.listingEntry(entry.url)?.key || entry.key));
  let count = 0;
  for (const entry of entries) {
    if (!entry || existing.has(entry.key)) continue;
    existing.add(entry.key);
    state.entries.push(core.queuedEntry(entry));
    count += 1;
  }
  return count;
}

function enqueue(entries, ignored = 0) {
  return exclusive(async () => {
    const count = addEntries(entries);
    if (count && state.status === "done") {
      state.status = "idle";
      state.message = "";
    }
    await save();
    const repeats = entries.length - count;
    setText("edit-feedback", `已添加 ${count} 个入口${repeats ? `，重复 ${repeats} 个` : ""}${ignored ? `，跳过 ${ignored} 个无效链接` : ""}。`);
  });
}

function enqueueDiscovery(entries, ignored = 0) {
  return enqueue(core.discoveryEntries(entries, el("listing-mode").value), ignored);
}

async function messageTab(tabId, type, extra = {}) {
  try {
    return await chrome.tabs.sendMessage(tabId, { type, ...extra }, { frameId: 0 });
  } catch (_) {
    return null;
  }
}

async function discover() {
  discovering = true;
  render();
  try {
    const tabs = await chrome.tabs.query({ url: ["https://shopee.com.br/*", "https://www.shopee.com.br/*"] });
    const replies = await Promise.all(tabs.map((tab) => messageTab(tab.id, "LATAM_QUEUE_CATEGORIES")));
    const found = new Map();
    for (const reply of replies) {
      for (const entry of reply?.entries || []) {
        if (!found.has(entry.key)) found.set(entry.key, entry);
      }
    }
    choices = [...found.values()];
    renderCategories();
    setText("discovery-feedback", choices.length ? `找到 ${choices.length} 个分类链接，默认全部勾选。` : "暂未读到分类。打开或刷新 Shopee 分类页后再试。");
  } catch (_) {
    setText("discovery-feedback", "暂时无法读取已打开的 Shopee 标签页。");
  } finally {
    discovering = false;
    render();
  }
}

function workerKey() {
  return state.entries.find(e => e.key === state.currentKey)?.site === "amazon_br" ? "leidaAmazonBrTab" : WORKER_KEY;
}
async function workerTab() {
  const id = currentMode ? state.sourceTabId : (await chrome.storage.session.get(workerKey()))[workerKey()];
  if (!Number.isInteger(id)) return null;
  try {
    return await chrome.tabs.get(id);
  } catch (_) {
    return null;
  }
}

async function detachWorker() {
  const keys = [core.REFRESH_TARGET_KEY, CONTROL_KEY];
  if (!currentMode) keys.push(WORKER_KEY, "leidaAmazonBrTab");
  await chrome.storage.session.remove(keys);
}

async function setRefreshTarget(entry, tabId, signal) {
  signal?.throwIfAborted();
  let target = null;
  if (entry?.refreshProducts) {
    const owner = embedded ? await chrome.runtime.sendMessage({type:"LEIDA_BATCH_OWNER"}) : await chrome.tabs.getCurrent();
    if (!Number.isInteger(owner?.id)) throw new core.QueuePause("请刷新 Leida 后继续采集。");
    target = { tabId, embedded, ownerTabId: owner.id, listingKey: core.listingEntry(entry.url).key };
  }
  signal?.throwIfAborted();
  await chrome.storage.session.set({ [core.REFRESH_TARGET_KEY]: target });
}

async function openWorker(entry, active, refresh = false, signal) {
  signal?.throwIfAborted();
  if (entry.site) refresh = false;
  const tab = await chrome.tabs.create({ url: refresh ? "about:blank" : entry.url, active });
  signal?.throwIfAborted();
  await chrome.storage.session.set({ [entry.site === "amazon_br" ? "leidaAmazonBrTab" : WORKER_KEY]: tab.id });
  if (refresh) {
    await setRefreshTarget(entry, tab.id, signal);
    signal?.throwIfAborted();
    return chrome.tabs.update(tab.id, { url: entry.url });
  }
  return tab;
}

function sleep(milliseconds, signal, wakeTab) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const wake = (msg,sender) => {
      if (msg?.type==="LEIDA_RECEIPT" && sender.tab?.id===wakeTab) finish();
    };
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      if(wakeTab) chrome.runtime.onMessage.removeListener(wake);
      resolve();
    }
    const abort = () => { reject(signal.reason); finish(); };
    const timer = setTimeout(finish, milliseconds);
    if(wakeTab) chrome.runtime.onMessage.addListener(wake);
    signal.addEventListener("abort", abort, { once: true });
  });
}

async function verifyLocal(signal) {
  try {
    const response = await fetch(LOCAL_SYSTEM, { signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]) });
    if (response.ok) return;
  } catch (_) {}
  signal.throwIfAborted();
  throw new core.QueuePause("本地平台未连接。请打开桌面的「Leida」后继续。");
}

function runIO(signal) {
  let tabId = null;
  let navigatingSince = 0;
  let staleReceipt = "";
  let allowPrepare = false;
  let localChecked = false;

  function listingKey(entry) {
    return core.listingEntry(entry.url)?.key;
  }

  function matchesListing(entry, page) {
    return Boolean(page && page.key === listingKey(entry));
  }

  async function arrive(entry, resuming, needsReview) {
    if (!localChecked) await verifyLocal(signal);
    localChecked = true;
    const worker = await workerTab();
    signal.throwIfAborted();
    core.checkVerification(worker);
    const page = core.listingEntry(worker?.pendingUrl || worker?.url);
    if ((currentMode || resuming) && matchesListing(entry, page)) {
      tabId = worker.id;
      allowPrepare = true;
      navigatingSince = Date.now();
      staleReceipt = "";
      await setRefreshTarget(entry, tabId, signal);
      return;
    }
    if (currentMode) {
      throw new core.QueuePause("原 Shopee 标签页已关闭或切换列表。请回到该列表，或在要采集的标签页重新开始。", true);
    }
    if (needsReview || (worker?.url && !core.publicShopeeUrl(worker.url))) {
      throw new core.QueuePause("请先处理采集页提示，再点「返回当前入口」，确认列表后继续采集。", true);
    }
    if (worker) {
      const snapshot = await messageTab(worker.id, "LATAM_QUEUE_STATUS");
      if (snapshot?.status?.status === "blocked") throw new core.QueuePause(snapshot.status.message, true);
      if (snapshot?.status?.status === "running" && snapshot.status.mode !== "category_page") {
        throw new core.QueuePause("采集页正在运行另一个任务，请暂停该任务后继续。");
      }
      staleReceipt = snapshot?.receipt?.id || "";
      signal.throwIfAborted();
      tabId = worker.id;
      await setRefreshTarget(entry, tabId, signal);
      signal.throwIfAborted();
      await chrome.tabs.update(tabId, { url: entry.url });
    } else {
      signal.throwIfAborted();
      tabId = (await openWorker(entry, false, entry.refreshProducts, signal)).id;
      staleReceipt = "";
    }
    allowPrepare = false;
    navigatingSince = Date.now();
  }

  async function read(entry, previous) {
    const started = Date.now();
    const deadline = started + 40000;
    let nextCardCheck = started + 3000;
    let reloadedForRefresh = false;
    let waitingFor = "采集页连接";
    while (Date.now() < deadline) {
      signal.throwIfAborted();
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      signal.throwIfAborted();
      if (!tab) throw new core.QueuePause(currentMode
        ? "原 Shopee 标签页已关闭，请从正常商品列表重新开始。"
        : "采集标签页已关闭。请点「查看采集页」重新打开当前入口后继续。");
      core.checkVerification(tab);
      const page = core.listingEntry(tab.url);
      // Slow subresources can keep a saved listing in Chrome's loading state.
      if (tab.status === "complete" || matchesListing(entry, page)) {
        const snapshot = await messageTab(tabId, "LATAM_QUEUE_STATUS");
        signal.throwIfAborted();
        const status = snapshot?.status;
        if (status?.status === "blocked") throw new core.QueuePause(status.message, true);
        if (tab.status === "complete" && !matchesListing(entry, page) && Date.now() - navigatingSince > 2000) {
          throw new core.QueuePause("商品列表、排序或筛选已改变。请检查采集页后继续。", true);
        }
        waitingFor = !snapshot || !status ? "采集助手响应" : "当前分类和排序匹配";
        if (matchesListing(entry, page) && snapshot?.key === page.key && status?.platform === "shopee") {
          const receipt = snapshot.receipt;
          if (status.status === "running" && status.mode !== "category_page") {
            throw new core.QueuePause("采集页正在运行另一个任务，请暂停该任务后继续。");
          }
          waitingFor = receipt?.phase === "saving" ? "本地平台确认保存" : "当前页的新入库回执";
          const fresh = receipt?.id && receipt.id !== previous && receipt.id !== staleReceipt;
          if (fresh && receipt.phase === "saved" && receipt.listingKey === page.key) {
            if (!entry.refreshProducts || receipt.refreshProducts || !receipt.count) return receipt;
            if (reloadedForRefresh) throw new core.QueuePause("未能更新已采集商品。请重启新版平台并重新加载采集助手。");
            // A paused entry may have loaded before the queue enabled refresh for this tab.
            reloadedForRefresh = true;
            staleReceipt = receipt.id;
            signal.throwIfAborted();
            await chrome.tabs.reload(tabId);
            continue;
          }
          if (tab.status !== "complete") {
            await sleep(700, signal, tabId);
            continue;
          }
          if (allowPrepare && (receipt?.phase === "error" || ["ready", "stopped", "error"].includes(status.status))) {
            allowPrepare = false;
            signal.throwIfAborted();
            await messageTab(tabId, "LATAM_QUEUE_PREPARE", { scope: entry.scope, listingKey: page.key });
          } else if (receipt?.phase === "error") {
            throw new core.QueuePause("本页商品入库失败。请确认本地平台运行后继续。");
          } else if (Date.now() >= nextCardCheck && receipt?.phase !== "saving") {
            nextCardCheck = Date.now() + 1800;
            await messageTab(tabId, "LATAM_QUEUE_PREPARE", { scope: entry.scope, listingKey: page.key, cards: true });
          }
        }
      }
      await sleep(700, signal, tabId);
    }
    throw new core.QueuePause(`等待${waitingFor}超时（40 秒）。请查看采集页，确认当前列表后继续。`, true);
  }

  async function next(entry, page) {
    await sleep(2300, signal);
    for (let attempt = 0; attempt < 10; attempt += 1) {
      signal.throwIfAborted();
      core.checkVerification(await chrome.tabs.get(tabId).catch(() => null));
      signal.throwIfAborted();
      const result = await messageTab(tabId, "LATAM_QUEUE_NEXT", {
        scope: entry.scope, listingKey: listingKey(entry),
        receiptId: page.id, lookForPagination: attempt === 0
      });
      if (result?.action === "clicked") return true;
      if (result?.action === "end") return false;
      if (result?.action !== "waiting") {
        throw new core.QueuePause(result?.message || "翻页时采集页发生变化，请检查当前页面。", result?.needsReview ?? true);
      }
      await sleep(700, signal);
    }
    throw new core.QueuePause("本页已入库。暂未识别到分页控件，请查看采集页后继续。", true);
  }

  async function addChildren(entry) {
    const result = await messageTab(tabId, "LATAM_QUEUE_CATEGORIES");
    signal.throwIfAborted();
    const children = (result?.entries || []).filter((child) => child.scope.startsWith(entry.scope + "."));
    const mode = entry.discoveryMode || (core.listingEntry(entry.url)?.newest ? "newest" : "original");
    addEntries(core.discoveryEntries(children, mode)); // Persist together with the page checkpoint.
  }

  return { arrive, read, next, addChildren, save };
}

for (const [index, [group, words]] of keywordGroups.entries()) {
  el("keyword-group").add(new Option(`${group}（${words.length} 词）`, index));
}
el("add-group").onclick = () => enqueueDiscovery(keywordGroups[el("keyword-group").value][1].map(core.keywordEntry));
el("add-all").onclick = () => enqueueDiscovery(keywordGroups.flatMap(([, words]) => words.map(core.keywordEntry)));
el("add-custom").onclick = async () => {
  const lines = el("custom").value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const entries = lines.map((line) => /^(?:[a-z][\w+.-]*:|\/\/|www\.|shopee\.com\.br\/)/i.test(line)
    ? core.listingEntry(/^https:\/\//i.test(line) ? line : "https://" + line)
    : core.keywordEntry(line)).filter(Boolean);
  if (lines.length) await enqueueDiscovery(entries, lines.length - entries.length);
};
el("discover").onclick = discover;
el("add-categories").onclick = () => enqueueDiscovery(checkedCategories());
el("category-choices").onchange = () => {
  updateGroups();
  render();
};
el("toggle-all").onclick = () => {
  const check = checkedCategories().length !== choices.length;
  for (const input of el("category-choices").querySelectorAll("input")) input.checked = check;
  updateGroups();
  render();
};
el("page-limit").onchange = () => {
  const value = pageLimit(el("page-limit").value);
  el("page-limit").value = value;
  return exclusive(async () => { state.pageLimit = value; await save(); });
};
el("include-children").onchange = () => {
  const value = el("include-children").checked;
  return exclusive(async () => { state.includeChildren = value; await save(); });
};
function filterEntries() {
  selectionAnchor = null;
  renderEntries();
}
el("find-entry").oninput = filterEntries;
el("entry-filter").onchange = filterEntries;
el("reset-filter").onclick = () => {
  el("find-entry").value = "";
  el("entry-filter").value = "";
  filterEntries();
};
el("entries").onclick = (event) => {
  const box = event.target;
  if (box.matches("input[data-select-entry]:enabled")) {
    if (event.shiftKey && selectionAnchor !== null) {
      const boxes = [...el("entries").querySelectorAll("input[data-select-entry]:enabled")];
      const start = boxes.findIndex(item => item.dataset.selectEntry === selectionAnchor);
      const end = boxes.indexOf(box);
      if (start >= 0) {
        for (const item of boxes.slice(Math.min(start, end), Math.max(start, end) + 1)) {
          item.checked = box.checked;
        }
      }
    }
    selectionAnchor = box.dataset.selectEntry;
    return;
  }
  const retryKey = event.target.closest("button[data-retry]")?.dataset.retry;
  if (retryKey) return exclusive(async () => {
    const index = state.entries.findIndex(entry => entry.key === retryKey && entry.status === "done");
    if (index < 0) return;
    const [entry] = state.entries.splice(index, 1);
    state.entries.push(core.queuedEntry({ ...entry, refreshProducts: true }));
    if (state.status === "done") Object.assign(state, { status: "idle", message: "" });
    await save();
    setText("edit-feedback", `${entry.label} 已加入队尾，开始后更新销量和价格。`);
  });
  const key = event.target.closest("button[data-remove]")?.dataset.remove;
  if (!key) return;
  return removeEntries(new Set([key]));
};

function removeEntries(keys) {
  if (currentMode || !keys.size) return;
  return exclusive(async () => {
    const entries = state.entries.filter(entry => !keys.has(entry.key));
    const detach = keys.has(state.currentKey);
    const count = state.entries.length - entries.length;
    if (!count) return;
    const next = { ...state, entries };
    if (!entries.length || !entries.some(entry => entry.key === state.currentKey)) {
      next.currentKey = "";
      next.needsReview = false;
      next.status = entries.length && entries.every(entry => entry.status === "done") ? "done" : "idle";
      next.message = "";
    }
    await stateStore.set({ [STATE_KEY]: next });
    state = next;
    if (detach) await detachWorker();
    setText("edit-feedback", `已移除 ${count} 个采集入口。`);
  });
}

el("select-visible").hidden = currentMode;
el("select-visible").onchange = event => {
  selectionAnchor = null;
  for (const box of el("entries").querySelectorAll("input[data-select-entry]:enabled")) {
    box.checked = event.target.checked;
  }
  updateSelection();
};
el("entries").onchange = () => updateSelection();
el("remove-selected").onclick = () => {
  const keys = selectedKeys();
  if (keys.size && confirm(`确认从队列移除选中的 ${keys.size} 个入口？已入库的商品和价格记录会保留。`)) {
    return removeEntries(keys);
  }
};
el("clear-done").onclick = () => exclusive(async () => {
  state.entries = state.entries.filter((entry) => entry.status !== "done");
  if (!state.entries.length) Object.assign(state, { status: "idle", message: "" });
  await save();
});
el("complete-sorts").onclick = () => exclusive(async () => {
  const added = core.completeSorts(state);
  if (added && state.status === "done") Object.assign(state, { status: "idle", message: "" });
  await save();
  setText("edit-feedback", added ? `已补充 ${added} 个排序入口，保留原采集进度。` : "热门、最新和热销均已在队列中。");
});
el("requeue-done").onclick = () => exclusive(async () => {
  state.entries = state.entries.map((entry) => entry.status === "done" ? core.queuedEntry({ ...entry, refreshProducts: true }) : entry);
  if (state.status === "done") Object.assign(state, { status: "idle", message: "已加入重采入口。开始后会更新已采集商品的销量和价格。" });
  await save();
});
function queueIO(signal) {
  const shopee = runIO(signal);
  let amazon;
  const adapter = entry => entry.site === "amazon_br" ? (amazon ??= amazonIO(signal)) : shopee;
  return {
    arrive: (entry, ...args) => adapter(entry).arrive(entry, ...args),
    read: (entry, ...args) => adapter(entry).read(entry, ...args),
    next: (entry, ...args) => adapter(entry).next(entry, ...args),
    addChildren: shopee.addChildren, save
  };
}

el("bsr-add").onclick = () => {
  const select = el("bsr-list");
  const board = LeidaAmazon.entry("https://www.amazon.com.br/gp/bestsellers/"+select.value);
  board.label = select.selectedOptions[0].textContent;
  return enqueue([board],0);
};
el("bsr-tabs").onclick = async () => {
  const pages = await chrome.tabs.query({url:["https://www.amazon.com.br/*","https://amazon.com.br/*"]});
  const boards = pages.flatMap(tab => {
    const board = LeidaAmazon.entry(tab.url);
    if (board?.kind !== "bsr") return [];
    board.label = tab.title || board.label;
    return [board];
  });
  if (!boards.length) return setText("edit-feedback","请先打开具体分类的 Amazon 巴西畅销榜。");
  return enqueue(boards,0);
};
function addAmazon(lines) {
  const items = lines.map(line => LeidaAmazon.entry(line)).filter(Boolean);
  if (!items.length) return setText("edit-feedback", "请填写关键词或打开 Amazon 巴西搜索页、商品页。");
  return enqueue(items, lines.length - items.length);
}
el("amazon-add").onclick = () => addAmazon(el("amazon-input").value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean));
el("amazon-tabs").onclick = async () => {
  const tabs = await chrome.tabs.query({url:["https://www.amazon.com.br/*","https://amazon.com.br/*"]});
  return addAmazon(tabs.filter(t=>LeidaAmazon.entry(t.url)?.kind !== "bsr").map(t=>t.url));
};

async function startRun() {
  if (!hasPending()) return;
  controller = new AbortController();
  state.runId = crypto.randomUUID();
  state.message = "";
  render();
  try {
    await core.runQueue(state, queueIO(controller.signal), controller.signal);
  } finally {
    const stopped = controller.signal.reason === "stop";
    controller = null;
    if (stopped) await detachWorker();
    else await setRefreshTarget(null);
  }
}

function startFromSources(fromTabs) {
  const useTabs = fromTabs || source === "opened";
  const selected = source === "categories" ? checkedCategories() : [];
  return exclusive(async () => {
    if (!fromTabs && hasPending()) return startRun();
    if (!useTabs && !selected.length) return;
    if (useTabs) await scanLists();
    const sources = useTabs ? openLists : selected;
    if (!sources.length) {
      setText("open-count", "请先打开 Shopee 分类或搜索结果页。");
      return;
    }
    const entries = core.discoveryEntries(sources, el("listing-mode").value);
    const count = addEntries(entries);
    if (!count) {
      setText("edit-feedback", "这些入口都已在队列中。已结束的入口可点「重采」。");
      return;
    }
    const startNow = !fromTabs && !state.currentKey && state.status !== "paused";
    if (state.status === "done") Object.assign(state, { status: "idle", message: "" });
    await save();
    setText("edit-feedback", `已加入 ${count} 个入口。`);
    if (startNow) await startRun();
  });
}

el("open-lists").onclick = () => startFromSources(true);
el("start").onclick = () => currentMode ? exclusive(startRun) : startFromSources(false);
function cancelOwner(action) {
  if (!controller) return;
  controller.abort(action);
  setText("edit-feedback", "");
  render();
}

// Commands travel independently of the exclusive writer lock. Only the
// matching run may consume them, including when its dashboard is hidden.
async function control(action) {
  setText("edit-feedback", "");
  if (controller) return cancelOwner(action);
  const runId = state.runId;
  if (state.status === "running" && runId) {
    try {
      await chrome.storage.session.set({ [CONTROL_KEY]: { runId, action, nonce: crypto.randomUUID() } });
    } catch {
      setText("queue-status", "无法通知采集窗口，请切回运行队列的 Leida 页面停止。");
      return;
    }
  }
  await exclusive(async () => {
    if (runId && state.runId !== runId) return;
    if (action === "stop" && (state.status === "paused" || state.needsReview)) {
      core.stopQueue(state);
      await save();
      await detachWorker();
    } else if (action === "pause" && state.status === "paused") {
      await save();
    }
  }, true);
}
el("pause").onclick = () => control("pause");
el("stop").onclick = () => control("stop");
el("return-worker").onclick = () => exclusive(async () => {
  const entry = state.entries.find(item => item.key === state.currentKey);
  if (state.status !== "paused" || !entry) return;
  if (entry.site === "amazon_br") {
    const tab = await workerTab();
    if (!tab) await openWorker(entry, true);
    else {
      const existing = LeidaAmazon.entry(tab.url);
      if (existing && existing.key !== entry.key) await chrome.tabs.update(tab.id,{url:entry.url,active:true});
      else await chrome.tabs.update(tab.id,{active:true});
      await chrome.windows.update(tab.windowId,{focused:true});
    }
    return;
  }
  if (!core.listingEntry(entry.url)) return;
  let worker = await workerTab();
  try {
    core.checkVerification(worker);
    const snapshot = worker && await messageTab(worker.id, "LATAM_QUEUE_STATUS");
    if (["blocked", "running"].includes(snapshot?.status?.status)) {
      setText("edit-feedback", "请先在采集页处理提示或暂停正在运行的任务。");
    } else if (worker && core.listingEntry(worker.pendingUrl || worker.url)?.key === core.listingEntry(entry.url).key) {
      setText("edit-feedback", "已在当前入口，核对页面后点「继续采集」。");
    } else if (worker && core.listingEntry(worker.url) && !worker.pendingUrl) {
      worker = await chrome.tabs.update(worker.id, { url: entry.url });
    } else {
      worker = await openWorker(entry, true, entry.refreshProducts);
    }
  } catch (error) {
    if (!(error instanceof core.QueuePause)) throw error;
    setText("edit-feedback", error.message);
  }
  if (worker) {
    await chrome.tabs.update(worker.id, { active: true });
    await chrome.windows.update(worker.windowId, { focused: true });
  }
});
el("show-worker").onclick = async () => {
  try {
    const current = state.entries.find((entry) => entry.key === state.currentKey);
    let tab = await workerTab();
    if (!tab && !currentMode && current && state.status === "paused") {
      await exclusive(async () => {
        tab = await workerTab() || await openWorker(current, true);
        await save();
      });
    }
    if (!tab) return setText("queue-status", "原采集标签页已关闭，请从商品列表重新开始。");
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  } catch (_) {
    setText("queue-status", "无法打开采集页。请打开当前入口后再试。");
  }
};

chrome.storage.onChanged.addListener((changes, area) => {
  const command = area === "session" && changes[CONTROL_KEY]?.newValue;
  if (controller && command?.runId && command.runId === state.runId &&
      ["pause", "stop"].includes(command.action)) cancelOwner(command.action);
  const value = area === (currentMode ? "session" : "local") && changes[STATE_KEY]?.newValue;
  if (value && !editing) {
    state = value;
    render();
  }
});

(async () => {
  if (currentMode) {
    document.title = "Shopee 当前列表 · Leida";
    el("queue-tools").hidden = true;
    setText("page-title", "Shopee 当前列表");
    setText("page-description", "从原标签页的当前页继续翻页，直到 Shopee 的可用分页末尾。");
    for (const id of ["listing-views", "sources", "options", "complete-sorts", "clear-done", "requeue-done", "operations"]) el(id).hidden = true;
  }
  await load();
  if (currentMode && state.entries[0]?.site === "amazon_br") {
    document.title = "Amazon 巴西当前列表 · Leida";
    setText("page-title", "Amazon 巴西当前列表");
    if (state.entries[0].kind === "bsr") {
      setText("page-title","Amazon BSR 畅销榜");
      setText("page-description","从当前页开始逐页读取榜内排名，按 ASIN 去重。");
    } else setText("page-description", "从原标签页当前页开始，逐页采集至末页。月购人数为公开估算档位。");
  }
  render();
  if (!currentMode) {
    let scanTimer;
    function scheduleScan() {
      clearTimeout(scanTimer);
      if (panelActive && !document.hidden) scanTimer = setTimeout(scanLists, 100);
    }
    if (embedded) {
      window.addEventListener("message", event => {
        if (event.origin !== dashboardOrigin || event.source !== parent || event.data?.type !== "LEIDA_BATCH_VISIBLE") return;
        const changed = panelActive !== event.data.active;
        panelActive = event.data.active === true;
        if (changed && panelActive && pendingRender) render();
        if (changed) scheduleScan();
      });
      parent.postMessage("LEIDA_BATCH_READY", dashboardOrigin);
    }
    window.addEventListener("focus", scheduleScan);
    document.addEventListener("visibilitychange", () => {
      scheduleScan();
    });
    await scanLists();
  }
  if (currentMode && !state.entries.length) {
    setText("queue-status", "当前任务已关闭。请在 Shopee 商品列表打开助手重新开始。");
    return;
  }
  if (state.status === "running") {
    await exclusive(save, true);
  } else if (currentMode && state.status === "idle") {
    await exclusive(async () => {
      if (state.status === "idle") await startRun();
    });
  }
})().catch(() => setText("queue-status", "无法读取采集队列，请重新打开此页。"));
