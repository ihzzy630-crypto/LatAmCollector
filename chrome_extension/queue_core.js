(() => {
  "use strict";
  const HOME = "https://shopee.com.br/";
  const CURRENT_TASK_PREFIX = "latamShopeeCurrent:";
  const REFRESH_TARGET_KEY = "latamShopeeRefreshTarget";
  const BROWSER_HOSTS = new Set(["shopee.com.br", "www.shopee.com.br"]);
  const SORT_KEYS = ["sortBy", "order", "minPrice", "maxPrice"];
  const CARD_SOURCE = "/__latam_collector_dom__/listing";
  const PAGINATION = [
    ".shopee-mini-page-controller", ".shopee-page-controller", ".shopee-pagination",
    'nav[class*="pagination" i]', 'nav[aria-label*="pagina" i]', 'nav[aria-label*="pág" i]', 'nav[aria-label*="page" i]',
    '[role="navigation"][aria-label*="pagina" i]', '[data-testid="pagination"]'
  ].join(",");
  const PAGE_BUTTON = 'a,button,[role="button"],[role="link"]';
  const NEXT_SELECTORS = [
    'a[rel~="next"]',
    ".shopee-mini-page-controller__next-btn",
    ".shopee-page-controller .shopee-icon-button--right",
    `:is(${PAGINATION}) :is(${PAGE_BUTTON})`
  ].join(",");
  const STANDARD_NEXT = ".shopee-mini-page-controller__next-btn,.shopee-icon-button--right,a[rel~='next'],[data-testid='pagination-next']";
  const NEXT_LABELS = new Set(["proximo", "proxima", "proximo pagina", "proxima pagina", "pagina seguinte", "seguinte", "next", "next page", "›", "❯", "»"]);

  function publicShopeeUrl(value, base = HOME) {
    if (typeof value !== "string" || !value.trim()) return null;
    try {
      const url = new URL(value, base);
      if (url.protocol !== "https:" || !BROWSER_HOSTS.has(url.hostname) || url.port || url.username || url.password) return null;
      return url;
    } catch (_) {
      return null;
    }
  }

  function checkVerification(tab) {
    for (const address of [tab?.url, tab?.pendingUrl]) {
      const path = publicShopeeUrl(address)?.pathname;
      if (path && /^\/(?:risk\/)?(?:captcha|verify|verification|challenge)(?:\/|$)/i.test(path)) {
        const reason = address === tab.url ? "采集页正在验证" : "检测到验证跳转，尚未确认页面结果";
        throw new QueuePause("Shopee " + reason + "。请查看采集页并按平台提示处理。", true);
      }
    }
  }

  function emptyReason(status) {
    return status.brokenTitle ? "Shopee 列表标题未加载完整，页面显示无结果" : "Shopee 页面显示无结果，尚未确认商品数";
  }

  function pausedHint(tab, entry, snapshot) {
    if (!tab) return "采集页已关闭或助手已重载。请点「返回当前入口」重新打开。";
    try { checkVerification(tab); } catch (error) { return error.message; }
    const status = snapshot?.status;
    if (status?.status === "blocked" && !status.checkpointOnly) return status.message;
    if (tab.pendingUrl || tab.status === "loading") return "采集页加载中，队列保持暂停。";
    const key = listingEntry(entry.url)?.key;
    if (!key || listingEntry(tab.url)?.key !== key) return "采集页已切换，请返回当前入口。";
    if (snapshot?.key !== key || !status) return "已回到当前列表，助手未响应，请刷新采集页。";
    if (status.empty) return emptyReason(status) + "。请核对采集页后继续。";
    if (status.status === "blocked") return status.message;
    if (snapshot.receipt?.count || status.total > 0) return "已回到当前列表并识别到商品，点击「继续采集」。";
    return "已回到当前入口，尚未识别到商品。请检查列表是否加载完成。";
  }

  function cleanLabel(text) {
    return String(text || "").normalize("NFKC").replace(/\s+/g, " ").trim().slice(0, 120);
  }

  function listingEntry(value, label = "", base = HOME) {
    const original = publicShopeeUrl(value, base);
    if (!original) return null;
    const path = original.pathname.replace(/\/+$/, "");
    const match = /-cat\.(\d+(?:\.\d+)*)$/i.exec(path) || /^\/category\/(\d+(?:\.\d+)*)$/i.exec(path);
    const sort = new URLSearchParams();
    for (const name of SORT_KEYS) {
      const value = original.searchParams.get(name);
      if (value && /^[\w.-]{1,30}$/.test(value)) sort.set(name, value);
    }
    const url = new URL(HOME);
    url.pathname = path;
    const keyword = path === "/search" ? cleanLabel(original.searchParams.get("keyword")) : "";
    if (keyword) url.searchParams.set("keyword", keyword);
    for (const [name, value] of sort) url.searchParams.set(name, value);
    const newest = sort.get("sortBy") === "ctime";
    // Shopee may add the default descending order when it opens a newest listing.
    if ((newest || sort.get("sortBy") === "sales") && sort.get("order") === "desc") sort.delete("order");
    const suffix = sort.size ? "?" + sort.toString() : "";
    if (keyword) {
      const scope = "search:" + keyword.toLocaleLowerCase("pt-BR");
      return { scope, key: scope + suffix, kind: "search", newest, url: url.href, label: keyword };
    }
    if (!match) return null;
    const scope = "category:" + match[1];
    let caption = cleanLabel(label);
    if (!caption) {
      try {
        caption = cleanLabel(decodeURIComponent(path.split("/").at(-1)).replace(/-cat\.[\d.]+$/i, "").replace(/-/g, " "));
      } catch (_) {}
    }
    return { scope, key: scope + suffix, kind: "category", newest, url: url.href, label: caption || "分类 " + match[1] };
  }

  function keywordEntry(keyword) {
    const word = cleanLabel(keyword);
    if (!word) return null;
    const url = new URL("/search", HOME);
    url.searchParams.set("keyword", word);
    return listingEntry(url.href);
  }

  function discoveryEntries(entries, mode) {
    const found = new Map();
    for (const entry of entries) {
      if (!entry) continue;
      const sorts = {
        all: ["", "ctime", "sales"],
        both: [null, "ctime"],
        newest: ["ctime"],
        sales: ["sales"]
      }[mode] || [null];
      for (const sort of sorts) {
        const url = new URL(entry.url);
        if (sort === "") {
          url.searchParams.delete("sortBy");
          url.searchParams.delete("order");
        } else if (sort) {
          url.searchParams.set("sortBy", sort);
          url.searchParams.set("order", "desc");
        }
        const listing = listingEntry(url.href, entry.label);
        if (listing) found.set(listing.key, { ...listing, discoveryMode: mode });
      }
    }
    return [...found.values()];
  }

  function completeSorts(state) {
    const existing = new Set(state.entries.map(item => listingEntry(item.url)?.key || item.key));
    const expanded = [];
    let added = 0;
    for (const item of state.entries) {
      expanded.push(item);
      item.discoveryMode = "all";
      for (const variant of discoveryEntries([item], "all")) {
        if (existing.has(variant.key)) continue;
        existing.add(variant.key);
        expanded.push(queuedEntry(variant));
        added++;
      }
    }
    // Resume the interrupted listing before visiting any newly inserted variants.
    const current = expanded.findIndex(item => item.key === state.currentKey);
    if (current >= 0 && expanded.slice(0, current).some(item => item.status !== "done")) {
      const firstPending = expanded.findIndex(item => item.status !== "done");
      expanded.splice(firstPending, 0, ...expanded.splice(current, 1));
    }
    state.entries = expanded;
    return added;
  }

  function queuedEntry(entry) {
    return { ...entry, status: "queued", pages: [], saved: 0, added: 0, skipped: 0, message: "" };
  }

  function currentListingTask(tab) {
    const listing = listingEntry(tab?.url);
    if (!listing || !Number.isInteger(tab.id)) return null;
    const entry = queuedEntry({ ...listing, url: tab.url });
    return {
      status: "idle", message: "", entries: [entry], currentKey: entry.key,
      pageLimit: 0, needsReview: false, sourceTabId: tab.id
    };
  }

  function listingReceipt(sourceUrl, pageUrl, payload) {
    const page = listingEntry(pageUrl);
    const source = publicShopeeUrl(sourceUrl);
    if (!page || !source || (payload?.error && payload.error !== "0")) return null;
    const isSearch = /\/search_items\/?$/i.test(source.pathname);
    const isRecommend = /\/recommend_v2\/?$/i.test(source.pathname);
    const fromCards = source.pathname === CARD_SOURCE;
    if (!isSearch && !fromCards && !(page.kind === "category" && isRecommend)) return null;
    const requestedSort = new URL(page.url).searchParams.get("sortBy");
    const receivedSort = source.searchParams.get("by");
    if (isSearch && ["ctime", "sales"].includes(requestedSort) && receivedSort && receivedSort !== requestedSort) return null;
    const responseKeyword = cleanLabel(source.searchParams.get("keyword"));
    if (page.kind === "search" && responseKeyword &&
        keywordEntry(responseKeyword)?.scope !== page.scope) return null;
    const entries = payload?.items ?? payload?.data?.items ?? payload?.data?.units ?? payload?.data?.products;
    if (!Array.isArray(entries)) return null;
    const ids = new Set();
    for (const entry of entries) {
      const item = entry?.item || entry;
      const data = item?.item_data || item?.item_basic || item;
      const shop = String(data?.shopid ?? data?.shop_id ?? item?.shopid ?? "");
      const id = String(data?.itemid ?? data?.item_id ?? item?.itemid ?? "");
      if (/^\d+$/.test(shop) && /^\d+$/.test(id)) ids.add(shop + ":" + id);
    }
    if (entries.length && !ids.size) return null;
    let hash = 2166136261;
    for (const character of [...ids].sort().join("|")) {
      hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
    }
    const lastPage = isSearch && (payload.nomore === true || payload.data?.nomore === true);
    return { scope: page.scope, listingKey: page.key, kind: fromCards ? "cards" : isSearch ? "search" : "recommendation",
      fingerprint: ids.size + ":" + (hash >>> 0), count: ids.size, lastPage };
  }

  function displayed(element) {
    return element.getClientRects().length > 0 &&
      !element.closest('[aria-hidden="true"],[hidden],[inert]') &&
      !["hidden", "collapse"].includes(element.ownerDocument?.defaultView?.getComputedStyle(element).visibility);
  }

  function disabled(element) {
    return element.disabled || element.closest('[disabled],[aria-disabled="true"],.disabled,.shopee-icon-button--disabled') ||
      /(?:^|[-_\s])disabled(?:$|[-_\s])/.test(String(element.className || ""));
  }

  function listingCardText(document, card) {
    // Adjacent inline labels may appear concatenated in innerText, including price and sold count.
    const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
    const parts = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (parent && !parent.closest('[data-sqe="name"]') && displayed(parent)) parts.push(node.textContent);
    }
    return parts.join(" ").replace(/\s+/g, " ");
  }

  function listingCards(document, pageUrl) {
    if (!listingEntry(pageUrl)) return { items: [] };
    const products = new Map();
    const cards = document.querySelectorAll('.shopee-search-item-result__item,[data-sqe="item"]');
    for (const card of cards) {
      if (!displayed(card)) continue;
      for (const link of card.querySelectorAll('a[href*="/product/"],a[href*="-i."]')) {
        const url = publicShopeeUrl(link.getAttribute("href"), pageUrl);
        const identity = /^\/product\/(\d+)\/(\d+)\/?$/.exec(url?.pathname) ||
          /-i\.(\d+)\.(\d+)\/?$/.exec(url?.pathname);
        if (!identity || !displayed(link)) continue;
        const [, shopid, itemid] = identity;
        const key = shopid + ":" + itemid;
        if (products.has(key)) break;
        const photo = link.querySelector("img") || card.querySelector("img");
        const titleNode = card.querySelector('[data-sqe="name"]');
        const name = cleanLabel(titleNode?.innerText || link.getAttribute("title") || photo?.alt ||
          link.innerText?.split(/\r?\n/).find(Boolean));
        const text = listingCardText(document, card);
        const price = /R\$\s*(\d+(?:\s*\.\s*\d{3})*(?:\s*,\s*\d{1,2})?)/i.exec(text)?.[1];
        const sales = /(\d+(?:\s*[.,]\s*\d+)*\s*(?:milh[ãõ](?:o|es)|mil|mi|k)?\s*\+?)\s*(?:vendid[oa](?:s|\(s\))?|sold)(?<monthly>\s*(?:\/|por|per)\s*(?:m[êe]s|month))?/i.exec(text);
        const item = { shopid, itemid, name };
        if (price) item.price = Number(price.replace(/\./g, "").replace(",", ".").replace(/\s+/g, ""));
        const image = photo?.currentSrc || photo?.src;
        if (image?.startsWith("https://")) item.image_url = image;
        if (globalThis.LatAmProductCards?.shopeeSales) {
          Object.assign(item, globalThis.LatAmProductCards.shopeeSales(text));
        } else if (sales) {
          const metric = sales.groups?.monthly ? "monthly_sold" : "historical_sold";
          const digits = sales[1].trim().replace(/\s*([.,])\s*/g, "$1");
          if (/^\d+(?:\.\d{3})*$/.test(digits)) item[metric] = Number(digits.replace(/\./g, ""));
          else item[metric + "_text"] = digits + " Vendidos";
        }
        products.set(key, item);
        break;
      }
    }
    return { items: [...products.values()] };
  }

  function staysInListing(control, page, pageUrl) {
    const href = control.getAttribute("href");
    return !href || href.startsWith("#") || listingEntry(href, "", pageUrl)?.key === page.key;
  }

  function nextLabel(value) {
    return cleanLabel(value).normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR");
  }

  function listingPagination(document, pageUrl) {
    const page = listingEntry(pageUrl);
    if (!page) return { action: "waiting" };
    let atEnd = false;
    let hasLaterPage = false;
    for (const control of document.querySelectorAll(NEXT_SELECTORS)) {
      if (!control.matches(PAGE_BUTTON) || !displayed(control) || !staysInListing(control, page, pageUrl)) continue;
      if (control.closest('[aria-busy="true"]')) continue;
      const labels = [control.getAttribute("aria-label"), control.getAttribute("title"), control.textContent];
      if (!control.matches(STANDARD_NEXT) && !labels.some((label) => NEXT_LABELS.has(nextLabel(label)))) continue;
      if (!disabled(control)) return { action: "next", control };
      atEnd = true;
    }
    for (const pager of document.querySelectorAll(PAGINATION)) {
      if (!displayed(pager) || pager.closest('[aria-busy="true"]')) continue;
      const current = pager.querySelector('[aria-current="page"],.shopee-mini-page-controller__current,.shopee-button-solid--primary');
      const total = pager.querySelector('.shopee-mini-page-controller__total');
      const pageNumber = Number(cleanLabel(current?.textContent));
      const totalPages = Number(cleanLabel(total?.textContent));
      if (!Number.isSafeInteger(pageNumber) || pageNumber < 1) continue;
      if (totalPages > 0) {
        if (pageNumber >= totalPages) atEnd = true;
        else hasLaterPage = true;
      }
      for (const control of pager.querySelectorAll(PAGE_BUTTON)) {
        if (cleanLabel(control.textContent) === String(pageNumber + 1) &&
            displayed(control) && !disabled(control) && staysInListing(control, page, pageUrl)) {
          return { action: "next", control };
        }
      }
    }
    return { action: atEnd && !hasLaterPage ? "end" : "waiting" };
  }

  class QueuePause extends Error {
    constructor(message, needsReview = false) {
      super(message);
      this.needsReview = needsReview;
    }
  }

  // Stop is terminal for this run, not destructive to the saved queue.
  function stopQueue(state) {
    for (const entry of state.entries) {
      if (entry.status === "running" || entry.status === "paused") {
        entry.status = "queued";
        entry.message = "";
      }
    }
    Object.assign(state, {
      status: "stopped", currentKey: "", needsReview: false,
      message: "已停止，不会自动继续。已入库商品和进度已保留，可移除入口或重新开始。"
    });
    delete state.runId;
  }

  // Chrome tab messages may never resolve after a page unload. Detach on
  // cancellation and reject late results before any further side effects.
  function interruptible(signal, action) {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      Promise.resolve().then(() => {
        signal.throwIfAborted();
        return action();
      }).then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    });
  }

  async function runQueue(state, io, signal) {
    let current = null;
    state.status = "running";
    try {
      let pending = 0, consecutiveEmpty = 0;
      // Resume the paused worker first, then include deferred and newly discovered entries.
      const resume = state.entries.find(item => item.key === state.currentKey && item.status === "paused");
      function* ordered() {
        if (resume) yield resume;
        for (const entry of state.entries) if (entry !== resume) yield entry;
      }
      entries: for (const item of ordered()) {
        if (item.status === "done") continue;
        signal.throwIfAborted();
        current = item;
        const resuming = state.currentKey === item.key;
        state.currentKey = item.key;
        item.status = "running";
        item.message = "打开商品列表";
        await io.save();
        await interruptible(signal, () => io.arrive(item, resuming, state.needsReview));

        const recorded = new Set(item.pages);
        const visited = new Set();
        let previous = "";
        while (true) {
          signal.throwIfAborted();
          const page = await interruptible(signal, () => io.read(item, previous));
          signal.throwIfAborted();
          state.needsReview = false;
          if (page.incomplete) {
            if (++consecutiveEmpty >= 2) {
              throw new QueuePause(page.incomplete + "。连续两个入口异常，已暂停，未确认的入口保留待补采。", true);
            }
            item.status = "queued";
            item.message = page.incomplete;
            state.currentKey = "";
            current = null;
            pending++;
            await io.save();
            continue entries;
          }
          consecutiveEmpty = 0;
          if (!page.count) {
            item.message = "此列表没有商品";
            break;
          }
          if (visited.has(page.fingerprint)) {
            item.message = "页面重复，已结束此入口";
            break;
          }
          visited.add(page.fingerprint);
          if (!recorded.has(page.fingerprint)) {
            recorded.add(page.fingerprint);
            item.pages.push(page.fingerprint);
            item.saved += page.saved;
            item.added += page.added;
            item.skipped = (item.skipped || 0) + (page.skipped || 0);
          }
          item.message = `已处理第 ${item.pages.length} 页`;
          if (state.pageLimit > 0 && item.pages.length >= state.pageLimit) {
            item.message = "达到本入口页数设置";
            break;
          }
          await io.save();
          const advanced = await interruptible(signal, () => io.next(item, page));
          signal.throwIfAborted();
          if (!advanced) {
            item.message = "已到可用分页末尾";
            break;
          }
          previous = page.id;
        }
        item.status = "done";
        state.currentKey = "";
        current = null;
        await io.save();
      }
      signal.throwIfAborted();
      state.status = pending ? "paused" : "done";
      state.message = pending ? `其余任务已处理，${pending} 个入口未确认结果，点击继续补采。` : "队列已完成";
    } catch (error) {
      state.status = "paused";
      state.needsReview ||= error.needsReview === true;
      state.message = signal.aborted ? "已暂停，可继续当前入口" : error.message;
      if (current) {
        current.status = "paused";
        current.message = state.message;
      }
    }
    if (signal.aborted && signal.reason === "stop") stopQueue(state);
    delete state.runId;
    await io.save();
  }

  globalThis.LatAmQueue = {
    HOME, CURRENT_TASK_PREFIX, REFRESH_TARGET_KEY, CARD_SOURCE, publicShopeeUrl, checkVerification, emptyReason, pausedHint, listingEntry, keywordEntry, discoveryEntries,
    queuedEntry, completeSorts, currentListingTask, listingReceipt, listingCards, listingPagination, QueuePause, stopQueue, runQueue
  };
})();
