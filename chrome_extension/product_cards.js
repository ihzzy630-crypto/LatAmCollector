(() => {
  "use strict";

  const reviews = globalThis.LatAmReviews;
  const SOURCE = "/__latam_collector_dom__/products";
  const SITES = {
    "shopee.com.br": "shopee", "www.shopee.com.br": "shopee",
    "br.shein.com": "shein", "www.br.shein.com": "shein"
  };
  const PRIVATE_PATH = /^\/(?:(?:buyer|my)\/)?(?:account|api|cart|chat|checkout|login|logout|messages|orders?|purchase|register|risk|seller|sign-?in|user|captcha|challenge|verify|verification)(?:\/|$)/i;
  const LINKS = 'a[href*="/product/"],a[href*="-i."],a[href*="-p-"],a[href*="goods_id="],a[href*="product_id="]';
  const CARD = '.shopee-search-item-result__item,[data-sqe="item"],[data-goods-id],[data-product-id],' +
    '[class~="product-card" i],[class~="product-item" i],[class~="goods-item" i],.S-product-item';
  const TITLE = '[data-sqe="name"],[data-goods-name],[itemprop="name"],[class*="goods-title" i],' +
    '[class*="product-title" i],[class*="product-name" i],[class*="item-title" i]';
  const OLD_PRICE = 'del,s,strike,[class*="original-price" i],[class*="old-price" i],[class*="line-through" i]';
  const PRICE = /R\$\s*(\d+(?:\s*\.\s*\d{3})*(?:\s*,\s*\d{1,2})?)/i;
  const SALES = /(\d+(?:[.,]\d+)*\s*(?:milh[ãõ](?:o|es)|mil|mi|k)?\s*\+?)\s*vendid[oa]s?(\s*(?:\/|por)\s*m[êe]s)?/i;

  function text(value) {
    return String(value ?? "").replace(/\s+/g, " ").trim();
  }

  function publicPage(href) {
    try {
      const url = new URL(href);
      const platform = Object.hasOwn(SITES, url.hostname) ? SITES[url.hostname] : "";
      if (!platform || url.protocol !== "https:" || url.port || url.username || url.password ||
          PRIVATE_PATH.test(decodeURIComponent(url.pathname))) return null;
      return { url, platform };
    } catch {
      return null;
    }
  }

  function sourcePage(page) {
    const url = new URL(page.url);
    url.search = "";
    url.hash = "";
    for (const key of ["keyword", "sortBy"]) {
      const value = page.url.searchParams.get(key);
      if (value) url.searchParams.set(key, value.slice(0, 120));
    }
    return url.href;
  }

  function categoryContext(document, href) {
    const page = publicPage(href);
    const current = publicPage(document.location?.href);
    if (!page || current?.url.origin !== page.url.origin || current.url.pathname !== page.url.pathname) return [];
    const route = page.platform === "shopee" ? /(?:-cat\.|^\/category\/)(\d+(?:\.\d+)*)\/?$/i : /-c-(\d+)\.html\/?$/i;
    const scope = route.exec(page.url.pathname)?.[1];
    if (!scope) return [];
    const selector = page.platform === "shopee" ? 'a[href*="-cat."],a[href*="/category/"]' :
      '[aria-label*="breadcrumb" i] a, [class*="breadcrumb" i] a, [class*="bread-crumb" i] a';
    const root = scope.split(".")[0];
    const labels = new Map();
    for (const link of document.querySelectorAll(selector)) {
      if (labels.size >= (page.platform === "shopee" ? 56 : 8)) break;
      const target = publicPage(link.href);
      const id = target && route.exec(target.url.pathname)?.[1];
      if (!id || target.url.origin !== page.url.origin || labels.has(id) ||
          (page.platform === "shopee" && id.split(".")[0] !== root)) continue;
      const name = text(link.innerText || link.textContent);
      if (name && name.length <= 72) labels.set(id, { url: target.url.origin + target.url.pathname, name });
    }
    return [...labels.values()];
  }

  function identity(product) {
    return product.platform === "shopee" ? product.shop_id + ":" + product.item_id : product.item_id;
  }

  function firstText(root, selector) {
    if (root.nodeType === 1 && root.matches(selector) && reviews.visible(root)) {
      const value = text(root.innerText);
      if (value) return value;
    }
    for (const element of root.querySelectorAll(selector)) {
      const value = text(element.innerText);
      if (value && reviews.visible(element)) return value;
    }
    return "";
  }

  function productLink(anchor, page) {
    const item = reviews.productPage(anchor.getAttribute("href"), page.url.href);
    return item?.platform === page.platform ? item : null;
  }

  function cardFor(anchor, page, key, nearbyProducts) {
    let card = anchor;
    for (let parent = anchor.parentElement, depth = 0; parent && depth < 5; parent = parent.parentElement, depth += 1) {
      if (parent.matches("main,section,body") || parent.querySelector("h1")) break;
      let identities = nearbyProducts.get(parent);
      if (!identities) {
        identities = new Set();
        for (const link of parent.querySelectorAll(LINKS)) {
          const item = productLink(link, page);
          if (item) identities.add(identity(item));
          if (identities.size > 1) break;
        }
        nearbyProducts.set(parent, identities);
      }
      if (identities.size !== 1 || !identities.has(key)) break;
      if (parent.matches(CARD)) return parent;
      if (PRICE.test(parent.innerText)) card = parent;
    }
    return card;
  }

  function imageUrl(base, ...values) {
    for (const value of values) {
      if (!value) continue;
      try {
        const url = new URL(value, base);
        if (url.protocol === "https:" && !url.username && !url.password) return url.href;
      } catch {
        // Try the next published image field.
      }
    }
    return "";
  }

  function amount(value) {
    const match = PRICE.exec(value || "");
    return match ? Number(match[1].replace(/[.\s]/g, "").replace(",", ".")) : undefined;
  }

  function cardText(card) {
    const walker = card.ownerDocument.createTreeWalker(card, NodeFilter.SHOW_TEXT);
    const parts = [];
    for (let node = walker.nextNode(); node && parts.length < 80; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (text(node.textContent) && parent && !parent.closest(TITLE + "," + OLD_PRICE) && reviews.visible(parent)) parts.push(node.textContent);
    }
    return text(parts.join(" ")).slice(0, 1200);
  }

  function cardFields(anchor, card, page) {
    const image = anchor.querySelector("img") || card.querySelector("img");
    const productName = firstText(card, TITLE);
    const title = productName || text(anchor.getAttribute("title")) || text(image?.alt) ||
      text(anchor.innerText?.split(/\r?\n/).find(line => text(line) && !PRICE.test(line)));
    const description = cardText(card);
    const price = amount(description);
    const photo = imageUrl(page.url, image?.getAttribute("data-src"), image?.getAttribute("data-original"), image?.currentSrc, image?.src);
    if (!title || (!productName && price === undefined && !photo)) return null;
    const sold = SALES.exec(description);
    return {
      title, price, photo,
      sold: sold?.[1]?.trim(),
      monthly: Boolean(sold?.[2]),
      rating: /(?:★\s*([0-5](?:[.,]\d{1,2})?)|([0-5](?:[.,]\d{1,2}))\s*(?:\/\s*5|★|estrel))/i.exec(description)?.slice(1).find(Boolean),
      shop: firstText(card, '[class*="store-name" i],[class*="brand-name" i],[class*="mall-name" i]')
    };
  }

  function productJson(document, product, page) {
    const nodes = [];
    for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
      if (script.textContent.length > 256 * 1024) continue;
      try {
        const parsed = JSON.parse(script.textContent);
        for (const entry of Array.isArray(parsed) ? parsed : [parsed]) {
          nodes.push(entry);
          if (Array.isArray(entry?.["@graph"])) nodes.push(...entry["@graph"]);
        }
      } catch {
        // Structured data is optional.
      }
    }
    const products = nodes.filter(entry => [entry?.["@type"]].flat().includes("Product"));
    return products.find(entry => reviews.sameProduct(entry.url, product, page.url.href)) ||
      (products.length === 1 && !products[0].url ? products[0] : null);
  }

  function detailFields(document, page, product) {
    const data = productJson(document, product, page);
    const meta = (property) => document.querySelector('meta[property="' + property + '"]')?.content;
    const title = text(data?.name) || firstText(document, "h1") || text(meta("og:title"));
    if (!title) return null;
    const offer = [data?.offers].flat().find(value => value && (!value.priceCurrency || value.priceCurrency === "BRL"));
    const value = offer?.price ?? offer?.lowPrice ?? meta("product:price:amount");
    const currency = meta("product:price:currency");
    const structuredPrice = (!currency || currency === "BRL") && /^\d+(?:[.,]\d{1,2})?$/.test(String(value))
      ? Number(String(value).replace(",", ".")) : undefined;
    const visiblePrice = [...document.querySelectorAll('.product-intro__head-price,[data-testid="pdp-price"],[data-testid="product-detail-price"]')]
      .filter(reviews.visible).map(element => amount(cardText(element))).find(value => value > 0);
    const image = [data?.image].flat()[0];
    return {
      title, price: visiblePrice ?? structuredPrice, photo: imageUrl(page.url, image?.url || image, meta("og:image")),
      rating: data?.aggregateRating?.ratingValue,
      reviews: data?.aggregateRating?.reviewCount ?? data?.aggregateRating?.ratingCount
    };
  }

  function record(product, fields) {
    const url = new URL(product.url);
    const idParam = url.searchParams.has("goods_id") ? "goods_id" : "product_id";
    const goodsId = url.searchParams.get(idParam);
    url.hash = "";
    url.search = "";
    if (product.platform === "shein" && goodsId === product.item_id && !/-p-\d+/i.test(url.pathname)) {
      url.searchParams.set(idParam, goodsId);
    }
    const title = fields.title.slice(0, 500);
    const rating = Number(String(fields.rating ?? "").replace(",", "."));
    const reviews = Number(fields.reviews);
    const metric = fields.monthly ? "monthly_sold" : "historical_sold";
    const sold = fields.sold ? fields.sold + " Vendidos" : undefined;
    if (product.platform === "shein") {
      return {
        goods_id: product.item_id, goods_name: title, product_url: url.href, goods_img: fields.photo,
        sale_price: fields.price, [fields.monthly ? "monthly_sold_text" : "sold_num_text"]: sold,
        mall_name: fields.shop,
        comment_rank_average: rating > 0 && rating <= 5 ? rating : undefined,
        comment_num: Number.isInteger(reviews) && reviews >= 0 ? reviews : undefined
      };
    }
    const exactSold = fields.sold && /^\d+(?:\.\d{3})*$/.test(fields.sold)
      ? Number(fields.sold.replace(/\./g, "")) : undefined;
    return {
      shopid: product.shop_id, itemid: product.item_id, name: title, price_brl: fields.price, image_url: fields.photo,
      [metric]: exactSold, [metric + "_text"]: sold, shop_name: fields.shop,
      item_rating: rating > 0 && rating <= 5 ? {
        rating_star: rating, rating_count: Number.isInteger(reviews) && reviews >= 0 ? [reviews] : []
      } : undefined
    };
  }

  function scan(document, page, includeDetail = true) {
    const found = new Map();
    const nearbyProducts = new WeakMap();
    const detail = includeDetail && reviews.productPage(page.url.href);
    if (detail) {
      const fields = detailFields(document, page, detail);
      if (fields) found.set(identity(detail), record(detail, fields));
    }
    for (const anchor of document.querySelectorAll(LINKS)) {
      const product = productLink(anchor, page);
      if (!product || !reviews.visible(anchor)) continue;
      const key = identity(product);
      if (found.has(key)) continue;
      const fields = cardFields(anchor, cardFor(anchor, page, key, nearbyProducts), page);
      if (fields) found.set(key, record(product, fields));
    }
    return found;
  }

  function payload(platform, products) {
    if (platform === "shein") {
      return { latam_collector: { platform, kind: "products", source: "page_dom", version: 1 }, data: { products } };
    }
    return { items: products };
  }

  globalThis.LatAmProductCards = { SOURCE, publicPage, sourcePage, categoryContext, scan, payload };
})();
