"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
require("../chrome_extension/queue_core.js");
const { HOME, listingEntry, keywordEntry, discoveryEntries, listingReceipt, listingPagination, runQueue, QueuePause } = globalThis.LatAmQueue;

const rootUrl = HOME + "Casa-e-Construção-cat.11059983";
const childUrl = HOME + "Decoração-cat.11059983.11059984";
const searchUrl = HOME + "search?keyword=luminária";
const makeEntry = (entry) => ({ ...entry, status: "queued", pages: [], saved: 0, added: 0, message: "" });
const makeState = (...entries) => ({ entries: entries.map(makeEntry), currentKey: "", needsReview: false, pageLimit: 4, includeChildren: true });
const makeReceipt = (id, fingerprint = id) => ({ id, fingerprint, count: 8, saved: 8, added: 3 });

test("Public category links and Portuguese searches deduplicate paging and tracking URLs", () => {
  const root = listingEntry(rootUrl + "?page=3&utm_source=ignore", "Casa e Construção");
  assert.equal(root.scope, "category:11059983");
  assert.equal(root.url, new URL(rootUrl).href);
  assert.equal(listingEntry(childUrl).scope, "category:11059983.11059984");
  assert.equal(listingEntry(searchUrl + "&page=1").key, keywordEntry("  LUMINÁRIA  ").key);
  assert.equal(listingEntry(searchUrl + "&sortBy=ctime").key, "search:luminária?sortBy=ctime");
  for (const invalid of ["http://shopee.com.br/search?keyword=x", "https://example.com/foo-cat.1", "https://shopee.com.br.evil.test/foo-cat.1", "https://user@shopee.com.br/foo-cat.1", "/product/5/6", "", undefined]) {
    assert.equal(listingEntry(invalid), null);
  }
  assert.equal(new URL(listingEntry(HOME + "/example.com/a-cat.1").url).hostname, "shopee.com.br");
});

test("Discovery keeps the original and newest listings distinct and preserves price filters", () => {
  const original = listingEntry(rootUrl + "?minPrice=32&page=2&utm_source=ignore", "Casa");
  const keyword = keywordEntry("pote hermético");
  const entries = discoveryEntries([original, keyword, keyword], "both");
  assert.deepEqual(entries.map(entry => entry.newest), [false, true, false, true]);
  const newest = entries[1];
  assert.equal(new URL(newest.url).searchParams.get("minPrice"), "32");
  assert.equal(new URL(newest.url).searchParams.get("page"), null);
  assert.equal(listingEntry(rootUrl + "?sortBy=ctime&minPrice=32").key, newest.key);
  assert.equal(discoveryEntries(entries, "newest").length, 2);
  const returned = listingReceipt(HOME + "api/v4/search/search_items", newest.url, { items: [{ itemid: 7, shopid: 8 }] });
  assert.equal(returned.listingKey, newest.key);
  assert.notEqual(returned.listingKey, original.key);
});

test("Receipts are scoped to product lists and fingerprint unique products irrespective of order", () => {
  const endpoint = HOME + "api/v4/search/search_items?keyword=luminária";
  const first = { itemid: 1, shopid: 19 };
  const second = { itemid: 2, shopid: 35 };
  const a = listingReceipt(endpoint, searchUrl, { items: [first, second, first] });
  const b = listingReceipt(endpoint, searchUrl + "&page=1", { items: [second, first] });
  assert.equal(a.count, 2);
  assert.equal(a.fingerprint, b.fingerprint);
  assert.equal(listingReceipt(endpoint + "x", searchUrl, { items: [] }), null);
  assert.equal(listingReceipt(endpoint, HOME + "search?keyword=caneta", { items: [first] }), null);
  assert.equal(listingReceipt(endpoint, searchUrl, { items: [], error: 403 }), null);
  assert.equal(listingReceipt(endpoint, searchUrl, { items: [] }).count, 0);
});

test("Only a visible next control that stays in the same listing can be clicked", () => {
  const control = (href, { disabled = false, hidden = false } = {}) => ({
    disabled, matches: () => true, closest: () => null,
    getAttribute: (name) => name === "href" ? href : null,
    getClientRects: () => hidden ? [] : [{}]
  });
  const valid = control(searchUrl + "&page=2");
  const other = control(HOME + "search?keyword=caneta&page=3");
  const external = control("https://example.com/search?keyword=luminária");
  const hidden = control(searchUrl, { hidden: true });
  const disabled = control(searchUrl, { disabled: true });
  const links = (controls) => ({ querySelectorAll: (selector) => selector.includes('a[rel~="next"]') ? controls : [] });
  assert.equal(listingPagination(links([other, external, hidden, disabled, valid]), searchUrl).control, valid);
  assert.equal(listingPagination(links([disabled]), searchUrl).action, "end");
  assert.equal(listingPagination(links([other, external, hidden]), searchUrl).action, "waiting");
});

