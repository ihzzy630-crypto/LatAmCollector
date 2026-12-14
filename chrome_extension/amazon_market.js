"use strict";
(() => {
  const markets = { amazon_br: { host: "www.amazon.com.br", currency: "BRL", label: "Amazon 巴西" } };
  function entry(input, site = "amazon_br") {
    const market = markets[site];
    if (!market || !input?.trim()) return null;
    let url;
    const value = input.trim();
    try {
      if (/^[a-z]+:|^\/\/|^www\.|^amazon\./i.test(value)) {
        url = new URL(/^(www\.|amazon\.)/i.test(value) ? "https://" + value : value);
      } else {
        url = new URL("https://" + market.host + "/s");
        url.searchParams.set("k", value);
      }
    } catch { return null; }
    if (url.protocol !== "https:" || url.username || url.password || url.port ||
        ![market.host,market.host.slice(4)].includes(url.hostname)) return null;
    const base = "https://" + market.host;
    const board = url.pathname.match(/^\/(?:gp\/bestsellers|zgbs)\/([a-z0-9_-]+(?:\/\d+)?)(?:\/ref=[^/]*)?\/?$/i);
    if (board && !board[1].startsWith("ref")) {
      const path = "/gp/bestsellers/" + board[1];
      return { site, kind:"bsr", key:site+":"+path, label:board[1], url:base+path };
    }
    const asin = url.pathname.match(/^\/(?:[^/]+\/)?(?:dp|gp\/product)\/([A-Z0-9]{10})(?:\/|$)/)?.[1];
    if (asin) return { site, kind:"asin", key:site+":"+asin, label:asin, url:base+"/dp/"+asin };
    if (!/^\/s(?:\/ref=[^/]*)?\/?$/.test(url.pathname)) return null;
    const params = new URLSearchParams();
    for (const name of ["k","i","rh","s","node","bbn"]) {
      const term = url.searchParams.get(name)?.trim();
      if (term) params.set(name,term);
    }
    const label = params.get("k") || params.get("rh") || params.get("node") || params.get("i");
    if (!label) return null;
    return { site, kind:"search", label, key:site+":"+params.toString(), url:base+"/s?"+params };
  }
  globalThis.LeidaAmazon = { markets, entry };
})();
