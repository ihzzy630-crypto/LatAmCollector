const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const source = fs.readFileSync(require.resolve("../static/profit.js"), "utf8");
const moduleReady = import("data:text/javascript;base64," + Buffer.from(source).toString("base64"));

test("profit includes fees, optional inland adjustment and rounded minimum price", async () => {
  const { calculate } = await moduleReady;
  const x = { price:50, unit:5, qty:2, rate:0.8, inland:4, override:2, warehouse:3, service:2,
    platform:10, tax:8, loss:3, sfp:6, creator:3, ads:15, target:10 };
  const r = calculate(x);
  assert.equal(r.cost,42.5);
  assert.equal(r.profit,7.5);
  assert.equal(r.budget,500);
  assert.equal(r.floor,36.37);
  assert.equal(r.goal,44.45);
  assert.equal(calculate({...x,extra:true}).cost,46.5);
  const loss = calculate({...x,price:1});
  assert.equal(loss.roi,null);
  assert.equal(loss.budget,null);
  assert.equal(calculate({...x,ads:70}).floor,null);
  assert.equal(calculate({...x,override:"",length:100,width:100,height:100,cbm:5000,pack:100}).sea,41.2);
});
