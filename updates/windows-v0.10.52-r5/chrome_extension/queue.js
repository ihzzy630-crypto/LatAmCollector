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

let state = { status: "idle", message: "", entries: [], currentKey: "", pageLimit: 4, needsReview: false };
let controller = null;
let editing = false;
let openLists = [];
let scanId = 0;
let children = [];
// A partial rescan must not erase the user's choice or queue stale URLs.
const chosenChildren = new Map();
let missingChildren = [];
const pickedPlan = new Map();
let livePause = null;
let probeId = 0;

// Read only the queue's own tab. Never rewrite saved progress from a late reply.
async function inspectPause() {
  const id = ++probeId;
  if (!panelActive || document.hidden || editing || state.status !== "paused" || !state.needsReview) return;
  const entry = state.entries.find(item => item.key === state.currentKey);
  if (!entry) return;
  const tab = await workerTab();
  const snapshot = tab && await messageTab(tab.id, "LATAM_QUEUE_STATUS");
  if (id !== probeId || editing || state.status !== "paused" || entry.key !== state.currentKey) return;
  const hint = !tab && currentMode ? "原采集页已关闭，请从商品列表重新开始。" : core.pausedHint(tab, entry, snapshot);
  const message = entry.message && !/验证|已跳转/.test(entry.message) && entry.message !== hint
    ? entry.message + " 当前状态：" + hint : hint;
  if (livePause?.entry === entry && livePause.message === message) return;
  livePause = { entry, message };
  render();
}

function displayMessage(entry) {
  return livePause?.entry === entry && entry.status === "paused" && state.needsReview
    ? livePause.message : entry.message;
}
async function readChildren(tabId, parent) {
  // A background tab may have been discarded. Never hold up the queue for it.
  let timer;
  const result = await Promise.race([
    messageTab(tabId, "LATAM_QUEUE_CATEGORIES", { scope: parent.scope }),
    new Promise(resolve => { timer = setTimeout(resolve, 1500); })
  ]).finally(() => clearTimeout(timer));
  if (result?.scope !== parent.scope || result.blocked || !Array.isArray(result.links)) return null;
  return core.childListings(parent, result.links);
}

function selectedSources() {
  const mode = el("child-mode").value;
  if (mode === "pick") return children.filter(item => chosenChildren.has(item.key));
  return mode === "auto" ? [...openLists, ...children] : openLists;
}

function updatePickedPlan() {
  pickedPlan.clear();
  if (el("child-mode").value !== "pick") return;
  const mode = el("listing-mode").value;
  for (const entry of core.discoveryEntries(missingChildren, mode)) pickedPlan.set(entry.key, false);
  for (const entry of core.discoveryEntries(selectedSources(), mode)) pickedPlan.set(entry.key, true);
}

function showChildren(groups) {
  const pick = el("child-mode").value === "pick";
  children = groups.flatMap(group => group.entries || []);
  const visible = new Set(children.map(child => child.key));
  missingChildren = pick ? [...chosenChildren.values()].filter(child => !visible.has(child.key)) : [];
  updatePickedPlan();
  const boxes = [];
  const rows = missingChildren.length ? [...groups, {
    parent: { label: "本次未读到，保留勾选" }, entries: missingChildren
  }] : groups;
  if (pick) for (const { parent, entries } of rows) {
    if (!entries?.length) continue;
    const row = document.createElement("div");
    row.className = "child-group";
    const title = document.createElement("strong");
    title.textContent = parent.label + " ›";
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.dataset.edit = "";
    toggle.className = "quiet";
    toggle.textContent = entries.every(item => chosenChildren.has(item.key)) ? "取消全选" : "全选";
    toggle.onclick = () => {
      const all = entries.every(item => chosenChildren.has(item.key));
      for (const item of entries) all ? chosenChildren.delete(item.key) : chosenChildren.set(item.key, item);
      showChildren(groups);
      render();
    };
    row.append(title, toggle);
    for (const child of entries) {
      const label = document.createElement("label");
      label.className = "check";
      const box = document.createElement("input");
      box.type = "checkbox";
      box.dataset.edit = "";
      box.checked = chosenChildren.has(child.key);
      box.onchange = () => {
        if (box.checked) chosenChildren.set(child.key, child);
        else chosenChildren.delete(child.key);
        if (entries === missingChildren) showChildren(groups);
        else updatePickedPlan();
        toggle.textContent = entries.every(item => chosenChildren.has(item.key)) ? "取消全选" : "全选";
        render();
      };
      label.append(box, child.label);
      row.append(label);
    }
    boxes.push(row);
  }
  el("child-groups").replaceChildren(...boxes);
  el("child-groups").hidden = !boxes.length;
  el("child-hint").hidden = !groups.length && !pick;
  const failed = groups.some(group => !group.entries);
  const hint = !groups.length ? "请先打开 Shopee 分类页。" : failed
    ? "部分分类页未响应或受限。请检查页面、刷新后重新读取。"
    : !children.length ? "未读到下一级类目。可在分类页展开「Mais」后重新读取。" : "展开「Mais」后可重新读取更多子类。";
  const preview = children.slice(0, 4).map(child => child.label).join("、");
  const lead = pick ? "只加入勾选的子类。" : preview ? preview + (children.length > 4 ? " 等。" : "。") : "";
  setText("child-hint", lead + hint);
}

