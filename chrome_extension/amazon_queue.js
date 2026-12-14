"use strict";
function amazonIO(signal) {
  let tabId, expected, nextUrl, targetPage, currentUrl;
  const market = globalThis.LeidaAmazon;
  const pause = message => new core.QueuePause(message, true);
  function show(entry, message) {
    signal.throwIfAborted();
    if (entry.message !== message) { entry.message = message; render(); }
  }
  function pageOf(url, entry) {
    return Number(new URL(url).searchParams.get(entry.kind === "bsr" ? "pg" : "page") || 1);
  }
  async function arrive(entry, resuming) {
    targetPage = null;
    await verifyLocal(signal);
    const worker = await workerTab();
    signal.throwIfAborted();
    expected = market.entry(entry.url);
    if (!expected || expected.key !== entry.key) throw pause("Amazon 入口无效，请重新添加。");
    if (currentMode && (!worker || market.entry(worker.pendingUrl || worker.url)?.key !== entry.key))
      throw pause("原 Amazon 标签页已关闭或列表已切换，请回到原搜索结果后继续。");
    if (worker && !market.entry(worker.url)) throw pause("请检查 Amazon 采集页，处理验证或登录提示后再继续。");
    const board = entry.kind === "bsr";
    const reuse = worker && (currentMode || resuming) && market.entry(worker.url)?.key === entry.key;
    if (board) {
      targetPage = currentMode ? pageOf(worker.url,entry) : entry.pages.length + 1;
      if (targetPage > 1) expected.url += "?pg="+targetPage;
      show(entry,"正在打开榜单第 "+targetPage+" 页");
    }
    if (reuse && (!board || pageOf(worker.url,entry) === targetPage)) tabId = worker.id;
    else if (worker) {
      tabId = worker.id;
      await chrome.tabs.update(tabId, {url:expected.url});
    } else tabId = (await openWorker({...entry,url:expected.url},false,false,signal)).id;
  }
  async function read(entry, previous) {
    const board = entry.kind === "bsr";
    const start = Date.now();
    let progress, stale = 0;
    while (Date.now()-start < 35000) {
      signal.throwIfAborted();
      const tab = await chrome.tabs.get(tabId).catch(()=>null);
      signal.throwIfAborted();
      if (!tab) throw pause("Amazon 采集页已关闭，请重新打开。");
      const elapsed = Date.now()-start;
      const match = market.entry(tab.url)?.key === expected.key;
      if (!match && !tab.pendingUrl && elapsed>1800) throw pause("Amazon 页面已变化，请检查当前列表或验证提示。");
      if (tab.pendingUrl || !match || (targetPage && pageOf(tab.url,entry)!==targetPage) ||
          (!board && tab.status !== "complete")) {
        if (board) show(entry,`正在切换到第 ${targetPage} 页 · ${Math.floor(elapsed/1000)} 秒`);
        await sleep(400,signal); continue;
      }
      currentUrl = tab.url;
      const expand = board && (stale%9===7 ? "back" : true);
      let timer;
      const timeout = new Promise((_,reject)=>{
        timer = setTimeout(()=>reject(pause("Amazon 采集页未响应，请检查后继续。")),8000);
      });
      const reply = await Promise.race([messageTab(tabId,"LEIDA_AMAZON_READ",{expand}),timeout])
        .finally(()=>clearTimeout(timer));
      signal.throwIfAborted();
      if (reply?.blocked || reply?.unsupported) throw pause("请先处理 Amazon 页面提示。");
      if (board && reply?.key === entry.key && reply.progress?.page === targetPage) {
        stale = progress?.count === reply.progress.count ? stale+1 : 0;
        progress = reply.progress;
        show(entry,`第 ${targetPage} 页 · 已加载 ${progress.count}/${progress.expected} 件` +
          (stale >= 5 ? " · 正在补载" : ""));
        if (progress.count < progress.expected && elapsed > 20000) {
          const reason = `第 ${targetPage} 页只加载 ${progress.count}/${progress.expected} 件，待补采`;
          if (currentMode) throw new core.QueuePause(reason);
          return {incomplete:reason};
        }
      }
      const items = reply?.data?.payload?.items;
      if (!items?.length || reply.key !== entry.key || (board && (!reply.progress ||
          reply.progress.page !== targetPage || items.length !== reply.progress.expected))) {
        if (board && !progress) show(entry,`等待第 ${targetPage} 页榜单 · ${Math.floor(elapsed/1000)} 秒`);
        await sleep(450,signal); continue;
      }
      const id = board ? "bsr:"+targetPage : items.map(p=>p.asin).sort().join(",");
      if (previous === id && elapsed<2000) { await sleep(500,signal); continue; }
      nextUrl = reply.next;
      if (reply.invalidNext) throw pause("Amazon 下一页链接与当前搜索不符，请检查采集页。");
      const page = { id, fingerprint:id, count:items.length, saved:0, added:0, skipped:0 };
      if (entry.pages.includes(id)) return page;
      if (board) show(entry,`正在保存第 ${targetPage} 页 · ${items.length} 件`);
      const response = await chrome.runtime.sendMessage({type:"LATAM_CAPTURE",data:reply.data});
      signal.throwIfAborted();
      if (!response?.ok) throw pause(response?.error || "Amazon 商品入库失败");
      if (board && response.result.products !== items.length) throw new core.QueuePause("榜单入库数量不符，请继续补采当前页。");
      return {...page, saved:response.result.products, added:response.result.new_products};
    }
    if (board) throw pause("未读到完整榜单，请打开具体类目并检查排名。");
    throw pause("未识别到 Amazon 商品卡片，请查看采集页。");
  }
  async function next(entry) {
    if (!nextUrl || market.entry(nextUrl)?.key !== entry.key) return false;
    if (entry.kind === "bsr") {
      if (pageOf(nextUrl,entry)!==targetPage+1) throw pause("榜单分页不连续，请检查采集页。");
      show(entry,`已保存第 ${targetPage} 页，准备翻页`);
    }
    await sleep(2300,signal);
    const tab = await chrome.tabs.get(tabId);
    signal.throwIfAborted();
    if (tab.pendingUrl || tab.url !== currentUrl || market.entry(tab.url)?.key !== entry.key) throw pause("Amazon 列表已变化，停止翻页。");
    targetPage = pageOf(nextUrl,entry);
    await chrome.tabs.update(tabId,{url:nextUrl});
    return true;
  }
  return {arrive,read,next};
}