test("A title-only Portuguese next button and a numbered pager are supported", () => {
  const button = (text, title) => ({
    textContent: text, matches: (selector) => !selector.includes("pagination-next"),
    getAttribute: (name) => name === "title" ? title : null,
    closest: () => null, getClientRects: () => [{}]
  });
  const titled = button("", "Próxima página");
  const pageTwo = button("2");
  const pager = {
    closest: () => null, getClientRects: () => [{}],
    querySelector: (selector) => ({ textContent: selector.includes("__total") ? "2" : "1" }),
    querySelectorAll: () => [pageTwo]
  };
  const doc = { querySelectorAll: (selector) => selector.includes('a[rel~="next"]') ? [titled] : [] };
  assert.equal(listingPagination(doc, searchUrl).control, titled);
  const numeric = { querySelectorAll: (selector) => selector.includes('a[rel~="next"]') ? [pageTwo] : [pager] };
  assert.equal(listingPagination(numeric, searchUrl).control, pageTwo);
});

test("A current-list task follows all available pages past the multi-list default", async () => {
  const state = makeState(keywordEntry("caneta"));
  state.pageLimit = 0;
  let pageNumber = 0;
  await runQueue(state, {
    save: async () => {}, arrive: async () => {},
    read: async () => makeReceipt(String(++pageNumber)),
    next: async () => pageNumber < 6
  }, new AbortController().signal);
  assert.equal(state.status, "done");
  assert.equal(state.entries[0].pages.length, 6);
  assert.equal(state.entries[0].message, "已到可用分页末尾");
});

test("The queue visits only opened lists, stops repeated pages and reports confirmed saves", async () => {
  const state = makeState(listingEntry(rootUrl), keywordEntry("caneta"));
  const order = [];
  const receipts = [makeReceipt("1", "a"), makeReceipt("2", "a"), makeReceipt("3"), makeReceipt("4")];
  let clicks = 0;
  await runQueue(state, {
    save: async () => {},
    arrive: async (entry) => { order.push(entry.scope); },
    read: async () => receipts.shift(),
    next: async (entry) => { clicks += 1; return entry.scope === "category:11059983"; }
  }, new AbortController().signal);
  assert.deepEqual(order, ["category:11059983", "search:caneta"]);
  assert.equal(clicks, 2);
  assert.deepEqual(state.entries.map(({ saved, added }) => [saved, added]), [[8, 3], [8, 3]]);
  assert.equal(state.status, "done");
});

test("A block stops all later entries and resuming preserves the confirmed page totals", async () => {
  const state = makeState(keywordEntry("caneta"), keywordEntry("trena"));
  state.pageLimit = 2;
  const order = [];
  const receipts = [makeReceipt("1"), new QueuePause("人工验证", true), makeReceipt("3", "1"), makeReceipt("4"), makeReceipt("5")];
  const io = {
    save: async () => {},
    arrive: async (entry, resuming, needsReview) => { order.push([entry.label, resuming, needsReview]); },
    read: async () => {
      const result = receipts.shift();
      if (result instanceof Error) throw result;
      return result;
    },
    next: async (entry) => entry.label === "caneta"
  };
  await runQueue(state, io, new AbortController().signal);
  assert.equal(state.status, "paused");
  assert.equal(state.needsReview, true);
  assert.equal(state.entries[0].saved, 8);
  assert.deepEqual(order, [["caneta", false, false]]);

  await runQueue(state, io, new AbortController().signal);
  assert.equal(state.status, "done");
  assert.equal(state.needsReview, false);
  assert.deepEqual(state.entries[0].pages, ["1", "4"]);
  assert.equal(state.entries[0].saved, 16);
  assert.equal(state.entries[0].added, 6);
  assert.deepEqual(order, [["caneta", false, false], ["caneta", true, true], ["trena", false, false]]);
});

test("Pausing between entries preserves the last finished entry", async () => {
  const state = makeState(keywordEntry("caneta"), keywordEntry("trena"));
  const controller = new AbortController();
  await runQueue(state, {
    save: async () => { if (state.entries[0].status === "done") controller.abort(); },
    arrive: async () => {},
    read: async () => makeReceipt("1"),
    next: async () => false
  }, controller.signal);
  assert.equal(state.status, "paused");
  assert.equal(state.entries[0].status, "done");
  assert.equal(state.entries[1].status, "queued");
});