async function scanLists() {
  if (currentMode) return;
  if (!panelActive) return;
  const id = ++scanId;
  try {
    const tabs = await chrome.tabs.query({ url: ["https://shopee.com.br/*", "https://www.shopee.com.br/*"] });
    if (id !== scanId) return;
    const lists = new Map();
    for (const tab of tabs) {
      const parent = core.listingEntry(tab.url);
      if (!parent || tab.pendingUrl && core.listingEntry(tab.pendingUrl)?.key !== parent.key) continue;
      if (!lists.has(parent.key) || tab.active) lists.set(parent.key, { parent, tabId: tab.id });
    }
    const sources = [...lists.values()];
    const groups = el("child-mode").value === "off" ? [] : await Promise.all(
      sources.filter(({ parent }) => parent.kind === "category").map(async ({ parent, tabId }) =>
        ({ parent, entries: await readChildren(tabId, parent) }))
    );
    if (id !== scanId) return;
    openLists = sources.map(({ parent }) => parent);
    showChildren(groups);
    el("open-names").replaceChildren(...openLists.map(entry => {
      const label = document.createElement("span");
      label.textContent = entry.label;
      label.title = entry.url;
      return label;
    }));
  } catch {
    if (id !== scanId) return;
    openLists = [];
    showChildren([]);
    el("open-names").replaceChildren();
    setText("edit-feedback", "读取失败，请重新打开队列。");
  }
  render();
}

