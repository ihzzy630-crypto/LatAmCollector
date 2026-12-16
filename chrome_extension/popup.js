"use strict";

const LOCAL_URL = "http://127.0.0.1:8765";
const SHOPEE_HOME = "https://shopee.com.br/";
const queue = globalThis.LatAmQueue;
let activeTab = null;
let platformReady = false;
let pageReady = false;
let activePlatform = "";
let bulkSnapshot = {};
let startingCurrent = false;
let startedCurrentTab = null;

function setStatus(id, text, ok) {
  const element = document.getElementById(id);
  element.textContent = text;
  element.className = ok ? "ok" : "bad";
}

function renderBulk(status) {
  bulkSnapshot = status || {};
  const state = document.getElementById("bulk-state");
  const bar = document.getElementById("bulk-bar");
  const start = document.getElementById("bulk-start");
  const stop = document.getElementById("bulk-stop");
  const categoryPage = status?.mode === "category_page";
  const amazonList = ["search","bsr"].includes(globalThis.LeidaAmazon?.entry(activeTab?.url)?.kind);
  if (amazonList || queue.listingEntry(activeTab?.url)) {
    const blocked = status?.status === "blocked";
    const otherTask = status?.status === "running" && !categoryPage;
    const started = startedCurrentTab === activeTab.id;
    document.getElementById("bulk-title").textContent = amazonList ? "当前 Amazon 巴西列表" : "当前 Shopee 商品列表";
    document.getElementById("bulk-limit").hidden = true;
    document.getElementById("bulk-actions").style.gridTemplateColumns = otherTask ? "" : "1fr";
    document.getElementById("bulk-help").textContent = "从当前页翻到列表末页。新标签页显示进度，可以暂停或继续。";
    bar.style.width = "0%";
    state.textContent = started && !blocked ? "已打开自动翻页任务，请看旁边的进度标签页。" :
      status?.message || "等待读取商品列表";
    state.className = blocked ? "muted bad" : "muted";
    start.textContent = blocked ? "等待页面恢复" : "自动翻页采集";
    start.disabled = !platformReady || !pageReady || blocked || otherTask || startingCurrent || started;
    stop.hidden = !otherTask;
    stop.disabled = !otherTask;
    return;
  }
  document.getElementById("bulk-title").textContent = categoryPage ? "当前分类商品" : "一键采集当前商品列表";
  document.getElementById("bulk-limit").hidden = categoryPage;
  document.getElementById("bulk-actions").style.gridTemplateColumns = categoryPage ? "1fr" : "";
  document.getElementById("bulk-help").textContent = categoryPage
    ? "分类页会收集正常浏览时加载的商品。想批量采集，可以切到「Mais Recente」或搜索商品。"
    : activePlatform === "shein" ? "遇到验证时，请在原标签页手动完成。列表恢复后，助手会继续未完成的任务。"
    : "Shopee 出现页面错误或验证时会暂停。手动打开正常商品列表后，可再开始采集。";
  stop.hidden = categoryPage;
  const captured = Number(status?.captured || 0);
  const total = Number(status?.total || 0);
  const maxItems = Number(status?.maxItems || document.getElementById("bulk-max").value || 3000);
  const target = categoryPage ? total : total ? Math.min(total, maxItems) : maxItems;
  bar.style.width = Math.min(100, target ? captured / target * 100 : 0) + "%";

  const labels = {
    idle: status?.recognition?.found ? "继续浏览即可自动保存本页新出现的商品。" : status?.message || "请先打开商品分类页或搜索结果页",
    ready: status?.message || "已识别当前商品列表",
    running: `第 ${Number(status?.page || 0)} 批 · 已读取 ${captured}${total ? " / " + total : ""} 件`,
    done: status?.message || `已完成，共读取 ${captured} 件`,
    stopped: status?.message || `已暂停在 ${captured} 件，可继续`,
    blocked: status?.message || "采集已暂停，请手动打开正常的商品列表",
    error: status?.message || "批量采集发生错误"
  };
  const current = status?.status || "idle";
  state.textContent = (categoryPage ? status?.message : labels[current]) || status?.message || "等待开始";
  state.className = ["blocked", "error"].includes(current) ? "muted bad" : current === "running" ? "muted blue" : "muted";
  const running = current === "running";
  const resumable = ["stopped", "error"].includes(current) && Number(status?.nextOffset || 0) > 0;
  start.textContent = "开始全部采集";
  if (current === "blocked") start.textContent = "等待页面恢复";
  else if (resumable) start.textContent = "继续采集";
  else if (current === "done") start.textContent = "重新采集";
  if (categoryPage) {
    const categoryLabels = { ready: "保存本页商品", running: "正在入库", done: "本页已入库", error: "重试保存本页" };
    start.textContent = categoryLabels[current];
  }
  const awaitingShopeeList = activePlatform === "shopee" && current === "idle";
  start.disabled = running || current === "blocked" || awaitingShopeeList ||
    (categoryPage && current === "done") || !platformReady || !pageReady;
  stop.disabled = !running || !pageReady;
}

