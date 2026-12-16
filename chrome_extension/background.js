"use strict";

importScripts("queue_core.js", "review_core.js", "review_jobs.js");

const API_URL = "http://127.0.0.1:8765/api/capture";
const queue = globalThis.LatAmQueue;
importScripts("recheck.js");

async function refreshProducts(data, sender) {
  const listing = queue.listingEntry(data?.page_url);
  if (!listing || sender.frameId !== 0 || !Number.isInteger(sender.tab?.id)) return false;
  const key = queue.REFRESH_TARGET_KEY;
  const target = (await chrome.storage.session.get(key))[key];
  if (target?.tabId !== sender.tab.id || target.listingKey !== listing.key) return false;
  const owner = await chrome.tabs.get(target.ownerTabId).catch(() => null);
  const validOwner = owner?.url === chrome.runtime.getURL("queue.html") ||
    (target.embedded && owner?.url?.startsWith("http://127.0.0.1:8765/"));
  return validOwner &&
    Boolean(queue.listingReceipt(data.source_url, data.page_url, data.payload));
}

async function updateState(result) {
  const current = await chrome.storage.local.get({
    captureCount: 0,
    productCount: 0,
    reviewCount: 0,
    lastCapture: null,
    lastError: null
  });
  const next = {
    captureCount: current.captureCount + 1,
    productCount: current.productCount + Number(result.products || 0) - Number(result.skipped_products || 0),
    reviewCount: current.reviewCount + Number(result.reviews || 0),
    lastCapture: new Date().toISOString(),
    lastError: null
  };
  await chrome.storage.local.set(next);
  await chrome.action.setBadgeBackgroundColor({ color: "#198754" });
  await chrome.action.setBadgeText({ text: String(Math.min(next.captureCount, 99)) });
}

async function recordError(message) {
  await chrome.storage.local.set({ lastError: String(message), lastErrorAt: new Date().toISOString() });
  await chrome.action.setBadgeBackgroundColor({ color: "#d83d27" });
  await chrome.action.setBadgeText({ text: "!" });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "LEIDA_BATCH_OWNER" && sender.url === chrome.runtime.getURL("queue.html") &&
      sender.tab?.url?.startsWith("http://127.0.0.1:8765/")) {
    sendResponse({ id: sender.tab.id });
    return false;
  }
  if (message?.type === "LEIDA_RECHECK" && sender.url === chrome.runtime.getURL("popup.html")) {
    recheck.toggle(message.enabled === true).then(()=>sendResponse({ok:true})).catch(()=>sendResponse({ok:false}));
    return true;
  }
  if (message?.type === "LATAM_BULK_STATUS") {
    (async () => {
      const data = message.data && typeof message.data === "object" ? message.data : {};
      if (data.status === "blocked" && sender.tab?.id && sender.tab.id === await recheck.worker()) await recheck.blocked();
      await chrome.storage.local.set({ bulkStatus: data });
      if (data.status === "running") {
        await chrome.action.setBadgeBackgroundColor({ color: "#2b6cb0" });
        await chrome.action.setBadgeText({ text: String(Math.min(Number(data.page || 0), 99)) });
      } else if (data.status === "done") {
        await chrome.action.setBadgeBackgroundColor({ color: "#198754" });
        await chrome.action.setBadgeText({ text: "✓" });
      }
      sendResponse({ ok: true });
    })();
    return true;
  }
  if (message?.type !== "LATAM_CAPTURE") return false;

  (async () => {
    try {
      const auto = sender.tab?.id && sender.tab.id === await recheck.worker();
      const response = await fetch(API_URL, {
        method: "POST",
        signal: message.data?.source_url?.endsWith("/__leida__/amazon/public") ? AbortSignal.timeout(20000) : undefined,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...message.data, recheck: Boolean(auto), refresh_products: !auto && await refreshProducts(message.data, sender) })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.detail || `Local API returned ${response.status}`);
      sendResponse({ ok: true, result });
      if (auto) await recheck.receipt(sender,message.data,result);
      await updateState(result);
    } catch (error) {
      await recordError(error.message || error);
      sendResponse({ ok: false, error: String(error.message || error) });
    }
  })();
  return true;
});

