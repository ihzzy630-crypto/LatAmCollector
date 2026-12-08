const fs=require('fs'), vm=require('vm'), assert=require('assert/strict');
const src=fs.readFileSync('chrome_extension/page_hook.js','utf8');
const ctx={platformFromUrl:()=>'shein',location:{pathname:'/list'},document:{body:{innerText:'商品 '.repeat(7000)+'请点击以完成以下操作以验证您是人类'},querySelectorAll:()=>[],querySelector:()=>true}};
vm.createContext(ctx);vm.runInContext(src.slice(src.indexOf('  function sheinPageIssue'),src.indexOf('  function isSheinChallenge')),ctx);
assert.equal(ctx.sheinPageIssue(),'challenge');ctx.document.body.innerText='商品';assert.equal(ctx.sheinPageIssue(),'');console.log('PASS long list with Chinese verification prompt and return to list');