async function load() {
  const data = await stateStore.get(STATE_KEY);
  if (data[STATE_KEY]) state = data[STATE_KEY];
  const legacy = state.entries.filter(entry => !core.listingEntry(entry.url));
  if (legacy.length) {
    const old = (await chrome.storage.local.get("leidaRetiredQueueV039")).leidaRetiredQueueV039 || [];
    await chrome.storage.local.set({ leidaRetiredQueueV039: [...old, ...legacy] });
    state.entries = state.entries.filter(entry => core.listingEntry(entry.url));
    if (!state.entries.some(entry => entry.key === state.currentKey)) {
      state.currentKey = "";
      state.status = "idle";
      state.message = "已停用旧平台队列，仅保留 Shopee 入口。";
    }
    await stateStore.set({ [STATE_KEY]: state });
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
  const pending = done < state.entries.length;
  for (const input of document.querySelectorAll("[data-edit]")) input.disabled = locked;
  const mode = el("child-mode").value;
  const available = selectedSources().length;
  el("open-lists").hidden = currentMode || !available || (!state.entries.length && mode !== "pick");
  el("refresh-children").hidden = mode === "off";
  const count = mode === "pick" ? `已勾选 ${chosenChildren.size} 个子类 · 本次读到其中 ${available} 个`
    : `识别到 ${openLists.length} 个列表` + (mode === "auto" ? `、${children.length} 个下级类目` : "");
  let missing = 0, ready = 0;
  if (mode === "pick" && pickedPlan.size) {
    const queued = new Set(state.entries.map(entry => entry.key));
    for (const [key, confirmed] of pickedPlan) {
      if (!queued.has(key)) confirmed ? ready++ : missing++;
    }
  }
  setText("open-lists", ready ? `追加到队列（${ready} 个新入口）` : "追加到队列");
  const notice = missing ? `${missing} 个入口待确认。重新读取子类后点「追加到队列」，只补缺失入口。` : "";
  setText("open-count", count + (notice ? " · " + notice : " · 从首页开始"));
  el("complete-sorts").disabled = locked || !state.entries.length;
  el("clear-done").disabled = locked || done === 0;
  el("requeue-done").disabled = locked || done === 0;
  el("start").disabled = locked || (!pending && !available);
  el("start").textContent = state.status === "paused" ? "继续采集" : "一键开始";
  if (!pending && !currentMode) {
    if (ready) el("start").textContent = `采集 ${ready} 个新入口`;
    else if (available) el("start").textContent = `采集 ${available} 个列表`;
  }
  el("return-worker").hidden = currentMode || !current || state.status !== "paused";
  el("return-worker").disabled = locked;
  const stopping = controller?.signal.aborted || (!controller && editing);
  el("pause").disabled = !running || stopping;
  el("stop").disabled = stopping || (!running && state.status !== "paused" && !state.needsReview);
  if (state.status === "stopped" && !running && pending) el("start").textContent = "重新开始";
  el("show-worker").disabled = currentMode ? !state.entries.length : !current && !state.entries.some((entry) => entry.pages.length);
  if (document.activeElement !== el("page-limit")) el("page-limit").value = state.pageLimit;
  setText("queue-stats", `已结束 ${done}/${state.entries.length} 个入口 · 入库 ${number.format(saved)} 条次 · 新增 ${number.format(added)} 件 · 跳过 ${number.format(skipped)} 条次`);
  el("queue-status").dataset.status = state.status;
  el("completion").max = state.entries.length || 1;
  el("completion").value = done;
  el("completion").hidden = currentMode || !state.entries.length;
  const message = running && current ? `${current.label} · ${current.message}` : current && state.status === "paused" ? displayMessage(current) : state.message;
  const hint = openLists.length ? "同一列表的不同分页只采一次。" : "请先打开 Shopee 分类页或搜索结果页。";
  let statusText = message || "已加入队列，点击开始采集。";
  if (currentMode) statusText = message || "等待当前列表加载。";
  else if (!pending) statusText = state.status === "done" ? "队列已完成。可重采已结束的入口。" : hint;
  if (state.needsReview && !running && !currentMode) {
    statusText += " 如需结束，点「停止队列」或直接移除入口。";
  }
  if (controller?.signal.aborted) statusText = controller.signal.reason === "stop" ? "正在停止…" : "正在暂停…";
  if (state.status === "done" && (notice || ready)) {
    statusText = "已加入的入口采集完成。" + (notice || `还有 ${ready} 个新入口可追加。`);
  }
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

    const message = displayMessage(entry);
    const cached = rowCache.get(entry.key);
    if (cached && cached.locked === locked &&
        cached.status === entry.status && cached.message === message && cached.pages === entry.pages.length &&
        cached.saved === entry.saved && cached.added === entry.added && cached.skipped === entry.skipped &&
        cached.label === entry.label && cached.url === entry.url && cached.refresh === entry.refreshProducts) {
      rows.push(cached.row);
      nextCache.set(entry.key, cached);
      continue;
    }
    const row = document.createElement("tr");
    nextCache.set(entry.key, { row, locked, status: entry.status, message,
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
    tag.textContent = kind + sort + (entry.refreshProducts ? " · 更新销量" : "");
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
    if (message) {
      const detail = document.createElement("span");
      detail.className = "entry-message";
      detail.textContent = message;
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
        if (state.needsReview) void inspectPause();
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

async function messageTab(tabId, type, extra = {}) {
  try {
    return await chrome.tabs.sendMessage(tabId, { type, ...extra }, { frameId: 0 });
  } catch (_) {
    return null;
  }
}

async function workerTab() {
  const id = currentMode ? state.sourceTabId : (await chrome.storage.session.get(WORKER_KEY))[WORKER_KEY];
  if (!Number.isInteger(id)) return null;
  try {
    return await chrome.tabs.get(id);
  } catch (_) {
    return null;
  }
}

async function detachWorker() {
  const keys = [core.REFRESH_TARGET_KEY, CONTROL_KEY];
  if (!currentMode) keys.push(WORKER_KEY);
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

function targetUrl(entry) {
  if (entry.pendingPage == null) return entry.url;
  const url = new URL(entry.url);
  url.searchParams.set("page", entry.pendingPage);
  return url.href;
}

async function openWorker(entry, active, refresh = false, signal) {
  signal?.throwIfAborted();
  const tab = await chrome.tabs.create({ url: refresh ? "about:blank" : targetUrl(entry), active });
  signal?.throwIfAborted();
  await chrome.storage.session.set({ [WORKER_KEY]: tab.id });
  if (refresh) {
    await setRefreshTarget(entry, tab.id, signal);
    signal?.throwIfAborted();
    return chrome.tabs.update(tab.id, { url: targetUrl(entry) });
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
  let initialPage = 0;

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
    initialPage = core.listingEntry(entry.url).pageIndex;
    if ((currentMode || resuming) && matchesListing(entry, page)) {
      if (resuming && entry.pages.length && entry.pendingPage == null) initialPage = page.pageIndex;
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
    if (!worker && needsReview) throw new core.QueuePause(core.pausedHint(null, entry), true);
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
      await chrome.tabs.update(tabId, { url: targetUrl(entry) });
    } else {
      signal.throwIfAborted();
      tabId = (await openWorker(entry, false, entry.refreshProducts, signal)).id;
      staleReceipt = "";
    }
    allowPrepare = false;
    navigatingSince = Date.now();
  }

  async function read(entry, previous) {
    const expected = entry.pendingPage ?? initialPage;
    const started = Date.now();
    const deadline = started + 40000;
    let nextCardCheck = started + 3000;
    let reloadedForRefresh = false;
    let emptySince = null;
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
        // A discarded tab may never answer. Keep the original per-page deadline.
        let timer;
        const snapshot = await Promise.race([
          messageTab(tabId, "LATAM_QUEUE_STATUS"),
          new Promise(resolve => { timer = setTimeout(resolve, Math.max(0, deadline - Date.now())); })
        ]).finally(() => clearTimeout(timer));
        signal.throwIfAborted();
        const status = snapshot?.status;
        if (status?.status === "blocked") {
          const reason = status.checkpointOnly && status.empty ? core.emptyReason(status) + "。上次暂停尚未恢复，请检查采集页。" : status.message;
          throw new core.QueuePause(reason, true);
        }
        if (tab.status === "complete" && !matchesListing(entry, page) && Date.now() - navigatingSince > 2000) {
          throw new core.QueuePause("商品列表、排序或筛选已改变。请检查采集页后继续。", true);
        }
        waitingFor = !snapshot || !status ? "采集助手响应" : "当前分类和排序匹配";
        if (matchesListing(entry, page) && snapshot?.key === page.key && status?.platform === "shopee") {
          const receipt = snapshot.receipt;
          if (status.status === "running" && status.mode !== "category_page") {
            throw new core.QueuePause("采集页正在运行另一个任务，请暂停该任务后继续。");
          }
          if (tab.pendingUrl || page.pageIndex !== expected || snapshot.pageIndex !== expected) {
            waitingFor = `第 ${expected + 1} 页加载`;
            emptySince = null;
            await sleep(700, signal, tabId);
            continue;
          }
          waitingFor = receipt?.phase === "saving" ? "本地平台确认保存" : "当前页的新入库回执";
          const fresh = receipt?.id && receipt.id !== previous && receipt.id !== staleReceipt &&
            receipt.pageIndex === expected && (entry.pendingPage == null || !entry.pages.includes(receipt.fingerprint));
          const saved = fresh && receipt.phase === "saved" && receipt.listingKey === page.key;
          if (saved && receipt.count > 0) {
            if (!entry.refreshProducts || receipt.refreshProducts) return receipt;
            if (reloadedForRefresh) throw new core.QueuePause("未能更新已采集商品。请重启新版平台并重新加载采集助手。");
            // A paused entry may have loaded before the queue enabled refresh for this tab.
            reloadedForRefresh = true;
            staleReceipt = receipt.id;
            signal.throwIfAborted();
            await chrome.tabs.reload(tabId);
            continue;
          }
          // Recheck the existing tab, never reload or mark complete on an empty widget alone.
          if (tab.status === "complete" && !tab.pendingUrl && status.empty &&
              receipt?.phase !== "saving" && receipt?.phase !== "error" && status.status !== "running") {
            emptySince ??= Date.now();
            if (Date.now() - emptySince >= 3500) {
              if (!status.brokenTitle && saved && receipt.kind === "search" && receipt.count === 0 && receipt.lastPage) return receipt;
              const reason = core.emptyReason(status);
              if (currentMode || previous || entry.pages?.length) throw new core.QueuePause(reason + "，已保留进度。", true);
              return { incomplete: reason + "，等待补采" };
            }
          } else {
            emptySince = null;
          }
          if (tab.status !== "complete") {
            await sleep(700, signal, tabId);
            continue;
          }
          if (allowPrepare && (receipt?.phase === "error" || ["ready", "stopped", "error"].includes(status.status))) {
            allowPrepare = false;
            signal.throwIfAborted();
            await messageTab(tabId, "LATAM_QUEUE_PREPARE", { scope: entry.scope, listingKey: page.key, pageIndex: expected });
          } else if (receipt?.phase === "error") {
            throw new core.QueuePause("本页商品入库失败。请确认本地平台运行后继续。");
          } else if (Date.now() >= nextCardCheck && receipt?.phase !== "saving") {
            nextCardCheck = Date.now() + 1800;
            await messageTab(tabId, "LATAM_QUEUE_PREPARE", { scope: entry.scope, listingKey: page.key, pageIndex: expected, cards: true });
          }
        }
      }
      await sleep(700, signal, tabId);
    }
    throw new core.QueuePause(`等待${waitingFor}超时（40 秒）。第 ${expected + 1} 页待补采，请核对采集页后继续。`, true);
  }

  async function next(entry, page) {
    await sleep(2300, signal);
    for (let attempt = 0; attempt < 10; attempt += 1) {
      signal.throwIfAborted();
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      core.checkVerification(tab);
      const current = core.listingEntry(tab?.url);
      if (tab?.pendingUrl || !matchesListing(entry, current) || current.pageIndex !== page.pageIndex) {
        throw new core.QueuePause("翻页前列表或页码发生变化，待补采。请检查采集页后继续。", true);
      }
      signal.throwIfAborted();
      const result = await messageTab(tabId, "LATAM_QUEUE_NEXT", {
        scope: entry.scope, listingKey: listingKey(entry),
        receiptId: page.id, pageIndex: page.pageIndex, lookForPagination: attempt === 0
      });
      if (result?.action === "clicked") {
        navigatingSince = Date.now();
        return true;
      }
      if (result?.action === "end") return false;
      if (result?.action !== "waiting") {
        throw new core.QueuePause(result?.message || "翻页时采集页发生变化，请检查当前页面。", result?.needsReview ?? true);
      }
      await sleep(700, signal);
    }
    throw new core.QueuePause("本页已入库。暂未识别到分页控件，请查看采集页后继续。", true);
  }

  const expanded = new Set();
  async function addChildren(entry) {
    const mode = entry.discoveryMode || "original";
    const key = mode === "all" ? core.discoveryEntries([entry], mode)[0].key : entry.key;
    if (expanded.has(key)) return;
    const found = await readChildren(tabId, entry);
    signal.throwIfAborted();
    if (!found?.length) return;
    expanded.add(key);
    const added = addEntries(core.discoveryEntries(found, mode));
    if (added) setText("edit-feedback", `${entry.label} · 已补入 ${added} 个子类排序入口。`);
  }

  return { arrive, read, next, addChildren, save };
}

el("page-limit").onchange = () => {
  const value = pageLimit(el("page-limit").value);
  el("page-limit").value = value;
  return exclusive(async () => { state.pageLimit = value; await save(); });
};
el("child-mode").onchange = () => {
  const value = el("child-mode").value;
  return exclusive(async () => {
    state.childMode = value;
    await save();
    setText("edit-feedback", "");
    await scanLists();
  });
};
el("refresh-children").onclick = () => scanLists();
el("listing-mode").onchange = () => { updatePickedPlan(); render(); };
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
async function startRun() {
  if (!hasPending()) return;
  livePause = null;
  ++probeId;
  controller = new AbortController();
  state.runId = crypto.randomUUID();
  state.message = "";
  render();
  try {
    await core.runQueue(state, runIO(controller.signal), controller.signal);
  } finally {
    const stopped = controller.signal.reason === "stop";
    controller = null;
    if (stopped) await detachWorker();
    else await setRefreshTarget(null);
  }
}

function startFromSources(fromTabs) {
  return exclusive(async () => {
    if (!fromTabs && hasPending()) return startRun();
    await scanLists();
    const sources = selectedSources();
    if (!sources.length) {
      setText("edit-feedback", el("child-mode").value === "pick"
        ? chosenChildren.size ? "本次未读到勾选的子类。请检查分类页后重新读取。" : "请先勾选子类。"
        : "请先打开 Shopee 分类或搜索结果页。");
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
    setText("edit-feedback", `已加入 ${count} 个入口，已在队列中的排序不会重复加入。`);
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
  if (!core.listingEntry(entry.url)) return;
  let worker = await workerTab();
  try {
    core.checkVerification(worker);
    const snapshot = worker && await messageTab(worker.id, "LATAM_QUEUE_STATUS");
    if (["blocked", "running"].includes(snapshot?.status?.status)) {
      setText("edit-feedback", "请先在采集页处理提示或暂停正在运行的任务。");
    } else if (worker && core.listingEntry(worker.pendingUrl || worker.url)?.key === core.listingEntry(entry.url).key &&
        (entry.pendingPage == null || core.listingEntry(worker.pendingUrl || worker.url)?.pageIndex === entry.pendingPage)) {
      setText("edit-feedback", "已在当前入口，核对页面后点「继续采集」。");
    } else if (worker && core.listingEntry(worker.url) && !worker.pendingUrl) {
      worker = await chrome.tabs.update(worker.id, { url: targetUrl(entry) });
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
    const previousMode = core.childMode(state);
    state = value;
    if (!currentMode && previousMode !== core.childMode(state)) {
      el("child-mode").value = core.childMode(state);
      void scanLists();
    }
    render();
    if (state.needsReview) void inspectPause();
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
  el("child-mode").value = core.childMode(state);
  render();
  let pauseTimer;
  function scheduleProbe() {
    clearTimeout(pauseTimer);
    if (state.status === "paused" && state.needsReview && panelActive && !document.hidden) {
      pauseTimer = setTimeout(inspectPause, 300);
    }
  }
  chrome.tabs.onRemoved.addListener(scheduleProbe);
  chrome.tabs.onUpdated.addListener((id, change) => {
    if (change.status === "complete" || change.url) scheduleProbe();
  });
  window.addEventListener("focus", scheduleProbe);
  document.addEventListener("visibilitychange", scheduleProbe);
  scheduleProbe();
  if (!currentMode) {
    let scanTimer;
    function scheduleScan() {
      clearTimeout(scanTimer);
      if (panelActive && !document.hidden) scanTimer = setTimeout(() => {
        if (!editing) void scanLists();
      }, 100);
    }
    if (embedded) {
      window.addEventListener("message", event => {
        if (event.origin !== dashboardOrigin || event.source !== parent || event.data?.type !== "LEIDA_BATCH_VISIBLE") return;
        const changed = panelActive !== event.data.active;
        panelActive = event.data.active === true;
        if (changed && panelActive && pendingRender) render();
        if (changed) { scheduleScan(); scheduleProbe(); }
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