async function readLocalPlatform() {
  try {
    const response = await fetch(LOCAL_URL + "/api/extension-status", { signal: AbortSignal.timeout(2000) });
    if (response.ok) return { ready:true, message:"运行中", stats:await response.json() };
    return { ready:false, message:"请升级本地平台" };
  } catch { return { ready:false, message:"请打开 Leida" }; }
}

function platformForTab(tab) {
  try {
    const host = new URL(tab?.url || "").hostname;
    if (host === "www.amazon.com.br" || host === "amazon.com.br") return "amazon_br";
    if (host === "shopee.com.br" || host.endsWith(".shopee.com.br")) return "shopee";
    if (host === "br.shein.com" || host.endsWith(".br.shein.com")) return "shein";
  } catch (_) {}
  return "";
}

async function readTabStatus(tabId, platform) {
  try {
    const response = await chrome.tabs.sendMessage(tabId, { type: platform === "shein" ? "LATAM_GET_SHEIN_STATUS" : "LATAM_GET_SHOPEE_STATUS" }, { frameId: 0 });
    if (response?.ok) return response.status;
  } catch (_) {}
  return null;
}

async function refresh() {
  const [local, [tab], state] = await Promise.all([
    readLocalPlatform(),
    chrome.tabs.query({ active: true, currentWindow: true }),
    chrome.storage.local.get({
      captureCount: 0,
      productCount: 0,
      reviewCount: 0,
      lastCapture: null,
      lastError: null,
      bulkMaxItems: 3000
    })
  ]);
  const platform = platformForTab(tab);
  const tabStatus = platform && platform !== "amazon_br" ? await readTabStatus(tab.id, platform) : null;
  activeTab = tab;
  activePlatform = platform;
  platformReady = local.ready;
  pageReady = Boolean(tabStatus);
  setStatus("platform", local.message, local.ready);
  document.getElementById("page-name").textContent = platform === "shein" ? "SHEIN 页面" : platform === "shopee" ? "Shopee 页面" : "采集页面";
  let pageMessage = "请打开 Shopee / SHEIN / Amazon";
  if (platform === "amazon_br") {
    document.getElementById("page-name").textContent = "Amazon 巴西";
    pageReady = Boolean(globalThis.LeidaAmazon?.entry(tab.url));
    pageMessage = pageReady ? "公开榜单、搜索或商品页" : "请打开分类畅销榜、搜索页或商品页";
  }
  if (platform === "shein") pageMessage = pageReady ? "已连接" : "请刷新当前 SHEIN 标签页";
  if (platform === "shopee") {
    if (!tabStatus) pageMessage = "请重开或刷新当前标签页";
    else if (tabStatus.status === "blocked") pageMessage = "采集已暂停";
    else if (tabStatus.status === "idle") pageMessage = "等待商品列表";
    else if (tabStatus.mode === "category_page") pageMessage = "已识别分类列表";
    else pageMessage = "已连接";
  }
  if (tabStatus?.status === "blocked") pageMessage = "采集已暂停";
  else if (tabStatus?.recognition?.found) pageMessage = "已识别商品";
  setStatus("page", pageMessage, pageReady && tabStatus?.status !== "blocked");
  const sales = tabStatus?.salesReading;
  document.getElementById("sales-reading").hidden = !sales;
  if (sales) {
    document.getElementById("sales-source").textContent = sales.source + " · " + sales.products + " 件";
    document.getElementById("sales-fields").textContent = `有累计 ${sales.historical} 件 · 有月销 ${sales.monthly} 件`;
  }
  const recognition = tabStatus?.recognition;
  document.getElementById("recognition-row").hidden = !recognition?.found || tabStatus.status === "blocked";
  if (recognition?.found) {
    const progress = recognition.waiting ? " · 待入库 " + recognition.waiting : recognition.priceChanges ? " · 调价 " + recognition.priceChanges :
      recognition.skipped ? " · 已有 " + recognition.skipped : "";
    setStatus("recognition", `${recognition.found} 件 · 新增 ${recognition.added}${progress}`, !recognition.error);
  }

  document.getElementById("captures").textContent = state.captureCount;
  document.getElementById("products").textContent = local.stats?.products ?? state.productCount;
  document.getElementById("reviews").textContent = local.stats?.review_total ?? local.stats?.reviews ?? state.reviewCount;
  if (document.activeElement !== document.getElementById("bulk-max")) {
    document.getElementById("bulk-max").value = state.bulkMaxItems || 3000;
  }
  const last = document.getElementById("last");
  if (state.lastError) {
    last.textContent = "本地入库错误：" + state.lastError;
    last.className = "muted bad";
  } else if (state.lastCapture) {
    last.textContent = "最近捕获：" + new Date(state.lastCapture).toLocaleString();
    last.className = "muted";
  }
  if (platform === "amazon_br") {
    const search = ["search","bsr"].includes(LeidaAmazon.entry(tab.url)?.kind);
    document.getElementById("amazon-once").hidden = !search;
    document.getElementById("amazon-once").disabled = !platformReady || startingCurrent || startedCurrentTab === tab.id;
    if (search) return renderBulk({status:"idle", message:"从当前页开始 · 同一标签页逐页采集"});
    document.getElementById("bulk-title").textContent = "Amazon 巴西 · 公开商品";
    document.getElementById("bulk-limit").hidden = true;
    document.getElementById("bulk-stop").hidden = true;
    document.getElementById("bulk-start").textContent = "采集本页";
    document.getElementById("bulk-start").disabled = !pageReady || !platformReady || startingCurrent;
    document.getElementById("bulk-help").textContent = "多页采集请进入批量采集队列，选择 Amazon 巴西。";
    return;
  }
  if (platform === "shopee") renderBulk(tabStatus || { status: "idle", message: "重开 Shopee 标签页后再查看采集状态" });
  else renderBulk(tabStatus || { status: "idle", message: platform === "shein" ? "当前页面助手尚未连接，请刷新此标签页" : pageMessage });
}

