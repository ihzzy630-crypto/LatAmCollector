"""Optional browser regression test. Requires Playwright and Edge, uses isolated storage and mock responses."""
import tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright
root=Path(__file__).resolve().parents[1]
ext=root/'chrome_extension'
with sync_playwright() as p, tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
 b=p.chromium.launch_persistent_context(tmp,channel="msedge",headless=True,device_scale_factor=1.5,args=[f'--load-extension={ext}',f'--disable-extensions-except={ext}'],viewport={'width':1440,'height':810})
 page=b.pages[0]
 page.set_default_timeout(6000)
 page.on("pageerror",lambda e:print('ERROR',e))
 page.on("console",lambda e:print(e.text[:180]) if e.type=='error' else None)
 req=[]
 def handle(r):
  from urllib.parse import urlsplit
  path=urlsplit(r.request.url).path
  if path=='/':return r.fulfill(path=root/'static/index.html',content_type="text/html")
  if path.startswith('/static/'):return r.fulfill(path=root/path[1:],content_type='text/css' if path.endswith('css') else 'application/javascript')
  if path.endswith('/image'):return r.fulfill(content_type='image/svg+xml',body='<svg xmlns="http://www.w3.org/2000/svg"/>')
  if path=='/api/products':
   req.append(path)
   if 'facets_only' in r.request.url:return r.fulfill(json={'category_groups':[],'category_counts':{}})
   return r.fulfill(json={'total':100,'page':1,'pages':1,'items':[dict(id=i+1,title='Leida item '+str(i),platform='shopee',price=38,image_url=f'https://down-br.img.susercontent.com/file/mock{i}') for i in range(100)]})
  return r.fulfill(json={'version':'0.10.37'})
 b.route('http://127.0.0.1:8765/**',handle)
 page.goto('http://127.0.0.1:8765/?page=products')
 print('workers',len(b.service_workers),'frames',len(page.frames))
 page.wait_for_selector('#product-cards > *')
 assert len(page.frames)==1
 urls=page.locator("#product-cards img").evaluate_all("imgs => imgs.map(i => i.getAttribute('src') || i.dataset.src)")
 assert len(urls)==100 and all("size=160&" in url for url in urls)
 assert page.locator('#product-cards img[fetchpriority=high]').count()==10
 assert page.locator('#product-cards img[data-src]').count()>0
 print('PASS high DPI small images, first row priority, lazy loading')
 page.fill('#q','Colchao')
 page.evaluate('scrollTo(0,400)')
 page.click('[data-page=batch]')
 page.wait_for_selector("#batch-help",state="hidden")
 print('frames',[x.url for x in page.frames],page.locator('#batch-help').is_visible())
 assert not page.locator('#batch-help').is_visible()
 f=page.frames[-1]
 f.wait_for_selector('#queue-status')
 print(f.evaluate("async()=>[await chrome.runtime.sendMessage({type:'LEIDA_BATCH_OWNER'}),!!chrome.storage.session,await navigator.locks.request('test',()=>true)]"))
 assert f.locator('#opened').is_visible() and not f.locator('[role=tab]').count()
 assert f.evaluate("""async()=>{
   const saved = core.queuedEntry(core.keywordEntry("Vassouras"));
   saved.pages = ["first"]; saved.status = "paused";
   const mixed = {...state,status:"paused",currentKey:saved.key,entries:[{...saved,key:"legacy1",site:"shein",url:"https://br.shein.com/list"}, saved, {...saved,key:"legacy2",site:"amazon_br",url:"https://www.amazon.com.br/s?k=test"}]};
   await stateStore.set({[STATE_KEY]:mixed});
   await load();
   const cleaned=(await stateStore.get(STATE_KEY))[STATE_KEY];
   return cleaned.entries.length===1 && cleaned.currentKey===saved.key &&
          cleaned.status==="paused" && cleaned.entries[0].pages[0]==="first";
 }""")
 for i in range(3):
  page.click('#batch-back')
  page.wait_for_selector('#products')
  print('return',page.input_value('#q'),page.evaluate("scrollY"),len(req))
  assert page.input_value('#q')=='Colchao' and len(req)==2 and page.evaluate('scrollY')==400
  page.click('[data-page=batch]')
  assert f.locator('#opened').is_visible()
 print('render ms',f.evaluate("""()=>{
 state.status='running';state.entries=Array.from({length:349},(_,i)=>core.queuedEntry(core.keywordEntry('item'+i)));
 render();let times=[];
 for(let n=0;n<16;n++){if(n<8)rowCache.clear();state.entries[0].saved=n;let t=performance.now();render();times.push(performance.now()-t)}
 return times;
 }"""))
 b.route("https://shopee.com.br/**",lambda r:r.fulfill(content_type="text/html",body="<html>local test</html>"))
 f.evaluate("""async()=>{
 let entry=core.queuedEntry(core.keywordEntry('Colchao'));
 entry.status='paused';entry.pages=['one'];
 Object.assign(state,{entries:[entry],status:'paused',currentKey:entry.key,needsReview:true});
 await save()
 }""")
 with b.expect_page(timeout=5000) as worker:
  f.click('#return-worker')
 w=worker.value
 w.wait_for_url('**/search?keyword=Colchao')
 assert f.evaluate('state.entries[0].pages.length')==1
 w.goto('https://shopee.com.br/verify/traffic')
 page.bring_to_front()
 f.click('#return-worker')
 f.locator("#edit-feedback").filter(has_text="验证").wait_for()
 assert '/verify/' in w.url and len(b.pages)==2
 print('return worker and verification pause OK')
 assert f.is_enabled('[data-remove]') and f.is_enabled('[data-select-entry]')
 f.click('#stop')
 f.wait_for_selector('#queue-status[data-status="stopped"]')
 f.wait_for_selector('[data-remove]:enabled')
 assert f.evaluate("!state.needsReview && !state.currentKey && state.entries[0].pages.length===1")
 assert f.evaluate("async()=>!(await chrome.storage.session.get(WORKER_KEY))[WORKER_KEY]")
 assert '/verify/' in w.url
 page.reload()
 page.wait_for_selector('#batch-help',state='hidden')
 f=page.frames[-1]
 f.wait_for_selector('#stop')
 assert f.evaluate("state.status==='stopped'")
 f.evaluate("""()=>{runIO=()=>({save,arrive:async()=>{},read:()=>new Promise(()=>{})})}""")
 f.click('#start')
 f.wait_for_selector('#queue-status[data-status="running"]')
 other=b.new_page()
 other.goto('http://127.0.0.1:8765/?page=batch')
 other.wait_for_selector('#batch-help',state='hidden')
 g=other.frames[-1]
 g.click('#stop',timeout=3000)
 g.wait_for_selector('#queue-status[data-status="stopped"]',timeout=3000)
 assert f.evaluate("state.status==='stopped' && !controller")
 g.click('[data-remove]')
 g.wait_for_selector('#entries .empty')
 print('PASS stop on hold, persistence, cross-tab cancel during hung request, remove')
 g.evaluate("""async()=>{
 const entries=Array.from({length:5},(_,i)=>core.queuedEntry(core.keywordEntry('item'+i)));
 entries[1].status='paused';
 Object.assign(state,{entries,status:'paused',currentKey:entries[1].key,needsReview:true});
 await save()
 }""")
 boxes=g.locator('[data-select-entry]')
 boxes.first.click()
 boxes.nth(3).click(modifiers=['Shift'])
 assert g.locator('[data-select-entry]:checked').count()==4
 other.once('dialog', lambda dialog: dialog.accept())
 g.click('#remove-selected')
 g.wait_for_selector('#remove-selected:disabled')
 assert g.evaluate("!state.needsReview && !state.currentKey && state.entries.length===1")
 print("PASS Shift removal including verification hold")
 b.close()