test("Each category finishes popular, latest and sales before advancing", async () => {
  const dresses = listingEntry(childUrl + "?minPrice=32");
  const entries = discoveryEntries([dresses, dresses, keywordEntry("tops")], "all");
  assert.equal(entries.length, 6);
  const order = [];
  const state = makeState(...entries);
  await runQueue(state, {
    save: async () => {},
    arrive: async entry => order.push(entry.key),
    read: async () => makeReceipt("same", "same-products"),
    next: async () => false
  }, new AbortController().signal);
  assert.deepEqual(order.slice(0, 3), [dresses.key, dresses.scope + "?sortBy=ctime&minPrice=32",
    dresses.scope + "?sortBy=sales&minPrice=32"]);
  assert.equal(order[3], "search:tops");
  assert.equal(listingReceipt(HOME + "api/v4/search/search_items?by=ctime", entries[2].url, {items: []}), null);
  assert.equal(discoveryEntries(entries, "sales").length, 2);
});

test("Backfill preserves finished totals and resumes the interrupted task first", () => {
  const state = makeState(listingEntry(rootUrl), listingEntry(childUrl));
  Object.assign(state.entries[0], {status: "done", skipped: 316, pages: ["a","b"]});
  state.entries[1].status = "paused";
  state.currentKey = state.entries[1].key;
  assert.equal(globalThis.LatAmQueue.completeSorts(state), 4);
  assert.equal(globalThis.LatAmQueue.completeSorts(state), 0);
  assert.equal(state.entries[0].skipped, 316);
  assert.equal(state.entries[0].pages.length, 2);
  assert.equal(state.entries.find(item => item.status !== "done").key, state.currentKey);
  assert.equal(new Set(state.entries.map(item => item.key)).size, 6);
});

test("A loading Top Sales tab accepts only its fresh saved receipt and respects blocks", async () => {
  const fs = require("node:fs");
  const vm = require("node:vm");
  const code = fs.readFileSync(require.resolve("../chrome_extension/queue.js"), "utf8");
  const entry = listingEntry(rootUrl + "?sortBy=sales&order=desc");
  const worker = { id: 7, url: entry.url, status: "loading" };
  const status = { platform: "shopee", status: "ready" };
  const receipt = { id: "new", listingKey: entry.key, phase: "saved", count: 60 };
  const replies = [{ ...receipt, id: "old" }, { ...receipt, listingKey: "other" }, receipt];
  const context = {
    core: globalThis.LatAmQueue, currentMode: false, Date,
    chrome: { tabs: { get: async () => worker } },
    workerTab: async () => worker, verifyLocal: async () => {}, setRefreshTarget: async () => {},
    sleep: async () => {}, save: async () => {},
    messageTab: async () => ({ status, key: entry.key, receipt: replies.shift() })
  };
  vm.runInNewContext(code.slice(code.indexOf("function runIO("), code.indexOf('el("page-limit").onchange')), context);
  const io = context.runIO(new AbortController().signal);
  await io.arrive(entry, true, false);
  assert.equal(await io.read(entry, "old"), receipt);
  status.status = "blocked";
  status.message = "verification";
  await assert.rejects(io.read(entry, ""), /verification/);
});

test("Verification redirects pause before the bridge responds, including pending navigation", () => {
  const { checkVerification } = globalThis.LatAmQueue;
  const verification = HOME + "verify/traffic?next=private";
  for (const tab of [{ url: verification }, { url: rootUrl, pendingUrl: verification }]) {
    assert.throws(() => checkVerification(tab), error =>
      error instanceof QueuePause && error.needsReview && !error.message.includes("private"));
  }
  checkVerification({ url: rootUrl + "?next=/verify/traffic" });
});

test("Stopping a verification hold releases the entry without discarding progress", () => {
  const state = makeState(listingEntry(rootUrl), listingEntry(childUrl));
  Object.assign(state, { status: "paused", needsReview: true, currentKey: state.entries[1].key, runId: "old" });
  Object.assign(state.entries[0], { status: "done", saved: 12 });
  Object.assign(state.entries[1], { status: "paused", pages: ["recorded"], saved: 6 });
  globalThis.LatAmQueue.stopQueue(state);
  globalThis.LatAmQueue.stopQueue(state);
  assert.equal(state.status, "stopped");
  assert.equal(state.currentKey, "");
  assert.equal(state.needsReview, false);
  assert.equal(state.runId, undefined);
  assert.deepEqual(state.entries.map(e => [e.status,e.saved]), [["done",12],["queued",6]]);
  assert.deepEqual(state.entries[1].pages, ["recorded"]);
});

