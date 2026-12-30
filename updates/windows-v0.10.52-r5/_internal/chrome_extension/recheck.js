// One background tab, one page per tick. Keep the plan across Chrome restarts.
const recheck = (() => {
  const key = "leidaRecheck", alarm = "leida-recheck", home = "https://shopee.com.br";
  const local = chrome.storage.local, session = chrome.storage.session;
  const read = async () => (await local.get(key))[key] || {};
  const save = s => local.set({[key]:s});
  let planned;
  const worker = async () => (await session.get(key))[key];
  async function api(route) {
    const res = await fetch(new URL("/api/"+route,API_URL), {signal:AbortSignal.timeout(6000)});
    if (!res.ok) throw Error("本地服务不可用");
    return res.json();
  }
  async function pause(s, note) {
    await chrome.alarms.clear(alarm);
    await save({...s, enabled:false, note});
  }
  function matchesTarget(url, path) {
    if (!path || !/^https:\/\//i.test(url) || !queue.publicShopeeUrl(url)) return false;
    const target = home + path;
    if (path.startsWith("/product/")) {
      const reviews = globalThis.LatAmReviews;
      return reviews.sameProduct(url, reviews.productPage(target));
    }
    const actual = queue.listingEntry(url), expected = queue.listingEntry(target);
    return Boolean(actual && expected && actual.key === expected.key && actual.pageIndex === expected.pageIndex);
  }
  async function step() {
    let s = await read();
    if (!s.enabled || s.done && Date.now()<s.until) return;
    if ((await local.get("leidaDaily")).leidaDaily?.running)
      return save({...s,note:"等待收藏复查结束"});
    const id = await worker();
    const tab = id && await chrome.tabs.get(id).catch(()=>null);
    if (id && !tab) {
      await session.remove(key);
      return pause(s,"复查页已关闭");
    }
    if (tab) {
      try { queue.checkVerification(tab); }
      catch { return pause(s,"请先处理复查页验证"); }
      if (tab.active) return save({...s,note:"查看复查页中，切换标签后继续"});
      if ((tab.url !== "about:blank" && !matchesTarget(tab.url,s.path)) ||
          (tab.pendingUrl && !matchesTarget(tab.pendingUrl,s.path))) {
        await session.remove(key);
        return pause(s,"复查页已切换，已解除关联");
      }
    }
    if (tab && s.pending && !s.received) {
      if (Date.now()-s.pending < 55000) return;
      return pause(s,"未收到商品数据，请检查复查页");
    }
    if ((await navigator.locks.query()).held.some(l=>l.name==="latam-shopee-queue"))
      return save({...s,note:"等待手动队列结束"});
    try {
      if (!s.until || Date.now()>=s.until) {
        const plan = await api("recheck/plan");
        const offset = (s.offset||0) % (plan.pages.length||1);
        const pages = plan.pages.slice(offset).concat(plan.pages.slice(0,offset)).slice(0,plan.days*2000);
        const paths = plan.favorites.concat(pages);
        await local.set({recheckPaths:paths});
        planned=paths;
        s = {offset:offset+pages.length,enabled:true,days:plan.days,total:plan.total,until:Date.now()+plan.days*86400000,
          since:new Date().toISOString(),index:0,after:s.done?0:s.after||0,checked:0,count:paths.length};
      } else if (s.index<s.count) await api("system");
      let path;
      if (s.index<s.count) {
        planned ??= (await local.get("recheckPaths")).recheckPaths;
        path=planned?.[s.index];
        if (!path) return pause(s,"复查计划缺失，请重建");
      }
      else {
        s.batch=await api("recheck/remaining?limit=1&since="+encodeURIComponent(s.since)+"&after="+s.after);
        path=s.batch[0]?.path;
      }
      if (!path) {
        await session.remove(key);
        if (tab && !tab.active && !tab.pendingUrl) await chrome.tabs.remove(id).catch(()=>{});
        return save({...s,done:true,note:"本轮入口已处理，等待下周期"});
      }
      if (!/^\/(?:product\/\d+\/\d+|Produtos-cat\.\d+\?sortBy=\w+&page=\d+)$/.test(path))
        return pause(s,"复查链接无效");
      const target = tab || await chrome.tabs.create({url:"about:blank",active:false});
      await session.set({[key]:target.id});
      await save({...s,path,pending:Date.now(),received:false,note:"复查中"});
      await chrome.tabs.update(target.id,{url:home+path});
    } catch {
      await save({...s,pending:0,note:"等待本地服务，稍后重试"});
    }
  }
  const lock = task => navigator.locks.request(alarm,task);
  const tick = () => lock(step);
  async function toggle(enabled) {
    await lock(async()=>{
      const s=await read();
      if (!enabled) {
        await session.remove(key);
        return pause(s,"已暂停");
      }
      if (!s.enabled) await session.remove(key);
      await save({...s,enabled:true,pending:0,note:s.done?"等待下周期":"准备复查"});
      await chrome.alarms.create(alarm,{periodInMinutes:0.5});
    });
    if (enabled) await tick();
  }
  async function receipt(sender,data,result) {
    return lock(async()=>{
      const s=await read();
      if (!s.pending || s.received || sender.tab.id!==await worker()) return;
      if (!matchesTarget(data.page_url,s.path) || (sender.tab.url && !matchesTarget(sender.tab.url,s.path)) ||
          (sender.tab.pendingUrl && !matchesTarget(sender.tab.pendingUrl,s.path))) return;
      if (s.path.startsWith("/product/")) {
        const item=data.payload?.data?.item;
        if (!/\/api\/v\d+\/(?:pdp\/get_pc|item\/get)\/?$/.test(queue.publicShopeeUrl(data.source_url)?.pathname) || !item || "/product/"+(item.shop_id??item.shopid)+"/"+(item.item_id??item.itemid)!==s.path) return;
      } else if (!queue.listingReceipt(data.source_url,data.page_url,data.payload)) return;
      if (s.index>=s.count) s.after=s.batch.shift().id;
      s.index++;
      s.checked+=result.checked||0;
      await save({...s,received:true,lastAt:Date.now(),note:s.enabled?"已回报 "+(result.checked||0)+" 件":"已收到当前页数据，继续将进入下一页"});
    });
  }
  chrome.alarms.onAlarm.addListener(a=>{if(a.name===alarm) tick()});
  const restore = async()=>{if((await read()).enabled) await chrome.alarms.create(alarm,{periodInMinutes:0.5})};
  chrome.runtime.onStartup.addListener(restore);
  chrome.runtime.onInstalled.addListener(restore);
  return {toggle,worker,receipt,blocked:()=>lock(async()=>pause(await read(),"请先处理复查页提示"))};
})();