async function sendBulkCommand(action) {
  if (activePlatform === "amazon_br" && (action === "once" || (action === "start" && LeidaAmazon.entry(activeTab?.url)?.kind === "asin")) && !startingCurrent) {
    startingCurrent = true;
    const label = document.getElementById("bulk-state");
    label.textContent = "正在读取本页…";
    try {
      const reply = await chrome.tabs.sendMessage(activeTab.id, {type:"LEIDA_AMAZON_READ",save:true},{frameId:0});
      label.textContent = reply?.result?.message || reply?.error || "未识别商品，请检查页面或验证提示。";
    } catch { label.textContent = "请刷新 Amazon 页面后重试。"; }
    finally { startingCurrent = false; }
    return;
  }
  if (activeTab?.id == null || !pageReady) {
    document.getElementById("bulk-state").textContent = "请先打开 Shopee 或 SHEIN 商品列表页";
    return;
  }
  const categoryPage = bulkSnapshot.mode === "category_page";
  const currentTask = action === "start" && queue.currentListingTask(activeTab);
  if (currentTask) {
    if (!platformReady || bulkSnapshot.status === "blocked" ||
        (bulkSnapshot.status === "running" && !categoryPage) || startingCurrent || startedCurrentTab === activeTab.id) return;
    startingCurrent = true;
    renderBulk(bulkSnapshot);
    const tab = activeTab;
    const id = crypto.randomUUID();
    try {
      await chrome.storage.session.set({ [queue.CURRENT_TASK_PREFIX + id]: currentTask });
      await chrome.tabs.create({
        url: chrome.runtime.getURL("queue.html") + "?current=" + id,
        active: false, windowId: tab.windowId, index: tab.index + 1
      });
      startedCurrentTab = tab.id;
      renderBulk(bulkSnapshot);
    } catch (_) {
      document.getElementById("bulk-state").textContent = "无法打开自动翻页任务，请重新打开插件后再试。";
      document.getElementById("bulk-state").className = "muted bad";
    } finally {
      startingCurrent = false;
    }
    return;
  }
  if (action === "start" && (["blocked", "running"].includes(bulkSnapshot.status) ||
      (categoryPage && bulkSnapshot.status === "done"))) return;
  if (action === "start" && !platformReady) {
    document.getElementById("bulk-state").textContent = "本地平台未连接，请打开桌面快捷方式";
    return;
  }
  const input = document.getElementById("bulk-max");
  const maxItems = Math.min(6000, Math.max(20, Number(input.value) || 3000));
  input.value = maxItems;
  if (!categoryPage) await chrome.storage.local.set({ bulkMaxItems: maxItems });
  const resume = action === "start" && ["stopped", "error"].includes(bulkSnapshot.status) && Number(bulkSnapshot.nextOffset || 0) > 0;
  try {
    const response = await chrome.tabs.sendMessage(activeTab.id, {
      type: "LATAM_BULK_COMMAND",
      command: {
        action: categoryPage && action === "start" ? "save_category" : action,
        maxItems,
        resume,
        startOffset: resume ? Number(bulkSnapshot.nextOffset || 0) : 0,
        captured: resume ? Number(bulkSnapshot.captured || 0) : 0,
        sourceKey: resume ? bulkSnapshot.sourceKey : ""
      }
    }, { frameId: 0 });
    if (!response?.ok) throw new Error("Missing command acknowledgement");
    document.getElementById("bulk-state").textContent = action === "stop"
      ? "正在暂停…" : categoryPage ? "正在保存本页…" : "命令已发送，正在准备…";
  } catch (_) {
    document.getElementById("bulk-state").textContent = "请刷新当前商品列表页面后再试一次";
    document.getElementById("bulk-state").className = "muted bad";
  }
}

