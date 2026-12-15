const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const hook = require("node:fs").readFileSync("chrome_extension/page_hook.js", "utf8");

test("paused Shopee list permits only current normal product detail without resuming", () => {
  const checkpoint = { page: 3 };
  const page = "https://shopee.com.br/product/123/456";
  const detail = "https://shopee.com.br/api/v4/pdp/get_pc?item_id=456";
  const sent = [];
  const ctx = {
    URL, location: { href: page }, currentPage: () => page,
    LatAmReviews: require("../chrome_extension/review_core.js"),
    platformFromUrl: () => "shopee", isReviewRequest: () => false,
    currentShopeeIssue: () => ctx.issue, shopeeListIssue: () => "",
    stopShopee: () => { ctx.shopeeBlocked = true; },
    shopeeBlocked: false, shopeeCheckpoint: checkpoint,
    rememberSearch() {}, rememberShopeeCategory: () => false,
    hasShopeeSearch: () => false, sendCapture: url => sent.push(url)
  };
  vm.runInNewContext(hook.slice(hook.indexOf("  function publish("), hook.indexOf("  function delay(")), ctx);
  ctx.publish(detail, {});
  ctx.publish(detail, {}, page + "7");
  ctx.publish("https://shopee.com.br/api/v4/search/search_items", {});
  ctx.issue = "challenge";
  ctx.publish(detail, {});
  assert.deepEqual(sent, [detail]);
  assert.equal(ctx.shopeeCheckpoint, checkpoint);
  assert.equal(ctx.shopeeBlocked, true);
});
