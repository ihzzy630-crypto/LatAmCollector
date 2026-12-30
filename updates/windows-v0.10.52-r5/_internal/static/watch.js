const hhmm=new Intl.DateTimeFormat("zh-CN",{timeZone:"Asia/Shanghai",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
const br=new Intl.DateTimeFormat("zh-CN",{timeZone:"Etc/GMT+3",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
const dateText=(stamp,tz=br)=>stamp && Number.isFinite(+new Date(stamp))?tz.format(new Date(stamp)):"—";
const cash=p=>Number.isFinite(p)?"R$ "+p.toFixed(2):"—";
const diff=v=>v==null?"—":v===0?"持平":(v>0?"涨 ":"降 ")+cash(Math.abs(v));
export function compare(p,day){
  const list=p.quotes.filter(v=>v.day<=day);
  const now=list[0]?.day===day?list[0]:null, prior=list[now?1:0];
  const delta=now && prior ? Math.round((now.price-prior.price)*100)/100:null;
  const state=!now?"miss":!prior?"first":delta>0?"up":delta<0?"down":"same";
  return {p,now,prior,delta,state};
}
export function mount(root,ui){
  const {escapeHtml:esc,money,api,observeImages,productImage}=ui;
  const $=n=>document.getElementById("wp-"+n);
  let data,s,filter="all",date="",seq=0,timeout,showId,lastUpdate="",limit=40;
  const css=document.createElement("link");
  css.rel="stylesheet";css.href="/static/watch.css?v=0.10.51";document.head.append(css);
  root.innerHTML=`<section class="panel">
    <header class="panel-head">
      <div><h2>收藏复盘 <span class="muted small" id="wp-total"></span></h2><p class="muted small" id="wp-note" role="status">正在连接 Chrome 助手…</p></div>
      <div class="actions">
        <button class="btn secondary" id="wp-auto" disabled>每日 20:00</button>
        <button class="btn" id="wp-run" disabled>立即复查收藏</button>
      </div>
    </header>
    <div id="wp-nav" class="actions">
      <label>巴西日期（仅回看价格） <input type="date" id="wp-day"></label>
      <button class="btn small secondary" id="wp-today">今天</button>
      <div id="wp-types" class="segmented"></div>
      <input id="wp-search" type="search" placeholder="搜索收藏商品或店铺" aria-label="搜索收藏">
      <a data-route href="?page=products&amp;favorite=1">管理收藏 ›</a>
    </div>
    <div id="wp-list" aria-live="polite"></div>
    <p class="panel-note">按巴西日期记录每天最后一次有效售价，涨跌对比此前最近有记录的一天。未采到的日期留空。点击商品名看每日记录。</p>
  </section>
  <details id="wp-timer" class="panel panel-body"><summary>每周优化计时与额度</summary><div id="wp-usage"></div></details>`;
  function meter(){
    if(root.hidden || !$("timer").open)return;
    const v=data?.timer;
    if(!v?.asof){$("usage").textContent="暂无本机维护记录";return;}
    const now=Math.floor(Date.now()/1000);
    const duration=t=>Math.floor(t/3600)+" 小时 "+Math.floor(t%3600/60)+" 分";
    const left=t=>t>now?duration(t-now)+"后预计重置":"等待下次核对";
    const used=now>=v.nextWeek?0:v.used+(v.deadline?Math.max(0,Math.min(v.deadline,now)-v.asof):0);
    $("usage").innerHTML=`<p>本周维护已用 ${duration(used)}，剩余 ${duration(Math.max(0,v.limit-used))}。北京时间周一重新计时。</p>
      <p>额度上次核对于 ${dateText(v.at*1000,hhmm)}（北京）　短时余 ${v.short}% · ${left(v.shortReset)}　每周余 ${v.weekly}% · ${left(v.weekReset)}</p>`;
  }
  $("timer").ontoggle=meter;
  setInterval(meter,30000);
  function disconnected(){
    $("note").textContent="请用装有新版 Leida 助手的 Chrome 打开，保持浏览器和本地服务运行。";
    $("run").disabled=$("auto").disabled=true;
  }
  function action(which){
    clearTimeout(timeout);
    timeout=setTimeout(disconnected,8000);
    window.dispatchEvent(new CustomEvent("leida-daily-action",{detail:which}));
  }
  function status(){
    if(!s)return;
    $("note").textContent=[s.running?"本轮已记录 "+s.ok+" / "+(s.count??"—")+" 件":s.paused?"已暂停":"",
      s.note,s.armed===false?"定时未生效，请重开每日复查":s.enabled&&!s.paused?"下次 "+dateText(!s.running&&s.scheduled?s.scheduled:s.next,hhmm)+"（北京）":"", "请保持 Chrome 和 Leida 运行"].filter(Boolean).join(" · ");
    $("auto").textContent="每日 20:00（北京）"+(s.paused?"暂停":s.armed===false?"未启动":s.enabled?"已开":"已关");
    $("auto").setAttribute("aria-pressed",String(!!s.enabled));
    $("auto").disabled=false;
    $("run").disabled=!s.running && !data?.items?.length;
    $("run").textContent=s.running?"停止本轮":s.paused?"继续复查":"立即复查收藏";
  }
  window.addEventListener("leida-daily-state",e=>{
    if(root.hidden)return;
    clearTimeout(timeout);
    try{s=JSON.parse(e.detail);}catch{return disconnected();}
    if(!s?.version)return disconnected();
    status();
    const key=[s.started,s.lastAt,s.ok,s.running].join("/");
    if(data && lastUpdate && key!==lastUpdate)load(false);
    lastUpdate=key;
  });
  $("run").onclick=()=>{ $("run").disabled=true;action(s.running?"stop":"now"); };
  $("auto").onclick=()=>action(s.enabled?"off":"on");
  function details(p){
    const quotes=p.quotes.filter(v=>v.day>=data.start);
    return `<div class="wp-history">${quotes.map((q,i)=>{
      const last=p.quotes[i+1];
      return `<div><small>${q.day}</small><b>${cash(q.price)}</b><small>${last?diff(Math.round((q.price-last.price)*100)/100):"首条记录"}</small>${q.low!==q.high?`<small>${cash(q.low)} – ${cash(q.high)}</small>`:""}</div>`;
    }).join("") || "近 90 天暂无有效记录"}</div>`;
  }
  function render(){
    if(!data || root.hidden)return;
    $("total").textContent=`${data.items.length} 件 · 当前本地评论 ${data.items.reduce((n,p)=>n+(p.local_review_count||0),0)} 条`;
    const term=$("search").value.trim().toLowerCase();
    const rows=data.items.filter(p=>[p.title,p.shop_name,p.item_id].join(" ").toLowerCase().includes(term)).map(p=>compare(p,date));
    const list=rows.filter(r=>filter==="all" || r.state===filter)
      .sort((a,b)=>Math.abs(b.delta||0)-Math.abs(a.delta||0) || Number(!a.now)-Number(!b.now));
    $("types").innerHTML=Object.entries({all:"全部",down:"降价",up:"涨价",same:"持平",first:"首次",miss:"未采到"}).map(([k,v])=>
      `<button data-filter="${k}" aria-pressed="${k===filter}">${v} ${k==="all"?rows.length:rows.filter(r=>r.state===k).length}</button>`).join("");
    $("list").innerHTML=list.length?`<div class="table-scroll"><table><thead><tr><th>商品与店铺</th><th>最新月销</th><th>当前本地评论</th><th>当日售价</th><th>较上次</th><th>上次售价</th><th>最近采价 · 巴西</th><th>历史</th></tr></thead>
      <tbody>${list.slice(0,limit).map(({p,now,prior,delta,state})=>`<tr>
      <td><div class="wp-item">${productImage(p,"wp-img")}<div><button class="text-button" data-detail="${p.id}" aria-expanded="${p.id===showId}">${esc(p.title||p.item_id)}</button><small>${esc(p.shop_name||p.item_id)}</small></div></div></td>
      <td>${ui.salesMarkup(p,"monthly")}</td>
      <td><button class="btn soft small wp-review" data-comments="${p.id}" aria-haspopup="dialog" aria-label="查看评论，${p.local_review_count} 条，${esc(p.title||p.item_id)}">查看评论 <span>${p.local_review_count??0}</span></button></td>
      <td><b>${now?cash(now.price):"未采到"}</b></td>
      <td class="wp-${state}">${state==="first"?"首次":diff(delta)}</td>
      <td>${cash(prior?.price)}<small>${prior?.day||""}</small></td>
      <td>${dateText((now||prior)?.seen)}${!now&&!prior&&p.price>0?`<small>档案价 ${money(p.price)} · 未核日期</small>`:""}</td>
      <td><button class="text-button" data-detail="${p.id}">${showId===p.id?"收起":"每日"}</button>
      <button class="text-button" data-prices="${p.id}">变价记录</button> <button class="text-button" data-sales="${p.id}">销量</button></td></tr>
      ${showId===p.id?`<tr><td colspan="8">${details(p)}</td></tr>`:""}`).join("")}</tbody></table></div>
      ${list.length>limit?'<button class="btn secondary" data-more="1">显示更多</button>':""}`:
      `<p class="panel-note">${data.items.length?"没有匹配的收藏商品。":"还没有收藏。去选品雷达点星标后，这里会跟踪价格。"}</p>`;
    observeImages($("list"));meter();
  }
  root.onclick=e=>{
    const d=e.target.closest("button")?.dataset;if(!d || !data)return;
    if(d.comments)return ui.showReviews(d.comments);
    if(d.prices)return ui.showPriceHistory(data.items.find(p=>p.id===+d.prices));
    if(d.sales)return ui.showSalesHistory(data.items.find(p=>p.id===+d.sales));
    if(d.detail)showId=showId===+d.detail?0:+d.detail;
    else if(d.filter){filter=d.filter;limit=40;}
    else if(d.more)limit+=40;
    else return;
    render();
  };
  $("search").oninput=()=>{limit=40;render();};
  $("day").onchange=()=>{
    if(!data)return;
    date=$("day").value && $("day").validity.valid?$("day").value:data.today;
    $("day").value=date;render();
  };
  $("today").onclick=()=>{if(data){$("day").value=date=data.today;render();}};
  async function load(check=true){
    const cur=++seq;
    if(check)action("status");
    try{
      const result=await api("/api/favorite-prices?days=90",{cache:"no-store"});
      if(cur!==seq || root.hidden)return;
      if(!date || date===data?.today || date<result.start)date=result.today;
      data=result;
      $("day").max=data.today;$("day").min=data.start;$("day").value=date;
      render();status();
    }catch(err){if(cur===seq)$("list").textContent=err.message;}
  }
  document.addEventListener("visibilitychange",()=>{if(!document.hidden && !root.hidden)load();});
  return load;
}
