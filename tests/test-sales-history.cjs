"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const script = file => readFileSync(join(__dirname, "..", file), "utf8");
const extension = {};
runInNewContext(script("chrome_extension/product_cards.js"), extension);
const { shopeeSales } = extension.LatAmProductCards;
const dashboard = script("static/app.js");
const context = { URL, priceDateTime: {}, localTimestamp: v => v, escapeHtml: String,
  number: v => Number(v).toLocaleString("en-US") };
runInNewContext(dashboard.slice(dashboard.indexOf("function salesTrend("),
  dashboard.indexOf('document.addEventListener("visibilitychange"')), context);

test("Portuguese and English sales labels remain separate", () => {
  const item = shopeeSales("1mil+ sold 137 Sold/Month");
  assert.equal(item.historical_sold_text, "1mil+ Vendidos");
  assert.equal(item.historical_sold, undefined);
  assert.equal(item.monthly_sold, 137);
  const pt = shopeeSales("1.738 Vendidos · 110 vendidos por mês");
  assert.equal(pt.historical_sold, 1738);
  assert.equal(pt.monthly_sold, 110);
  assert.equal(shopeeSales("0 vendido(s)").historical_sold, 0);
  assert.deepEqual(Object.keys(shopeeSales("1.200 vendidos no mundo")), []);
  assert.deepEqual(Object.keys(shopeeSales("R$ 98,00 4.9 estrelas")), []);
});

test("sales summary prefers precise counts and the table retains missing cells", () => {
  const data = {
    historical: [
      {at:"2026-12-12T08:19:47Z",value:1693,source:"legacy",delta:null},
      {at:"2026-12-15T14:22:09Z",value:1738,source:"list",delta:45},
      {at:"2026-12-15T14:23:00Z",value:1000,source:"detail",estimated:true,delta:null}
    ],
    monthly: [
      {at:"2026-12-12T08:19:47Z",value:137,source:"legacy",delta:null},
      {at:"2026-12-15T14:22:09Z",value:110,source:"list",delta:-27}
    ]
  };
  const both = context.salesTable(data, "both");
  assert.match(both, /最近精确值.*[\s\S]*?1,738/);
  assert.match(both, /\+45/);
  assert.match(both, /-27/);
  assert.match(both, /1,000.*估算.*<td>—<\/td>.*详情/);
  assert.equal((both.match(/<tr>/g) || []).length, 4);
  assert.match(context.salesDifference({delta:0}), /持平/);
  assert.match(context.salesDifference({delta:0, estimated:true}), /同档/);
  const trend = context.salesTable(data, "historical");
  assert.equal((trend.match(/<circle /g) || []).length, 2);
  assert.equal(context.salesTable(data, "monthly").includes("1,738"), false);
  assert.match(context.salesTable({monthly:[]}, "monthly"), /去 Shopee 搜索/);
});

test("search opens only Shopee Brazil and treats title as text", () => {
  const link = new URL(context.shopeeTitleSearch("Porta Detergente & Louça ?x=2"));
  assert.equal(link.origin + link.pathname, "https://shopee.com.br/search");
  assert.deepEqual([...link.searchParams], [["keyword", "Porta Detergente & Louça ?x=2"]]);
  assert.equal(context.shopeeTitleSearch("未命名商品"), "");
  assert.equal(context.shopeeTitleSearch(""), "");
});
