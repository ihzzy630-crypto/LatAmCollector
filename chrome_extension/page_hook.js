(() => {
  "use strict";
  if (window.__LATAM_COLLECTOR_HOOKED__) return;
  window.__LATAM_COLLECTOR_HOOKED__ = true;

  const EVENT_NAME = "LATAM_COLLECTOR_CAPTURE_V1";
  const CAPTURE_RESULT_EVENT = "LATAM_COLLECTOR_CAPTURE_RESULT_V1";
  const BULK_COMMAND_EVENT = "LATAM_COLLECTOR_BULK_COMMAND_V1";
  const BULK_STATUS_EVENT = "LATAM_COLLECTOR_BULK_STATUS_V1";
  const REVIEW_ISSUE_EVENT = "LATAM_COLLECTOR_REVIEW_ISSUE_V1";
  const SHOPEE_MARKERS = ["search_items", "recommend_v2", "get_ratings", "item/get", "pdp/get_pc"];
  const MAX_TEXT_LENGTH = 12 * 1024 * 1024;
  const SHOPEE_INTERVAL_MS = 3000;
  const SHOPEE_STOP_KEY = "LATAM_COLLECTOR_SHOPEE_STOP_V1";
  let lastSearchUrl = "";
  let lastSearchPage = "";
  let lastSearchTotal = 0;
  let shopeeCategory = null;
  let shopeeCaptureId = 0;
  let shopeeBlocked = false;
  let shopeeCheckpoint = null;
  let heldSearchList = null;
  let shopeeController = null;
  let bulkRunId = 0;
  let bulkRunning = false;
  let bulkProgress = {
    status: "idle", platform: "", page: 0, captured: 0,
    total: 0, nextOffset: 0, message: "等待商品列表页面"
  };

  function platformFromUrl(url) {
    try {
      const host = new URL(String(url || location.href), location.href).hostname.toLowerCase();
      if (host === "shopee.com.br" || host.endsWith(".shopee.com.br")) return "shopee";
    } catch (_) {}
    return "";
  }

  function isSupportedUrl(url) {
    try {
      const parsed = new URL(String(url), location.href);
      const href = parsed.href.toLowerCase();
      return platformFromUrl(parsed.href) === "shopee" && SHOPEE_MARKERS.some((part) => href.includes(part));
    } catch (_) {
      return false;
    }
  }

  function isShopeeSearchUrl(url) {
    return platformFromUrl(url) === "shopee" && String(url).toLowerCase().includes("search_items");
  }

  function currentPage() {
    return location.href.split("#", 1)[0];
  }

  function hasShopeeSearch() {
    return Boolean(lastSearchUrl && lastSearchPage === currentPage());
  }

  function isShopeeCategoryPage() {
    if (/-cat\.\d+(?:\.\d+)*\/?$/i.test(location.pathname) || /^\/category\/[^/]+/i.test(location.pathname)) return true;
    const text = String(document.body?.innerText || "").slice(0, 16000).toLowerCase();
    return text.includes("todas as categorias") && text.includes("classificar por");
  }

  function shopeePageIssue(text, path = "") {
    const message = String(text || "").slice(0, 16000).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").toLowerCase();
    if (/^\/verify\/traffic\/error(?:\/|$)/i.test(path) ||
        (message.includes("página indisponível") && message.includes("algo deu errado"))) {
      return "显示“页面不可用（Página indisponível）”";
    }
    if (/^\/(?:risk\/)?(?:captcha|verify|verification|challenge)(?:\/|$)/i.test(path) ||
        /verifi(?:que|car) (?:se|que) você é humano|verify (?:that )?you are human/.test(message)) {
      return "要求人工验证";
    }
    if (/^\/(?:buyer\/)?(?:login|signin)(?:\/|$)/i.test(path)) return "要求登录";
    return "";
  }

  function currentShopeeIssue() {
    return shopeePageIssue(document.body?.innerText, location.pathname);
  }

  function shopeeResponseIssue(requestUrl, finalUrl, status) {
    if (platformFromUrl(location.href) !== "shopee" ||
        platformFromUrl(requestUrl) !== "shopee" || !isSupportedUrl(requestUrl)) return "";
    if (status === 401) return "返回 HTTP 401（需要登录）";
    if (status === 403) return "返回 HTTP 403（拒绝访问）";
    if (status === 429) return "返回 HTTP 429（请求过多）";
    if (status >= 500 && status < 600 && isShopeeSearchUrl(requestUrl)) {
      return "商品列表服务异常（HTTP " + status + "）";
    }
    if (finalUrl && platformFromUrl(finalUrl) === "shopee") {
      return shopeePageIssue("", new URL(finalUrl, location.href).pathname);
    }
    return "";
  }

  function shopeeListIssue(url, payload) {
    const error = payload?.error;
    return isShopeeSearchUrl(url) && error && error !== "0" ? "返回商品列表错误" : "";
  }

  function stopShopee(reason) {
    if (shopeeBlocked) return;
    shopeeBlocked = true;
    bulkRunning = false;
    bulkRunId += 1;
    shopeeController?.abort();

    const { page, captured, nextOffset, sourceKey, total, maxItems } = shopeeCheckpoint || bulkProgress;
    shopeeCheckpoint = { page, captured, nextOffset, sourceKey, total, maxItems };
    try { sessionStorage.setItem(SHOPEE_STOP_KEY, JSON.stringify(shopeeCheckpoint)); } catch (_) {}
    emitBulkStatus("blocked", {
      ...shopeeCheckpoint,
      platform: "shopee",
      message: `Shopee ${reason}，采集已暂停。请手动打开正常的商品列表。`
    });
  }

  function productCount(payload) {
    if (Array.isArray(payload?.items)) return payload.items.length;
    if (Array.isArray(payload?.data?.units)) return payload.data.units.length;
    if (Array.isArray(payload?.data?.products)) return payload.data.products.length;
    return 0;
  }

  function pageSignature(payload) {
    let nodes = [];
    if (Array.isArray(payload?.items)) nodes = payload.items;
    else if (Array.isArray(payload?.data?.units)) nodes = payload.data.units.map((unit) => unit?.item || unit);
    else if (Array.isArray(payload?.data?.products)) nodes = payload.data.products;
    const ids = nodes.map((node) => {
      const data = node?.item_data || node?.item_basic || node || {};
      return data.itemid ?? data.item_id ?? data.goods_id ?? data.product_id ?? "";
    }).filter(Boolean);
    return ids.length ? ids.slice(0, 5).concat(ids.slice(-5)).join("|") : "";
  }

  function totalCount(payload) {
    const candidates = [payload?.total_count, payload?.data?.total_count, payload?.data?.total];
    for (const value of candidates) {
      const number = Number(value);
      if (Number.isFinite(number) && number >= 0) return number;
    }
    return 0;
  }

  function searchKey(url) {
    try {
      const parsed = new URL(String(url), location.href);
      for (const name of ["newest", "extra_params", "view_session_id"]) parsed.searchParams.delete(name);
      parsed.searchParams.sort();
      return parsed.pathname + "?" + parsed.searchParams.toString();
    } catch (_) {
      return "";
    }
  }

  function dispatchBulkStatus(progress) {
    document.dispatchEvent(new CustomEvent(BULK_STATUS_EVENT, { detail: JSON.stringify(progress) }));
  }

  function emitBulkStatus(status, extra = {}) {
    bulkProgress = { ...bulkProgress, ...extra, status, updatedAt: new Date().toISOString() };
    dispatchBulkStatus(bulkProgress);
  }

  function rememberSearch(url, payload) {
    if (!isShopeeSearchUrl(url)) return;
    if (!productCount(payload)) {
      if (!bulkRunning) {
        lastSearchUrl = "";
        lastSearchTotal = 0;
        const progress = shopeeCheckpoint || { total: 0, page: 0, captured: 0, nextOffset: 0, sourceKey: "" };
        emitBulkStatus(shopeeCheckpoint ? "blocked" : "idle", {
          ...progress,
          platform: "shopee", message: "当前搜索没有返回商品，请打开有商品的分类页或搜索结果页"
        });
      }
      return;
    }
    const previousKey = searchKey(lastSearchUrl);
    const nextKey = searchKey(url);
    if (previousKey && previousKey !== nextKey) lastSearchTotal = 0;
    lastSearchUrl = String(url);
    lastSearchPage = currentPage();
    lastSearchTotal = totalCount(payload) || lastSearchTotal;
    if (!bulkRunning) {
      const progress = shopeeCheckpoint || (bulkProgress.status === "stopped" ? bulkProgress : null);
      const resume = progress?.sourceKey === nextKey && progress.nextOffset > 0;
      const message = lastSearchTotal ? `已识别 Shopee 列表，共约 ${lastSearchTotal} 件` : "已识别 Shopee 商品列表";
      emitBulkStatus(resume ? "stopped" : "ready", {
        platform: "shopee", total: lastSearchTotal, sourceKey: nextKey,
        page: resume ? progress.page : 0,
        captured: resume ? progress.captured : 0,
        nextOffset: resume ? progress.nextOffset : 0,
        message: resume ? `已读取 ${progress.captured} 件，可手动继续` : message
      });
    }
  }

  function sendCapture(url, payload, captureId, pageUrl = currentPage(), capturedAt = new Date().toISOString()) {
    document.dispatchEvent(new CustomEvent(EVENT_NAME, {
      detail: JSON.stringify({
        source_url: String(url), captured_at: capturedAt, payload, capture_id: captureId,
        page_url: pageUrl
      })
    }));
  }

  function saveShopeeCategory(category) {
    if (!category || shopeeBlocked || category.status === "running" || category.status === "done") return;
    category.captureId = ++shopeeCaptureId;
    category.status = "running";
    sendCapture(category.url, category.payload, category.captureId, category.pageUrl, category.capturedAt);
  }

  function rememberShopeeCategory(url, payload) {
    if (bulkRunning || !/\/recommend_v2\/?$/i.test(new URL(url, location.href).pathname) || !isShopeeCategoryPage()) return false;
    if ((payload.error && payload.error !== "0") || !Array.isArray(payload.data?.units)) return false;
    const products = new Set();
    for (const unit of payload.data.units) {
      const item = unit?.item;
      const data = item?.item_data || item?.item_basic || item;
      const shopId = data?.shopid ?? data?.shop_id ?? item?.shopid;
      const itemId = data?.itemid ?? data?.item_id ?? item?.itemid;
      if (shopId && itemId) products.add(`${shopId}:${itemId}`);
    }
    if (!products.size) return false;
    shopeeCategory = {
      pageUrl: currentPage(), url, payload, capturedAt: new Date().toISOString(), count: products.size, saved: 0, status: "ready"
    };
    if (!shopeeCheckpoint) saveShopeeCategory(shopeeCategory);
    return true;
  }

  function currentShopeeCategory() {
    return !hasShopeeSearch() && shopeeCategory?.pageUrl === currentPage() ? shopeeCategory : null;
  }

  function shopeeStatusForTab() {
    if (shopeeBlocked || bulkRunning) return bulkProgress;
    const category = currentShopeeCategory();
    if (!category) {
      if (lastSearchUrl && !hasShopeeSearch() && !shopeeCheckpoint) {
        return { platform: "shopee", status: "idle", message: "等待当前页的商品列表" };
      }
      return bulkProgress;
    }
    const messages = {
      ready: `已识别本页 ${category.count} 件商品，可以保存到选品雷达`,
      running: `已识别本页 ${category.count} 件商品，正在入库`,
      done: category.skipped
        ? `本页入库 ${category.saved} 件，跳过 ${category.skipped} 件已采集商品`
        : `本页 ${category.saved} 件商品已入库`,
      error: `已识别本页 ${category.count} 件商品，入库未成功，可重试保存`
    };
    return {
      platform: "shopee", mode: "category_page", status: category.status,
      captured: category.saved, total: category.count, message: messages[category.status]
    };
  }

  document.addEventListener(CAPTURE_RESULT_EVENT, (event) => {
    try {
      const { captureId, products, skipped } = JSON.parse(event.detail || "{}");
      const category = shopeeCategory;
      if (!category || shopeeBlocked || category.captureId !== captureId || category.status !== "running") return;
      if (Number.isInteger(products) && products > 0) {
        category.skipped = Number(skipped) || 0;
        category.saved = products - category.skipped;
        category.status = "done";
        category.payload = null;
      } else {
        category.status = "error";
      }
    } catch (_) {}
  });

  function isReviewRequest(url) {
    if (!isSupportedUrl(url)) return false;
    const path = new URL(String(url), location.href).pathname.toLowerCase().replace(/\/$/, "");
    return path.endsWith("/get_ratings") || path.endsWith("/abccommentinfo/query") ||
      path.endsWith("/get_goods_comment_offset") || path.endsWith("/get_goods_review_detail");
  }

  function reviewIssue(page, message) {
    document.dispatchEvent(new CustomEvent(REVIEW_ISSUE_EVENT, { detail: JSON.stringify({ page, message }) }));
  }

  function reviewHttpIssue(url, status, page) {
    if (!isReviewRequest(url) || ![401, 403, 429].includes(status)) return false;
    reviewIssue(page, status === 429 ? "平台评论请求过多（HTTP 429）" : "平台拒绝了评论请求（HTTP " + status + "）");
    return true;
  }

  function publish(url, payload, page = currentPage()) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return;
    if (isReviewRequest(url) && ((payload.error && payload.error !== "0") || payload.success === false)) {
      reviewIssue(page, "平台返回了评论读取错误");
      return;
    }
    const isShopee = platformFromUrl(location.href) === "shopee" && platformFromUrl(url) === "shopee";
    if (isShopee) {
      const issue = currentShopeeIssue() || shopeeListIssue(url, payload);
      if (issue) stopShopee(issue);
      if (shopeeBlocked) return;
      if (page === currentPage()) {
        rememberSearch(url, payload);
        if (rememberShopeeCategory(url, payload)) return;
      }
      // A paused list belongs to this tab, but must not suppress a normal product view.
      if (shopeeCheckpoint) {
        if (page === currentPage() && /^(?:\/product\/\d+\/\d+|\/.*-i\.\d+\.\d+)\/?$/i.test(new URL(page).pathname) &&
            /^\/api\/v\d+\/(?:pdp\/get_pc|item\/get)\/?$/.test(new URL(url, page).pathname)) {
          sendCapture(url, payload, undefined, page);
          return;
        }
        if (hasShopeeSearch() && page === currentPage() && isShopeeSearchUrl(url) && productCount(payload)) {
          heldSearchList = { url, payload, page, capturedAt: new Date().toISOString() };
        }
        return;
      }
    }
    sendCapture(url, payload, undefined, page);
  }

  function delay(milliseconds) {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
  }

  async function runShopeeBulk(command) {
    const pageIssue = currentShopeeIssue();
    if (pageIssue) stopShopee(pageIssue);
    if (shopeeBlocked) return;
    if (!hasShopeeSearch()) {
      if (shopeeCheckpoint) return;
      emitBulkStatus("idle", { platform: "shopee", message: "请先打开 Shopee 分类页或搜索结果页" });
      return;
    }
    if (shopeeCheckpoint) {
      const { nextOffset, captured, sourceKey } = shopeeCheckpoint;
      command = { ...command, resume: true, startOffset: nextOffset, captured, sourceKey };
      shopeeCheckpoint = null;
      try { sessionStorage.removeItem(SHOPEE_STOP_KEY); } catch (_) {}
    }
    const maxItems = Math.min(6000, Math.max(60, Number(command.maxItems) || 3000));
    const baseUrl = new URL(lastSearchUrl, location.href);
    const limit = Math.min(60, Math.max(1, Number(baseUrl.searchParams.get("limit")) || 60));
    const canResume = Boolean(command.resume && command.sourceKey && command.sourceKey === searchKey(lastSearchUrl));
    let offset = canResume ? Math.max(0, Number(command.startOffset) || 0) : 0;
    let captured = canResume ? Math.max(0, Number(command.captured) || 0) : 0;
    let page = Math.floor(offset / limit);
    if (captured >= maxItems) {
      emitBulkStatus("done", { platform: "shopee", page, captured, maxItems, message: `已达到本次上限 ${maxItems} 件` });
      return;
    }
    const currentRunId = ++bulkRunId;
    const controller = new AbortController();
    shopeeController = controller;
    const seenPages = new Set();
    bulkRunning = true;
    emitBulkStatus("running", {
      platform: "shopee", page, captured, total: lastSearchTotal, nextOffset: offset,
      sourceKey: searchKey(lastSearchUrl), maxItems,
      message: canResume ? "正在继续采集…" : "正在从第一批开始采集…"
    });
    try {
      while (bulkRunning && currentRunId === bulkRunId && captured < maxItems) {
        const issue = currentShopeeIssue();
        if (issue) return stopShopee(issue);
        const requestUrl = new URL(baseUrl.href);
        requestUrl.searchParams.set("newest", String(offset));
        requestUrl.searchParams.set("limit", String(limit));
        emitBulkStatus("running", { page: page + 1, captured, nextOffset: offset, message: `正在读取第 ${page + 1} 批…` });
        const response = await originalFetch(requestUrl.href, {
          method: "GET", credentials: "include", signal: controller.signal,
          headers: { "accept": "application/json", "x-api-source": "pc", "x-shopee-language": "pt-BR" }
        });
        if (currentRunId !== bulkRunId) return;
        const responseIssue = shopeeResponseIssue(requestUrl.href, response.url, response.status);
        if (responseIssue) return stopShopee(responseIssue);
        if (!response.ok) return stopShopee(`返回 HTTP ${response.status}`);
        const text = await response.text();
        if (currentRunId !== bulkRunId) return;
        const bodyIssue = currentShopeeIssue() || (/^\s*</.test(text) && shopeePageIssue(text));
        if (bodyIssue) return stopShopee(bodyIssue);
        if (!text || text.length > MAX_TEXT_LENGTH) return stopShopee("返回的列表内容为空或过大");
        const payload = JSON.parse(text);
        const listIssue = shopeeListIssue(requestUrl.href, payload);
        if (listIssue) return stopShopee(listIssue);
        const count = productCount(payload);
        const total = totalCount(payload) || lastSearchTotal;
        if (!count) {
          bulkRunning = false;
          emitBulkStatus("done", { page, captured, total, nextOffset: offset, message: captured ? "后续没有更多商品，采集完成" : "当前接口没有返回商品" });
          return;
        }
        const signature = pageSignature(payload);
        if (signature && seenPages.has(signature)) {
          bulkRunning = false;
          emitBulkStatus("done", { page, captured, total, nextOffset: offset, message: `Shopee 从第 ${page + 1} 批开始重复返回，已保留前 ${captured} 件` });
          return;
        }
        if (signature) seenPages.add(signature);
        publish(requestUrl.href, payload);
        if (currentRunId !== bulkRunId) return;
        captured += count;
        offset += count;
        page += 1;
        emitBulkStatus("running", { page, captured, total, nextOffset: offset, message: `已读取 ${captured} 件，等待下一批…` });
        if ((total && offset >= total) || count < limit || captured >= maxItems) {
          bulkRunning = false;
          emitBulkStatus("done", { page, captured, total, nextOffset: offset, message: total && offset >= total ? "当前列表已全部采集" : `已达到本次上限 ${maxItems} 件` });
          return;
        }
        await delay(SHOPEE_INTERVAL_MS);
      }
    } catch (error) {
      if (currentRunId !== bulkRunId) return;
      stopShopee(error?.name === "SyntaxError" ? "返回了无法读取的列表内容" : "商品列表请求失败");
    } finally {
      if (shopeeController === controller) shopeeController = null;
    }
  }

  async function runBulk(command) {
    if (bulkRunning) {
      emitBulkStatus("running", { message: "批量采集已经在运行" });
      return;
    }
    if (platformFromUrl(location.href) === "shopee") await runShopeeBulk(command);
    else emitBulkStatus("error", { message: "请先打开 Shopee 巴西站商品列表" });
  }

  function prepareShopeeQueue() {
    const issue = currentShopeeIssue();
    if (issue) stopShopee(issue);
    if (shopeeBlocked || bulkRunning) return;
    const category = currentShopeeCategory();
    const search = heldSearchList?.page === currentPage() ? heldSearchList : null;
    if (!category && !search) return;
    shopeeCheckpoint = null;
    heldSearchList = null;
    try { sessionStorage.removeItem(SHOPEE_STOP_KEY); } catch (_) {}
    if (category) saveShopeeCategory(category);
    else sendCapture(search.url, search.payload, undefined, search.page, search.capturedAt);
  }

  document.addEventListener(BULK_COMMAND_EVENT, (event) => {
    try {
      const command = JSON.parse(event.detail || "{}");
      if (command.action === "status") {
        const text = (document.body?.innerText || "").slice(0, 24000);
        if (!shopeeBlocked && platformFromUrl(location.href) === "shopee") {
          const issue = shopeePageIssue(text, location.pathname);
          if (issue) stopShopee(issue);
        }
        const status = shopeeStatusForTab();
        // Reuse the text read for verification. A blank page is not an empty list.
        const empty = /(?:^|\n)\s*(?:no results found|nenhum resultado encontrado|não encontramos resultados|未找到结果|没有找到结果)[.!]?\s*(?:\n|$)/iu.test(text);
        const brokenTitle = /\{\{\s*(?:sub)?category\s*\}\}/i.test(document.title || "");
        dispatchBulkStatus({ ...status, snapshot: true, empty, brokenTitle,
          checkpointOnly: !shopeeBlocked && status.status === "blocked" && Boolean(shopeeCheckpoint) });
      } else if (command.action === "save_category" && platformFromUrl(location.href) === "shopee") {
        const issue = currentShopeeIssue();
        if (issue) stopShopee(issue);
        if (!bulkRunning) saveShopeeCategory(currentShopeeCategory());
      } else if (command.action === "queue_prepare" && platformFromUrl(location.href) === "shopee") {
        prepareShopeeQueue();
      } else if (command.action === "stop") {
        if (shopeeBlocked || shopeeCheckpoint) return;
        bulkRunning = false;
        bulkRunId += 1;
        shopeeController?.abort();
        emitBulkStatus("stopped", { message: "已暂停，可稍后继续" });
      } else if (command.action === "start") {
        runBulk(command);
      }
    } catch (error) {
      emitBulkStatus("error", { message: error?.message || "批量命令无效" });
    }
  });

  async function inspectFetchResponse(response, requestUrl, page) {
    if (reviewHttpIssue(requestUrl, response.status, page)) return;
    const responseIssue = shopeeResponseIssue(requestUrl, response.url, response.status);
    if (responseIssue) return stopShopee(responseIssue);
    const onShopee = platformFromUrl(location.href) === "shopee" && platformFromUrl(response.url) === "shopee";
    if (!isSupportedUrl(response.url) || (onShopee && (shopeeBlocked || !response.ok))) return;
    try {
      const text = await response.clone().text();
      if (!text || text.length > MAX_TEXT_LENGTH) return;
      if (onShopee && /^\s*</.test(text)) {
        const issue = shopeePageIssue(text);
        if (issue) return stopShopee(issue);
      }
      publish(response.url, JSON.parse(text), page);
    } catch (_) {
      // The page must never be interrupted when a response is unreadable.
    }
  }

  const originalFetch = window.fetch;
  window.fetch = function (...args) {
    const page = currentPage();
    const pending = originalFetch.apply(this, args);
    pending.then((response) => inspectFetchResponse(response, args[0]?.url || args[0], page)).catch(() => {});
    return pending;
  };

  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__latamCollectorUrl = String(url || "");
    return originalOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (...args) {
    if (isSupportedUrl(this.__latamCollectorUrl)) {
      const page = currentPage();
      this.addEventListener("load", () => {
        try {
          const finalUrl = this.responseURL || this.__latamCollectorUrl;
          if (reviewHttpIssue(this.__latamCollectorUrl, this.status, page)) return;
          const responseIssue = shopeeResponseIssue(this.__latamCollectorUrl, finalUrl, this.status);
          if (responseIssue) return stopShopee(responseIssue);
          const onShopee = platformFromUrl(location.href) === "shopee" && platformFromUrl(finalUrl) === "shopee";
          if (onShopee && (shopeeBlocked || this.status >= 400)) return;
          let payload;
          if (this.responseType === "json") payload = this.response;
          else if (!this.responseType || this.responseType === "text") {
            if (!this.responseText || this.responseText.length > MAX_TEXT_LENGTH) return;
            const bodyIssue = onShopee && /^\s*</.test(this.responseText) && shopeePageIssue(this.responseText);
            if (bodyIssue) return stopShopee(bodyIssue);
            payload = JSON.parse(this.responseText);
          }
          publish(finalUrl, payload, page);
        } catch (_) {
          // Ignore unsupported or non-JSON responses.
        }
      }, { once: true });
    }
    return originalSend.apply(this, args);
  };

  function initializePage() {
    if (platformFromUrl(location.href) !== "shopee") return;
    const checkPage = () => {
      const issue = currentShopeeIssue();
      if (issue) stopShopee(issue);
    };
    checkPage();
    let timer;
    const observer = new MutationObserver(() => {
      if (shopeeBlocked || timer) return;
      timer = setTimeout(() => {
        timer = null;
        checkPage();
      }, 250);
    });
    if (document.body) observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  }

  if (platformFromUrl(location.href) === "shopee") {
    try {
      const saved = JSON.parse(sessionStorage.getItem(SHOPEE_STOP_KEY) || "null");
      if (saved && typeof saved === "object") {
        const { page, captured, nextOffset, sourceKey, total, maxItems } = saved;
        shopeeCheckpoint = { page, captured, nextOffset, sourceKey, total, maxItems };
        emitBulkStatus("blocked", {
          ...shopeeCheckpoint, platform: "shopee",
          message: "上次采集已暂停，请手动打开正常的商品列表"
        });
      }
    } catch (_) {}
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initializePage, { once: true });
  else initializePage();
})();
