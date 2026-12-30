// Local picker. Importing creates references only; no catalog writes, extra sales or bookmarks.
import {keyOf,shortlist} from "./arrival_model.js?v=0.10.52-r5";
const STORE="leida-arrival-comparison-v1";
const endpoint="/api/radar/arrival/catalog";
const pageSize=8;
const num=new Intl.NumberFormat("zh-CN");
const qty=v=>Number.isFinite(v)?num.format(v):"—";
const money=v=>Number.isFinite(v)?v.toFixed(2):"—";
const signed=v=>v>0?"+"+money(v):money(v);
const home="https://shopee.com.br/product/";
export const identity=p=>[p.id,p.shop_id,p.item_id].join(":");
export const validKey=k=>typeof k==="string" && /^[1-9]\d{0,17}:\d{1,24}:\d{1,24}$/.test(k);
export function reference(p){
  if(!p || !validKey(identity(p)))return null;
  return {id:p.id,shop_id:String(p.shop_id),item_id:String(p.item_id),
    title:String(p.title||p.item_id).slice(0,300),price:p.price};
}
export function refLink(p,esc){
  if(!reference(p))return "";
  return `<a class="pick-ref" target="_blank" rel="noreferrer" title="${esc(p.title)}" href="${home}${p.shop_id}/${p.item_id}">${esc(p.title)} ↗</a>`;
}
export function loadKeys(storage){
  try{
    const saved=JSON.parse(storage.getItem(STORE)||"[]");
    if(Array.isArray(saved))return [...new Set(saved.filter(validKey))];
  }catch{}
  return [];
}
export function addCandidate(plan,p,group){
  if(!group || !p?.group || !group.k || !Number.isFinite(p.units) || keyOf(p)!==keyOf(group)
      || !reference(p) || !(p.price>0 && p.price<40))return "unavailable";
  if(plan.some(r=>r.source && identity(r.source)===identity(p)))return "existing";
  const row=plan.find(r=>keyOf(r)===keyOf(group));
  if(row){
    if(row.source)return "existing";
    row.source=reference(p);
    return "linked";
  }
  plan.push({group:group.group,band:group.band,price:p.price,n:1,land:"",fee:"",inclusive:true,source:reference(p)});
  return "added";
}
export function riskLabel(r,esc){
  if(r.pick)return `<span class="arr-flag ready">${esc(r.reason)}</span>`;
  const messages=r.warnings.length?r.warnings:[r.reason];
  return `<span class="arr-risk">${messages.map(x=>"<span>"+esc(x)+"</span>").join(" ")}</span>`;
}
export function mountPicker(root,ui,snapshot,attach){
  const {api,jsonOptions,escapeHtml:esc,toast,productImage,observeImages}=ui;
  const id=k=>root.querySelector("#pick-"+k);
  const panel=id("comparison");
  let keys=[];
  try{keys=loadKeys(localStorage);}catch{}
  let known=new Map(), selected=new Map(), page=1, part=1, matching=[], pageData=[], reportId, view;
  let controller=null, seq=0, syncId=0, syncError="", savingError=false;
  const dialog=document.createElement("dialog");
  dialog.id="pick-box";dialog.setAttribute("aria-labelledby","pick-title");
  dialog.innerHTML=`
    <header class="panel-head"><div><h2 id="pick-title">从采集库导入</h2>
    <small>先加入商品对比，确认后再加入千单组合。不会改变收藏或样本统计。</small></div>
    <button type="button" data-cancel class="btn small secondary">取消</button></header>
    <form id="pick-search">
      <label>商品范围<select name="scope">
        <option value="current">当前筛选的同价组</option>
        <option value="matched">全部家用同价组</option>
        <option value="all">采集库全部低价商品</option>
      </select></label>
      <label class="pick-keyword">商品、店铺、品类或商品 ID<input name="q" type="search" maxlength="120" placeholder="如 保鲜罩、capa"></label>
      <label>最低价 R$<input name="min_price" type="number" inputmode="decimal" step=".01" min="0" max="39.99" placeholder="0"></label>
      <label>最高价 R$<input name="max_price" type="number" step=".01" min=".01" max="39.99" placeholder="39.99"></label>
      <label>最低月销<input name="min_units" type="number" min="0" step="1" placeholder="不限"></label>
      <label>最低评分<input name="min_rating" type="number" min="0" max="5" step=".01" placeholder="0 – 5"></label>
      <label>最少评价<input name="min_reviews" type="number" min="0" step="1" placeholder="不限"></label>
      <div class="actions">
        <select name="order" aria-label="排序"><option value="units">月销从高到低</option><option value="price">售价从低到高</option><option value="rating">评分从高到低</option><option value="reviews">评价数从高到低</option><option value="latest">最近采价优先</option></select>
        <label class="pick-only"><input type="checkbox" name="favorite"> 只看收藏</label>
        <span id="pick-hint"></span>
        <button class="text-button" type="reset">重置</button>
        <button class="btn small" type="submit">筛选</button>
      </div>
    </form>
    <div id="pick-results" class="table-scroll" aria-live="polite"></div>
    <footer class="actions">
      <div class="actions"><button class="btn small secondary" data-turn="-1">上一页</button><span id="pick-page"></span>
      <button class="btn small secondary" data-turn="1">下一页</button></div>
      <span id="pick-count" role="status"></span>
      <button class="text-button" data-clear>清空勾选</button><button class="btn" id="pick-import">导入对比</button>
    </footer>`;
  root.append(dialog);
  const form=id("search"), field=name=>form.elements.namedItem(name);
  const scroller=id("results");
  const status=(msg,error=false)=>{
    id("hint").textContent=msg;
    id("hint").classList.toggle("arr-negative",error);
  };
  const toText=(p,field)=>qty(p[field]);
  const product=p=>`<div class="pick-product">${productImage(p,"thumb")}<div>
     ${refLink(p,esc)}<small>${p.is_favorite?"★ ":""}${esc(p.shop_name||"店铺 "+p.shop_id)} · ${esc(p.group||p.category||"未分类")}</small></div></div>`;
  const volume=p=>`${p.estimated&&p.units!=null?"约 ":""}${qty(p.units)}<small>${p.day?esc(p.day):p.estimated?"估算档位":"库内记录"}</small>`;
  const price=v=>`<b class="${v==null?"":v>0?"arr-ok":"arr-negative"}">${signed(v)}</b>`;
  function assess(p){
    const {s,total,discount,extra,groups,asOf}=snapshot();
    return shortlist(groups.get(keyOf(p)),s,total,discount,extra,asOf,p);
  }
  function warning(p,r=assess(p)){
    return r.pick?"":riskLabel(r,esc);
  }
  function collect(){
    const scope=field("scope").value;
    const body={q:field("q").value.trim(),order:field("order").value,
      scope:scope==="all"?"all":"matched",favorite:field("favorite").checked};
    if(scope==="current")body.groups=matching;
    for(const name of ["min_price","max_price","min_units","min_rating","min_reviews"])
      if(field(name).value!=="")body[name]=field(name).valueAsNumber;
    return body;
  }
  function setPager(active=false,pages=1){
    dialog.querySelector('[data-turn="-1"]').disabled=!active||page<=1;
    dialog.querySelector('[data-turn="1"]').disabled=!active||page>=pages;
  }
  function counter(){
    const count=selected.size;
    id("count").textContent=`已选 ${count} 件`;
    id("import").textContent=`导入对比${count?" ("+count+")":""}`;
    id("import").disabled=!count;
    dialog.querySelector("[data-clear]").disabled=!count;
    const eligible=[...scroller.querySelectorAll("[data-checkbox]:not(:disabled)")];
    const all=id("all");
    if(all){
      all.disabled=!eligible.length;
      all.checked=!!eligible.length && eligible.every(el=>el.checked);
      all.indeterminate=!all.checked && eligible.some(el=>el.checked);
    }
  }
  function drawResults(result){
    const {groups}=snapshot(),existing=new Set(keys);
    page=result.page;
    pageData=result.items;
    id("page").textContent=`${qty(result.total)} 件 · ${page} / ${result.pages} 页`;
    setPager(true,result.pages);
    scroller.innerHTML=pageData.length?`<table><thead><tr>
      <th><input type="checkbox" id="pick-all" aria-label="选择本页未导入商品"></th>
      <th>商品与店铺</th><th>售价 R$</th><th>月销量</th><th>评分 / 评价</th>
      <th>压力贡献 R$</th><th>采购风险</th></tr></thead><tbody>${pageData.map((p,i)=>{
        const uid=identity(p),picked=existing.has(uid),g=groups.get(keyOf(p)),r=assess(p),calc=r.test;
        return `<tr class="${picked?"pick-saved":""}">
          <td><input data-checkbox="${i}" type="checkbox" aria-label="选择 ${esc(p.title)}" ${picked?"disabled":""} ${selected.has(uid)||picked?"checked":""}></td>
          <td>${product(p)}</td><td>${money(p.price)}</td><td>${volume(p)}</td>
          <td>${p.rating?money(p.rating):"—"} / ${toText(p,"review_count")}</td>
          <td>${price(calc?.stress.contribution)}</td><td>${riskLabel(r,esc)}${picked?"<small>已导入</small>":g?"":"<small>仅比价</small>"}</td></tr>`;
      }).join("")}</tbody></table>`:'<p class="empty">没有符合条件的商品。可以放宽月销限制，或切换商品范围。</p>';
    scroller.scrollTop=0;
    counter();observeImages(scroller);
  }
  async function search(n=1){
    const body=collect();
    const idSeq=++seq;
    controller?.abort();
    controller=new AbortController();
    setPager();
    pageData=[];
    id("page").textContent="";
    if((body.min_price||0)>(body.max_price??39.99)){
      status("最低价不能超过最高价",true);
      scroller.innerHTML='<p class="empty">请调整价格区间。</p>';return;
    }
    status("读取本机商品中…");
    scroller.innerHTML='<p class="empty">正在筛选…</p>';
    try{
      const result=await api(endpoint,{...jsonOptions("POST",{...body,page:n}),signal:controller.signal});
      if(idSeq!==seq || !dialog.open)return;
      status(body.scope==="all"?"仅比价商品不计入千单组合":"单件低于 R$40 · 近 30 天有明确月销");
      drawResults(result);
    }catch(e){
      if(idSeq===seq && dialog.open){status("读取失败",true);scroller.textContent=e.message;}
    }
  }
  function persist(){
    try{localStorage.setItem(STORE,JSON.stringify(keys));savingError=false;}catch{savingError=true;}
  }
  function render(){
    if(!keys.length){panel.hidden=true;panel.replaceChildren();return;}
    panel.hidden=false;
    const {plan,groups,months}=snapshot();
    const pages=Math.ceil(keys.length/pageSize);
    part=Math.max(1,Math.min(part,pages));
    const chosen=keys.slice((part-1)*pageSize,part*pageSize);
    const body=chosen.map((uid,i)=>{
      const p=known.get(uid);
      const remove=`<button class="text-button" data-forget="${i}" title="仅移出对比清单">移出</button>`;
      if(!p)return `<tr><td colspan="7">${syncError?"暂时无法载入":syncId?"商品不在当前低价库中":"载入中…"} · ID ${esc(uid.split(":")[2])}</td><td>${remove}</td></tr>`;
      const g=groups.get(keyOf(p)),a=plan.find(x=>keyOf(x)===keyOf(p)),r=assess(p),calc=r.test;
      const isLinked=plan.some(x=>x.source && identity(x.source)===uid);
      const action=isLinked||a?.source?"查看组合":a?"关联已有行":"加入千单组合";
      const help=isLinked?"已加入":a?.source?"同组只计一次":a?"保留原报价与款数":r.pick?"优先询价":"仅加入候选";
      return `<tr><td>${product(p)}${warning(p,r)}</td>
        <td>${money(p.price)}<small>同组 ${money(g?.price)}</small></td>
        <td>${volume(p)}</td>
        <td>${g?g.months.map(m=>Number.isFinite(m.p50)?m.p50.toFixed(1):"—").join(" / "):"—"}<small>${g?"同组 "+g.k+" 条月销":"未匹配同价组"}</small></td>
        <td>${price(calc?.base.contribution)}<small>压力 ${signed(calc?.stress.contribution)}</small></td>
        <td>${money(calc?.stress.cap)}<small>${esc(calc?.verdict||"不可测算")}</small></td>
        <td>${g?`<button class="btn small soft" data-plan-index="${i}">${action}</button><small>${esc(help)}</small>`:"仅比价"}</td>
        <td>${remove}</td></tr>`;
    }).join("");
    panel.innerHTML=`<div class="panel-head">
      <h2>已导入商品对比 <span class="small muted">${keys.length} 件</span></h2>
      <div class="actions"><span class="muted small">${savingError?"存储空间不足，关闭页面会丢失本次修改":syncError||"按商品价算贡献，销量预测用同组中位数"}</span>
      ${syncError?'<button class="text-button" data-retry>重试</button>':""}
      ${pages>1?`<button class="btn small secondary" data-slice="-1" ${part<=1?"disabled":""}>上一页</button>${part} / ${pages}<button class="btn small secondary" data-slice="1" ${part>=pages?"disabled":""}>下一页</button>`:""}
      <button class="text-button" data-fold>${view?"展开":"收起"}</button></div>
      </div>
      ${view?"":`<div class="table-scroll"><table><thead><tr><th>商品与店铺</th><th>售价 R$</th><th>月销量</th><th>${months.map(x=>esc(x)).join(" / ")} 件/日</th><th>单件贡献 R$</th><th>达标成本上限</th><th>千单组合</th><th></th></tr></thead><tbody>${body}</tbody></table></div>`}`;
    if(!view && !dialog.open && !root.hidden)observeImages(panel);
  }
  async function sync(){
    const n=++syncId;
    if(!keys.length)return render();
    const next=new Map();
    syncError="";
    try {
      for(let i=0;i<keys.length;i+=250){
        const ids=keys.slice(i,i+250).map(x=>Number(x.split(":")[0]));
        const result=await api(endpoint,jsonOptions("POST",{scope:"selected",ids}));
        if(n!==syncId)return;
        for(const p of result.items)next.set(identity(p),p);
      }
      known=next;
    }catch{if(n!==syncId)return;known.clear();syncError="商品更新失败，请重试";}
    render();
  }
  function open(){
    matching=snapshot().filtered.map(keyOf);
    selected=new Map();
    field("scope").options[0].textContent=`当前筛选 · ${matching.length} 组`;
    field("scope").value="current";
    for(const input of form.querySelectorAll("input"))input.value="";
    field("favorite").checked=false;
    field("order").value="units";
    dialog.showModal();field("q").focus();counter();search();
  }
  form.onsubmit=e=>{e.preventDefault();search();};
  form.onreset=()=>queueMicrotask(()=>search());
  form.onchange=e=>{
    if(e.target.matches("select,input[type=checkbox]") && form.checkValidity())search();
  };
  form.oninput=e=>{if(e.target.matches("input:not([type=checkbox])"))status("按回车或点击筛选应用条件");};
  dialog.onchange=e=>{
    if(e.target===id("all")){
      scroller.querySelectorAll("[data-checkbox]:not(:disabled)").forEach(el=>el.checked=e.target.checked);
    }
    if(e.target===id("all") || e.target.hasAttribute("data-checkbox")){
      for(const box of scroller.querySelectorAll("[data-checkbox]:not(:disabled)")){
        const p=pageData[+box.dataset.checkbox],u=identity(p);
        if(box.checked)selected.set(u,p);else selected.delete(u);
      }
      counter();
    }
  };
  dialog.onclick=e=>{
    const b=e.target.closest("button");if(!b)return;
    if(b.hasAttribute("data-cancel"))dialog.close();
    else if(b.dataset.turn && form.reportValidity())search(page+Number(b.dataset.turn));
    else if(b.hasAttribute("data-clear")){selected.clear();scroller.querySelectorAll("[data-checkbox]:not(:disabled)").forEach(x=>x.checked=false);counter();}
    else if(b===id("import") && selected.size){
      const count=selected.size;
      keys=[...new Set([...selected.keys(),...keys])];part=1;view=false;
      for(const [k,p] of selected)known.set(k,p);
      persist();dialog.close();render();sync();
      panel.scrollIntoView({block:"nearest"});
      toast(`已加入 ${count} 件商品对比`);
    }
  };
  dialog.onclose=()=>{seq++;controller?.abort();selected.clear();if(!root.hidden)observeImages(panel);};
  panel.onclick=e=>{
    const b=e.target.closest("button");if(!b)return;
    e.stopPropagation();
    if(b.hasAttribute("data-fold"))view=!view;
    if(b.hasAttribute("data-retry"))return sync();
    if(b.dataset.slice)part+=Number(b.dataset.slice);
    if(b.dataset.forget!==undefined){
      const i=(part-1)*pageSize+Number(b.dataset.forget);
      known.delete(keys[i]);keys.splice(i,1);persist();
    }
    if(b.dataset.planIndex!==undefined){
      const p=known.get(keys[(part-1)*pageSize+Number(b.dataset.planIndex)]);
      if(p)attach(p);
      return;
    }
    render();
  };
  return {open,warning,update(report){
    if(reportId!==report){reportId=report;sync();}
    else render();
  }};
}
