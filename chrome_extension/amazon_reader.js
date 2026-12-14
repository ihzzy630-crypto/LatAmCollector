"use strict";
// Only read the visible product fields when explicitly requested.
(() => {
  const amazon = globalThis.LeidaAmazon;
  if (!amazon.entry(location.href)) return;
  const text = (root, selector) => root.querySelector(selector)?.textContent.trim() || "";
  function card(root, asin, detail) {
    const title = text(root, detail ? "#productTitle" : "h2");
    const priceText = text(root, detail ?
      "#corePriceDisplay_desktop_feature_div .priceToPay .a-offscreen, #corePrice_feature_div .a-price .a-offscreen, #priceblock_ourprice" :
      ".a-price:not(.a-text-price) .a-offscreen");
    const price = priceText.match(/R\$\s*([\d.]+,\d{2})/);
    const image = root.querySelector(detail ? "#landingImage" : "img.s-image");
    const stars = text(root, detail ? "#acrPopover .a-icon-alt" : ".a-icon-star-small .a-icon-alt, .a-icon-star .a-icon-alt, [data-cy=reviews-block] .a-icon-alt, .a-icon-alt");
    const rating = (stars || root.querySelector("[aria-label*=estrelas]")?.getAttribute("aria-label") || "").match(/([0-5](?:[.,]\d+)?)\s*(?:de|out of)/);
    const count = (!detail && root.querySelector('a[aria-label*="classificaç"], a[aria-label*="avaliaç"]')?.getAttribute("aria-label")) || text(root, detail ? "#acrCustomerReviewText" :
      'a[href*="customerReviews"] span.a-size-base, [data-cy=reviews-block] a span.a-size-base, a[href*="product-reviews"] span.a-size-base');
    const votes = count.match(/([\d.]+(?:,\d+)?)\s*(mil)?/i);
    const sales = (detail ? text(root,"#social-proofing-faceout-title-tk_bought") : root.innerText || "")
      .match(/(?:mais de\s+)?([\d.]+(?:,\d+)?)\s*(mil)?\s*\+?\s*(?:compras|comprados?|compradas?)\s+(?:no |neste )?(?:[úu]ltimo m[êe]s|m[êe]s passado)/i);
    return { asin, title, currency:"BRL", image:image?.currentSrc || image?.src || "",
      price:price ? Number(price[1].replaceAll(".","").replace(",",".")) : 0,
      rating:rating ? Number(rating[1].replace(",",".")) : 0,
      reviews:votes ? Math.round(Number(votes[1].replaceAll(".","").replace(",","."))*(votes[2]?1000:1)) : 0,
      monthly:sales ? Math.floor(Number(sales[1].replaceAll(".","").replace(",","."))*(sales[2]?1000:1)) : 0 };
  }
  function ranked(node) {
    const asin = node.querySelector(".p13n-sc-uncoverable-faceout[id]")?.id ||
      node.querySelector("[data-asin]")?.dataset.asin || node.querySelector('a[href*="/dp/"]')?.href.match(/\/dp\/([A-Z0-9]{10})/)?.[1];
    const rank = Number(text(node,".zg-bdg-text").match(/\d+/)?.[0]);
    const image = node.querySelector("img.p13n-product-image,img");
    const title = text(node,'[class*="line-clamp"]') || image?.alt;
    if (!title || !/^[A-Z0-9]{10}$/.test(asin || "") || !rank) return null;
    const price = text(node,'.a-color-price,[class*="p13n-sc-price_"]').match(/[\d.]+,\d{2}/);
    const stars = text(node,".a-icon-alt").match(/[0-5](?:[.,]\d+)?/);
    const votes = text(node,".a-icon-row .a-size-small").replace(/\D/g,"");
    return {asin,rank,title,currency:"BRL",image:image?.currentSrc || image?.src || "",
      price:price ? Number(price[0].replaceAll(".","").replace(",",".")) : 0,
      rating:stars ? Number(stars[0].replace(",",".")) : 0,reviews:Number(votes)};
  }
  function boardSize(node) {
    try {
      const list = JSON.parse(node?.closest("[data-client-recs-list]")?.dataset.clientRecsList || "null");
      if (Array.isArray(list) && list.length > 0 && list.length <= 100) return list.length;
    } catch {}
    return 50;
  }
  function read(expand) {
    if (document.querySelector('form[action*="validateCaptcha"],#captchacharacters,#authportal-main-section') ||
        /robot check|captcha|verificação de segurança/i.test(document.title)) return { blocked:true };
    const listing = amazon.entry(location.href);
    if (!listing) return { unsupported:true };
    const rows = new Map();
    let progress;
    if (listing.kind === "bsr") {
      const nodes = document.querySelectorAll("#gridItemRoot");
      const expected = boardSize(nodes[0]);
      const page = Number(new URL(location.href).searchParams.get("pg") || 1);
      const first = (page-1)*50 + 1;
      const ranks = new Set();
      if (expand && nodes.length && nodes.length < expected) {
        const back = expand === "back" ? 8 : 0;
        nodes[Math.max(0,nodes.length-1-back)].scrollIntoView({block:"center",behavior:"instant"});
      }
      for (const node of nodes) {
        const item = ranked(node);
        if (item && item.rank >= first && item.rank < first + expected && !ranks.has(item.rank) && !rows.has(item.asin)) {
          rows.set(item.asin,item);
          ranks.add(item.rank);
        }
      }
      progress = {page, expected, count:ranks.size};
      if (ranks.size !== expected) return {key:listing.key,progress};
    } else if (listing.kind === "asin") {
      const product = card(document,listing.label,true);
      if (product.title) rows.set(product.asin,product);
    } else {
      for (const node of document.querySelectorAll('[data-component-type="s-search-result"][data-asin],.s-result-item[data-asin]')) {
        const asin = node.dataset.asin;
        if (!/^[A-Z0-9]{10}$/.test(asin) || rows.has(asin) || !node.getClientRects().length) continue;
        const product = card(node,asin,false);
        if (product.title) rows.set(asin,product);
      }
    }
    const next = listing.kind !== "asin" && document.querySelector(
      'a.s-pagination-next:not(.s-pagination-disabled):not([aria-disabled="true"]),li.a-last:not(.a-disabled) a[href],a[rel="next"][href]')?.href;
    const invalidNext = Boolean(next && amazon.entry(next)?.key !== listing.key);
    const data = { source_url:location.origin+"/__leida__/amazon/public", page_url:listing.url, payload:{items:[...rows.values()]} };
    if (listing.kind === "bsr") {
      const heading = [...document.querySelectorAll("h1")].at(-1)?.textContent.trim();
      data.payload.board = heading?.replace(/^Mais Vendidos em\s+/i,"") || listing.label;
    }
    return { key:listing.key, data, progress, invalidNext, next:next && !invalidNext ? next : null };
  }
  chrome.runtime.onMessage.addListener((msg, sender, respond) => {
    if (msg.type !== "LEIDA_AMAZON_READ") return;
    if (msg.save && amazon.entry(location.href)?.kind === "bsr") {
      const original = location.href;
      (async () => {
        for (let i=0; i<40; i++) {
          if (location.href !== original) return {ok:false,error:"榜单已切换，请重新采集。"};
          const page = read(i%8===6 ? "back" : true);
          if (page.data) return chrome.runtime.sendMessage({type:"LATAM_CAPTURE",data:page.data});
          if (!page.progress) return {ok:false,error:"请检查榜单页面提示。"};
          await new Promise(resolve=>setTimeout(resolve,500));
        }
        return {ok:false,error:"榜单尚未完整加载，请检查当前页后重试。"};
      })().then(respond,()=>respond({ok:false,error:"请刷新榜单后重试。"}));
      return true;
    }
    const result = read(msg.expand);
    if (!msg.save || !result.data?.payload.items.length) { respond(result); return false; }
    chrome.runtime.sendMessage({type:"LATAM_CAPTURE",data:result.data}).then(respond,()=>respond({ok:false}));
    return true;
  });
})();