for (const phase of ["arrive", "read", "next"]) {
  test("Stop interrupts pending " + phase + " and ignores late replies", { timeout: 1500 }, async () => {
    const state = makeState(listingEntry(rootUrl), listingEntry(childUrl));
    const controller = new AbortController();
    let release;
    const snapshots = [];
    const io = {
      arrive: async () => {}, read: async () => makeReceipt("first"), next: async () => false,
      save: async () => snapshots.push(state.status),
      [phase]: () => new Promise(resolve => {
        release = resolve;
        queueMicrotask(() => controller.abort("stop"));
      })
    };
    await runQueue(state, io, controller.signal);
    assert.equal(snapshots.at(-1), "stopped");
    assert.equal(state.entries[1].status, "queued");
    const saved = JSON.stringify(state);
    release(makeReceipt("late"));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(JSON.stringify(state), saved);
  });
}

test("A pending verification is not reported as completed and returning to the list updates the hint", () => {
  const { pausedHint } = globalThis.LatAmQueue;
  const entry = listingEntry(rootUrl);
  const tab = { url: entry.url, status: "complete" };
  const snapshot = { key:entry.key, status:{empty:true, brokenTitle:true} };
  assert.match(pausedHint({...tab, pendingUrl:HOME+"verify/traffic"},entry,snapshot), /尚未确认/);
  assert.match(pausedHint(tab,entry,snapshot), /标题未加载完整/);
  snapshot.status = {status:"blocked", message:"HTTP 429",empty:true};
  assert.equal(pausedHint(tab,entry,snapshot), "HTTP 429");
  snapshot.status = {status:"ready",total:10};
  assert.match(pausedHint(tab,entry,snapshot), /识别到商品/);
});

test("Two uncertain lists stop the queue and resume the correct entry before revisiting deferred work", async () => {
  const state = makeState(listingEntry(rootUrl),listingEntry(childUrl),listingEntry(searchUrl));
  const order = [];
  const io = {save:async()=>{}, arrive:async e=>order.push(e.key), next:async()=>false,
    read:async()=>({incomplete:"无结果"}), addChildren:async()=>assert.fail()};
  await runQueue(state,io,new AbortController().signal);
  assert.deepEqual(state.entries.map(e=>e.status),["queued","paused","queued"]);
  assert.equal(state.needsReview,true);
  io.read = async e=>makeReceipt(e.key);
  io.addChildren = async()=>{};
  await runQueue(state,io,new AbortController().signal);
  assert.equal(order[2],state.entries[1].key);
  assert.equal(state.status,"done");
  assert.deepEqual(state.entries.map(e=>e.saved),[8,8,8]);
});

test("An empty screen must settle, is never reloaded, and cannot hide a late save or a block", async () => {
  const code = require("node:fs").readFileSync(require.resolve("../chrome_extension/queue.js"),"utf8");
  const entry = makeEntry(listingEntry(rootUrl));
  const tab = {id:1,url:entry.url,status:"complete"};
  let clock = 0, status, receipt, onWait;
  const context = {core:globalThis.LatAmQueue,currentMode:false,Date:{now:()=>clock},
    chrome:{tabs:{get:async()=>tab}},workerTab:async()=>tab,verifyLocal:async()=>{},setRefreshTarget:async()=>{},
    save:async()=>{},sleep:async ms=>{clock+=ms;onWait?.();},
    messageTab:async()=>({status,key:entry.key,receipt})};
  require("node:vm").runInNewContext(code.slice(code.indexOf("function runIO("),code.indexOf('el("page-limit").onchange')),context);
  const io = context.runIO(new AbortController().signal);
  await io.arrive(entry,true,true);
  status = {status:"idle",platform:"shopee",empty:true,brokenTitle:true};
  receipt = {kind:"search",id:"zero",phase:"saved",listingKey:entry.key,count:0,lastPage:true};
  assert.match((await io.read(entry,"")).incomplete,/标题/);
  assert.ok(clock>=3500 && clock<6000);
  status.brokenTitle = false;
  assert.equal(await io.read(entry,""),receipt);
  receipt.lastPage = false;
  await assert.rejects(io.read(entry,"previous"),/无结果/);
  onWait = ()=>{receipt={...receipt,count:4,id:"late"};};
  assert.equal((await io.read(entry,"")).count,4);
  status = {...status,status:"blocked",message:"HTTP 403"};
  await assert.rejects(io.read(entry,""),/HTTP 403/);
});
