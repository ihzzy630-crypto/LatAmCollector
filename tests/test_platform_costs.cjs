const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

// Load the browser module without changing the project's CommonJS setup.
const source = fs.readFileSync(require.resolve("../static/platform_costs.js"));
const ready = import("data:text/javascript;base64," + source.toString("base64"));
const near = (actual, expected) =>
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) < 1e-8, actual + " vs " + expected);

// Synthetic amounts and pack sizes. Never depend on the original workbook in CI.
const box = {
  unit:2.5, qty:4, rate:.75, length:30, width:25, height:40, pack:12.5,
  cbm:2000, inland:1.2, warehouse:2.25, loss:5
};

test("Convert purchase and inland once, keep fractional packs, apply damage to BE only", async () => {
  const {costing} = await ready;
  const c = costing(box);
  near(c.purchase, 7.5);
  near(c.sea, 3.708);
  near(c.inland, .9);
  near(c.land, 12.108);
  near(c.damage, .6054);
  near(c.total, 14.9634);
  const landed = costing({...box, mode:"land", land:c.land});
  near(landed.total, c.total);
  const allIn = costing({...box, mode:"total", land:c.land, total:c.total});
  near(allIn.total, c.total);
  assert.deepEqual(costing({mode:"total", total:9}), {total:9});
});

test("Platform fee brackets include each lower bound and do not round intermediate costs", async () => {
  const {measure, platformDefaults} = await ready;
  for (const [kind, price, platform] of [
    ["shopee",7.99,3.995], ["shopee",8,6.1],
    ["shopee",79.99,20.498], ["shopee",80,27.2],
    ["shopee",99.99,29.9986], ["shopee",100,34],
    ["shopee",199.99,47.9986], ["shopee",200,54],
    ["tk",49.99,11.9984], ["tk",50,12]
  ]) {
    const r = measure(kind, price, 2, platformDefaults[kind]);
    near(r.platform, platform);
    near(r.commission, kind === "tk" ? price * .1 : 0);
  }
});

test("Inverse pricing skips invalid tiers and distinguishes strict margins from break-even", async () => {
  const {minimumPrice, platformDefaults:{shopee, tk}} = await ready;
  assert.equal(minimumPrice("shopee", 2.08, shopee), 11.75);
  assert.equal(minimumPrice("shopee", 40.3, shopee), 90.81);
  assert.equal(minimumPrice("shopee", 46, shopee), 106.46);
  assert.equal(minimumPrice("shopee", 104, shopee), 209.68);
  assert.equal(minimumPrice("shopee", 4.7, shopee, 10), 20);
  assert.equal(minimumPrice("shopee", 4.7, shopee, 10, true), 20.01);
  assert.equal(minimumPrice("tk", 23, tk), 50);
  assert.equal(minimumPrice("tk", 15.5, tk, 15, true), 50.01);
  assert.equal(minimumPrice("tk", 6, {...tk, ads:95}), null);
});

test("Discount rounds to cents, reselects the bracket, and shocks only ad spend", async () => {
  const {measure, platformDefaults:{shopee, tk}} = await ready;
  const ordinary = measure("shopee", 86.73, 7.3, shopee);
  const stress = measure("shopee", 86.73, 7.3, shopee, 10, 5);
  near(ordinary.profit, 30.4726);
  near(stress.price, 78.06);
  near(stress.platform, 20.112);
  near(stress.ads, 78.06 * .24);
  near(stress.profit, 28.0106);
  near(stress.roi, 78.06 / (28.0106 + 78.06 * .24));
  const down = measure("tk", 52.55, 7.3, tk, 10, 5);
  near(down.price, 47.30);
  near(down.profit, 11.877);
  near(down.adLimit, (11.877 + 47.3 * .2) / 47.3 * 100);
  assert.equal(measure("tk", 9, 40, tk).roi, null);
});

test("Quoted landed limits allow the last affordable cent, never the next one", async () => {
  const {costing, measure, landedLimits, platformDefaults} = await ready;
  for (const kind of ["shopee", "tk"]) {
    const s = platformDefaults[kind];
    const {cap, balance} = landedLimits(kind, 32.47, s, 2.25, 5, s.target);
    const at = land => measure(kind, 32.47, costing({...box, mode:"land", land}).total, s);
    assert.ok(at(cap).margin >= s.target - 1e-8);
    assert.ok(at(cap + .01).margin < s.target);
    assert.ok(at(balance).profit >= -1e-8);
    assert.ok(at(balance + .01).profit < 0);
  }
});

test("Invalid or absent inputs never become free stock or zero fees", async () => {
  const {costing, measure, landedLimits, platformDefaults:{shopee, tk}} = await ready;
  for (const bad of [{pack:0}, {qty:1.2}, {rate:null}, {unit:NaN}, {inland:-1}, {warehouse:null},
                     {mode:"land", land:""}, {mode:"total", total:null}]) {
    assert.equal(costing({...box, ...bad}), null);
  }
  assert.equal(measure("shopee", null, 7, shopee), null);
  assert.equal(measure("shopee", 23, 0, shopee), null);
  assert.equal(measure("tk", 23, 7, {...tk, creator:null}), null);
  assert.equal(measure("tk", 23, 7, {...tk, ads:null}), null);
  assert.equal(landedLimits("shopee", 22, shopee, null, 5, 10), null);
});

test("Workbook inspection counts missing cells separately and locates all mismatches", async () => {
  const {inspectRows, platformDefaults:{shopee, tk}} = await ready;
  const row = {row:101, mode:"land", land:10, warehouse:2.5, expectedLand:10,
    tk:{...tk, price:45, expected:7.3}, shopee:{...shopee, price:40, expected:4.9}};
  const changed = {...row, row:102, expectedLand:9.9, tk:{...row.tk, ads:12},
    shopee:{...row.shopee, expected:5}};
  const missing = {...row, row:103, tk:{...row.tk, price:null}, shopee:{...row.shopee, expected:null}};
  const invalid = {...row, row:104, land:null};
  assert.deepEqual(inspectRows([row, changed, missing, invalid]), {
    land:2, tk:1, shopee:1, missing:5, diffs:["BE102", "U102", "AC102"]
  });
});

test("A first typed price belongs to its platform, shared costs survive switching", async () => {
  const {blank,fieldOwner}=await import("../static/dual_profit.js");
  const {measure,minimumPrice,costing}=await ready;
  const x=blank();
  assert.equal(x.shopee.price,null);
  fieldOwner(x,"shopee","price").price=12;
  assert.equal(x.tk.price,null);
  fieldOwner(x,"tk","price").price=14;
  fieldOwner(x,"shopee","total").total=5;
  assert.equal(x.price,undefined);
  assert.equal(x.shopee.price,12);
  assert.equal(x.tk.price,14);
  const total=costing(x).total;
  near(measure("shopee",x.shopee.price,total,x.shopee).profit,-2.78);
  near(measure("tk",x.tk.price,total,x.tk).profit,-1.44);
  assert.equal(minimumPrice("shopee",total,x.shopee),16.97);
  fieldOwner(x,"shopee","ads").ads=0;
  assert.equal(minimumPrice("shopee",total,x.shopee),12.67);
  assert.equal(minimumPrice("shopee",total,{...x.shopee,tax:null}),null);
  assert.equal(x.tk.ads,15);
  assert.equal(blank().shopee.price,null);
});