document.getElementById("amazon-once").onclick = () => sendBulkCommand("once");
document.getElementById("bulk-start").addEventListener("click", () => sendBulkCommand("start"));
document.getElementById("bulk-stop").addEventListener("click", () => sendBulkCommand("stop"));
document.getElementById("bulk-max").addEventListener("change", async (event) => {
  const value = Math.min(6000, Math.max(20, Number(event.target.value) || 3000));
  event.target.value = value;
  await chrome.storage.local.set({ bulkMaxItems: value });
});
document.getElementById("queue").addEventListener("click", async () => {
  const tabs = await chrome.tabs.query({ url: "http://127.0.0.1/*" });
  const candidates = tabs.filter(tab => tab.url?.startsWith(LOCAL_URL + "/") && new URL(tab.url).pathname === "/");
  candidates.sort((a,b) => Number(b.url.includes("page=batch")) - Number(a.url.includes("page=batch")));
  for (const tab of candidates) {
    if (!await chrome.tabs.sendMessage(tab.id, { type: "LEIDA_OPEN_BATCH" }, { frameId: 0 }).catch(() => false)) continue;
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
    return;
  }
  await chrome.tabs.create({ url: LOCAL_URL + "/?page=batch" });
});
document.getElementById("shopee-home").addEventListener("click", () => chrome.tabs.create({ url: SHOPEE_HOME }));
document.getElementById("dashboard").addEventListener("click", () => chrome.tabs.create({ url: LOCAL_URL + "/?page=products" }));

async function refreshLoop() {
  try {
    await refresh();
  } catch (_) {
    document.getElementById("bulk-start").disabled = true;
    setStatus("page", "请重新打开插件查看状态", false);
  } finally {
    setTimeout(refreshLoop, 1200);
  }
}

function showQueueSummary(value) {
  const summary = document.getElementById("queue-summary");
  const entries = value?.entries || [];
  summary.hidden = !entries.length;
  if (!entries.length) return;
  const done = entries.filter(entry => entry.status === "done").length;
  const labels = { running: "采集中", paused: "已暂停", stopped: "已停止", done: "已完成", idle: "待开始" };
  summary.dataset.state = value.status;
  summary.textContent = `${value.needsReview ? "需处理" : labels[value.status] || "待开始"} · ${done}/${entries.length}`;
}

function showRecheck(s={}) {
  const button=document.getElementById("recheck-toggle");
  button.textContent=s.enabled?"暂停复查":s.until?"继续复查":"开启复查";
  button.onclick=async()=>{
    button.disabled=true;
    try { await chrome.runtime.sendMessage({type:"LEIDA_RECHECK",enabled:!s.enabled}); }
    finally { button.disabled=false; }
  };
  const cycle=s.days ? s.days+" 天周期 · "+s.total+" 件 · 已处理 "+s.index+" 页 · 回报 "+s.checked+" 条次 · " : "";
  document.getElementById("recheck-note").textContent=cycle+(s.note||"每日复查，超过 2,880 件改为 3 天轮查");
}
chrome.storage.local.get("leidaRecheck").then(data=>showRecheck(data.leidaRecheck));
const queueKey = "latamShopeeQueueV1";
chrome.storage.local.get(queueKey).then(data => showQueueSummary(data[queueKey]));
chrome.storage.onChanged?.addListener((changes, area) => {
  if (area === "local" && changes.leidaRecheck) showRecheck(changes.leidaRecheck.newValue);
  if (area === "local" && changes[queueKey]) showQueueSummary(changes[queueKey].newValue);
});
refreshLoop();
