(() => {
  "use strict";
  const EVENT_NAME = "LATAM_COLLECTOR_CAPTURE_V1";
  const CAPTURE_RESULT_EVENT = "LATAM_COLLECTOR_CAPTURE_RESULT_V1";
  const BULK_COMMAND_EVENT = "LATAM_COLLECTOR_BULK_COMMAND_V1";
  const BULK_STATUS_EVENT = "LATAM_COLLECTOR_BULK_STATUS_V1";
  const queue = globalThis.LatAmQueue;
  const reviews = globalThis.LatAmReviews;
  const productCards = globalThis.LatAmProductCards;
  let pageStatus = null;
  let salesReading = null;
  let listReceipt = null;
  let listSequence = 0;
  let retryCapture = null;
  const reviewReceipts = [];
  let reviewSequence = 0;
  let reviewIssue = "";
  let publicObservation = null;
  let scanTimer = 0;
  globalThis.LatAmReviewObserver = {
    get sequence() { return reviewSequence; },
    get receipts() { return reviewReceipts; },
    get issue() { return reviewIssue; }
  };

  function dispatchCommand(command) {
    document.dispatchEvent(new CustomEvent(BULK_COMMAND_EVENT, { detail: JSON.stringify(command) }));
  }

  function readMainStatus() {
    pageStatus = null;
    dispatchCommand({ action: "status" });
    return pageStatus;
  }

  function queuePageState() {
    const listing = queue?.listingEntry(globalThis.location?.href);
    const scope = listing?.scope;
    const current = readMainStatus();
    const status = current && scope ? { ...current, platform: "shopee" } : current;
    return {
      scope, key: listing?.key, pageIndex: listing?.pageIndex, status,
      receipt: listing && listing.key === listReceipt?.listingKey &&
        listing.pageIndex === listReceipt.pageIndex ? listReceipt : null
    };
  }

  async function forwardCapture(data) {
    const { capture_id: captureId, page_url: pageUrl, ...capture } = data;
    const reviewing = reviews?.productPage(pageUrl);
    let reviewReceipt = null;
    if (reviewing && reviews.sameProduct(location.href, reviewing) && reviews.reviewListResponse(capture.source_url)) {
      reviewReceipt = { sequence: ++reviewSequence, phase: "saving", batch: null };
      reviewReceipts.push(reviewReceipt);
      if (reviewReceipts.length > 16) reviewReceipts.shift();
    }
    const list = queue?.listingReceipt(capture.source_url, pageUrl, capture.payload);
    let observation = null;
    const current = list && queue.listingEntry(globalThis.location?.href);
    if (list && list.listingKey === current?.key && list.pageIndex === current.pageIndex) {
      observation = {
        ...list, id: `${performance.timeOrigin}:${++listSequence}`, phase: "saving"
      };
      listReceipt = observation;
      retryCapture = data;
    }
    let products = 0;
    let skipped = 0;
    let result = null;
    try {
      const categoryContext = productCards?.categoryContext(document, pageUrl) || [];
      const response = await chrome.runtime.sendMessage({
        type: "LATAM_CAPTURE", data: { ...capture, page_url: pageUrl, category_context: categoryContext }
      });
      if (response?.ok) {
        result = response.result;
        products = Number(response.result?.products) || 0;
        skipped = Number(response.result?.skipped_products) || 0;
        if (result?.platform === "shopee" && result.sales_counts && products && pageUrl) {
          const source = capture.source_url.includes("__latam_collector_dom__") ? "页面卡片" :
            /pdp\/get_pc|item\/get/.test(capture.source_url) ? "详情响应" : "列表响应";
          const page = pageUrl.split("#")[0];
          const samePage = salesReading?.page === page;
          // A delayed redraw with a rounded card count must not replace the
          // more informative list response for the same page in the popup.
          const fallback = samePage && source === "页面卡片" && salesReading.source !== source &&
            (salesReading.historical || salesReading.monthly) &&
            !(result.sales_counts.monthly && !salesReading.monthly);
          if (!fallback && (!samePage || result.sales_counts.historical || result.sales_counts.monthly ||
              !(salesReading.historical || salesReading.monthly))) {
            salesReading = { ...result.sales_counts, source, products, page };
          }
        }
        if (reviewReceipt) {
          reviewReceipt.batch = response.result?.review_batch;
          reviewReceipt.phase = reviewReceipt.batch ? "saved" : "unlinked";
        }
        if (observation) {
          observation.saved = products - skipped;
          observation.added = Number(response.result?.new_products) || 0;
          observation.skipped = skipped;
          observation.refreshProducts = response.result?.refresh_products === true;
          observation.phase = products > 0 || observation.count === 0 ? "saved" : "error";
          if (observation === listReceipt && observation.phase === "saved") {
            retryCapture = null;
            chrome.runtime.sendMessage({type:"LEIDA_RECEIPT"}).catch(()=>{});
          }
        }
      }
    } catch (_) {
      // A reloaded extension or unavailable local service might not respond.
    }
    if (observation?.phase === "saving") observation.phase = "error";
    if (reviewReceipt?.phase === "saving") reviewReceipt.phase = "error";
    if (Number.isSafeInteger(captureId)) {
      document.dispatchEvent(new CustomEvent(CAPTURE_RESULT_EVENT, {
        detail: JSON.stringify({ captureId, products, skipped })
      }));
    }
    return result;
  }

  function observationForTab() {
    const entry = publicObservation;
    if (entry?.href !== location.href) return null;
    const found = new Set([...entry.accepted.keys(), ...entry.pending.keys()]).size;
    return { found, added: entry.added, skipped: entry.accepted.size - entry.added, priceChanges: entry.priceChanges,
      waiting: entry.pending.size, error: entry.retryAt > Date.now() };
  }

  function scheduleProductScan() {
    if (!productCards || scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = 0;
      scanProductsOnPage();
    }, 1200);
  }

  async function scanProductsOnPage() {
    const page = productCards.publicPage(location.href);
    if (!page || !document.body) return;
    if (publicObservation?.href !== location.href) {
      publicObservation = { href: location.href, accepted: new Map(), pending: new Map(),
        saving: false, retryAt: 0, added: 0, priceChanges: 0 };
    }
    const entry = publicObservation;
    const status = readMainStatus();
    if (!status || ["blocked", "running"].includes(status.status) ||
        reviews.pageIssue(location.href, document.body.innerText)) return;
    const stamp = new Date().toISOString();
    for (const [key, product] of productCards.scan(document, page)) {
      const value = product.price_brl;
      const price = Number.isFinite(value) && value > 0 ? value : null;
      const previous = entry.pending.get(key) || entry.accepted.get(key);
      // Sales can arrive after the price (or change while the price is unchanged).
      // Missing values during a redraw do not constitute a new reading.
      const total = product.historical_sold ?? product.historical_sold_text;
      const rating = product.item_rating?.rating_star;
      const reviewCount = product.item_rating?.rating_count?.[0];
      const monthly = product.monthly_sold ?? product.monthly_sold_text;
      if (!previous || (price !== null && previous.price !== price) ||
          (rating != null && rating !== previous.rating) || (reviewCount != null && reviewCount !== previous.reviewCount) ||
          (total != null && total !== previous.total) || (monthly != null && monthly !== previous.monthly)) {
        entry.pending.set(key, { product, price: price ?? previous?.price, stamp,
          rating: rating ?? previous?.rating, reviewCount: reviewCount ?? previous?.reviewCount,
          total: total ?? previous?.total, monthly: monthly ?? previous?.monthly });
      }
    }
    if (entry.saving || entry.retryAt > Date.now() || !entry.pending.size) return;
    const batchStamp = entry.pending.values().next().value.stamp;
    const batch = [...entry.pending].filter(([, reading]) => reading.stamp === batchStamp).slice(0, 100);
    entry.saving = true;
    const result = await forwardCapture({
      source_url: page.url.origin + productCards.SOURCE,
      page_url: productCards.sourcePage(page),
      captured_at: batchStamp,
      payload: productCards.payload(page.platform, batch.map(([, reading]) => reading.product))
    });
    entry.saving = false;
    if (!result || result.products !== batch.length) {
      entry.retryAt = Date.now() + 12000;
      setTimeout(scheduleProductScan, 12000);
      return;
    }
    entry.retryAt = 0;
    entry.added += Number(result.new_products) || 0;
    entry.priceChanges += Number(result.price_changes) || 0;
    for (const [key, reading] of batch) {
      if (entry.pending.get(key) === reading) entry.pending.delete(key);
      const { price, total, monthly, rating, reviewCount } = reading;
      entry.accepted.set(key, { price, total, monthly, rating, reviewCount });
    }
    if (entry.pending.size) scheduleProductScan();
  }

  function saveVisibleCards(receipt) {
    if (["saving", "error"].includes(receipt?.phase)) return;
    const pageUrl = location.href;
    const payload = queue.listingCards(document, pageUrl);
    if (!payload.items.length) return;
    const sourceUrl = new URL(queue.CARD_SOURCE, queue.HOME).href;
    const cards = queue.listingReceipt(sourceUrl, pageUrl, payload);
    if (cards && cards.fingerprint !== receipt?.fingerprint) {
      forwardCapture({ source_url: sourceUrl, page_url: pageUrl, payload });
    }
  }

  document.addEventListener(EVENT_NAME, (event) => {
    try {
      const data = JSON.parse(event.detail);
      if (!data || typeof data !== "object") return;
      const url = new URL(String(data.source_url || ""));
      const host = url.hostname.toLowerCase();
      const allowed = host === "shopee.com.br" || host.endsWith(".shopee.com.br");
      if (!allowed) return;
      forwardCapture(data);
    } catch (_) {
      // Discard malformed page events.
    }
  });

  document.addEventListener("LATAM_COLLECTOR_REVIEW_ISSUE_V1", (event) => {
    try {
      const data = JSON.parse(event.detail);
      const page = reviews?.productPage(data.page);
      if (page && reviews.sameProduct(location.href, page)) reviewIssue = String(data.message || "").slice(0, 180);
    } catch {
      // Ignore incomplete observations.
    }
  });

  document.addEventListener(BULK_STATUS_EVENT, (event) => {
    try {
      const data = JSON.parse(event.detail || "{}");
      if (data.snapshot === true) {
        pageStatus = data;
        return;
      }
      chrome.runtime.sendMessage({ type: "LATAM_BULK_STATUS", data });
      scheduleProductScan();
    } catch (_) {
      // Discard malformed progress events.
    }
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "LATAM_GET_SHOPEE_STATUS") {
      let status = readMainStatus();
      if (status?.status === "idle" && queue.listingCards(document, location.href).items.length) {
        status = { platform: "shopee", status: "ready", message: "已识别公开商品卡片" };
      }
      sendResponse({ ok: status !== null, status: status && { ...status, recognition: observationForTab(),
        salesReading: salesReading?.page === location.href.split("#")[0] ? salesReading : null } });
      return false;
    }
    if (message?.type === "LATAM_QUEUE_CATEGORIES") {
      const { scope, status } = queuePageState();
      const blocked = status?.status === "blocked";
      const links = !blocked && scope && scope === message.scope
        ? productCards?.categoryContext(document, location.href, true) : [];
      sendResponse({ scope, blocked, links: links || [] });
      return false;
    }
    if (message?.type === "LATAM_QUEUE_STATUS") {
      sendResponse(queuePageState());
      return false;
    }
    if (message?.type === "LATAM_QUEUE_PREPARE") {
      const { scope, key, pageIndex, receipt, status } = queuePageState();
      const healthy = scope && scope === message.scope && (!message.listingKey || key === message.listingKey) &&
        pageIndex === message.pageIndex &&
        status && status.status !== "blocked" &&
        (status.status !== "running" || status.mode === "category_page");
      if (healthy) {
        if (message.cards === true) {
          saveVisibleCards(receipt);
        } else if (receipt?.phase === "error" && retryCapture &&
            (status.mode !== "category_page" || receipt.kind === "cards")) {
          forwardCapture(retryCapture);
        } else {
          dispatchCommand({ action: "queue_prepare" });
        }
      }
      sendResponse({ ok: Boolean(healthy) });
      return false;
    }
    if (message?.type === "LATAM_QUEUE_NEXT") {
      const { scope, key, receipt, status } = queuePageState();
      if (!status || status.status === "blocked") {
        sendResponse({ action: "pause", message: status?.message || "请检查 Shopee 页面", needsReview: true });
        return false;
      }
      if (!scope || scope !== message.scope || (message.listingKey && key !== message.listingKey) ||
          receipt?.pageIndex !== message.pageIndex ||
          !receipt || receipt.id !== message.receiptId || receipt.phase !== "saved" ||
          (status.status === "running" && status.mode !== "category_page")) {
        sendResponse({ action: "pause", message: "商品列表已发生变化，请检查采集标签页", needsReview: true });
        return false;
      }
      const pagination = queue.listingPagination(document, location.href);
      if (pagination.action === "next") {
        sendResponse({ action: "clicked" });
        pagination.control.click();
      } else if (pagination.action === "end" || receipt.lastPage) {
        sendResponse({ action: "end" });
      } else {
        sendResponse({ action: "waiting" });
        if (message.lookForPagination && document.scrollingElement) {
          document.scrollingElement.scrollTop = document.scrollingElement.scrollHeight;
        }
      }
      return false;
    }
    if (message?.type !== "LATAM_BULK_COMMAND") return false;
    dispatchCommand(message.command || {});
    sendResponse({ ok: true });
    return false;
  });

  if (productCards) {
    const startProductObserver = () => {
      new MutationObserver(scheduleProductScan).observe(document.documentElement, {
        childList: true, subtree: true, characterData: true, attributes: true,
        attributeFilter: ["href", "src", "srcset", "data-src", "data-original", "alt", "title", "content", "hidden", "aria-hidden"]
      });
      scheduleProductScan();
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", startProductObserver, { once: true });
    else startProductObserver();
    window.addEventListener("popstate", scheduleProductScan);
    window.addEventListener("pageshow", scheduleProductScan);
  }
})();

