"""Exercise real extension navigation on two fixture pages, never write the live catalog."""
from pathlib import Path
import tempfile
import shutil
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]
with sync_playwright() as p, tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
    ext = Path(tmp) / "extension"
    shutil.copytree(root / "chrome_extension", ext)
    # Register the route on a blank tab before extension-initiated navigation in Edge.
    script = ext / "queue.js"
    script.write_text(script.read_text("utf8").replace(
        'const tab = await chrome.tabs.create({ url: refresh ? "about:blank" : entry.url, active });',
        'const tab = await chrome.tabs.create({url:"about:blank", active}); await sleep(300,signal); await chrome.tabs.update(tab.id,{url:entry.url});'), "utf8")
    worker = ext / "background.js"
    worker.write_text("""const fetch=async(url,opts)=>{
      const data=JSON.parse(opts.body);
      const stored=(await chrome.storage.local.get('fixture')).fixture||[];
      await chrome.storage.local.set({fixture:[...stored,data]});
      return {ok:true,json:async()=>({products:data.payload.items.length,new_products:0})};
    };
    """ + worker.read_text("utf8"), "utf8")
    b = p.chromium.launch_persistent_context(str(Path(tmp)/"profile"),channel="msedge",headless=True,
        args=[f"--load-extension={ext}",f"--disable-extensions-except={ext}"])
    b.set_default_timeout(9500)
    calls = []
    def fixture(route):
        url = route.request.url
        if route.request.resource_type != "document":
            return route.fulfill(status=204)
        print("fixture",url[:105],flush=True)
        second = "pg=2" in url
        women = "17681969011" in url
        calls.append((women,second))
        first = 51 if second else 1
        def cells(start,end):
            return "".join(f'<div id="gridItemRoot"><span class="zg-bdg-text">#{i}</span>'
                           f'<div class="p13n-sc-uncoverable-faceout" id="B{i:09}"></div>'
                           f'<img alt="Item {i}"></div>' for i in range(start,end))
        count = 30 if women and second else 50
        html = '<h1>Moda</h1><div id="list" data-client-recs-list="[' + ','.join(['0']*50) + ']">'
        html += cells(first,first+count) + '</div>'
        if not second:
            html += '<li class="a-last"><a href="?pg=2">Next</a></li>'
        elif women and calls.count((True,True)) >= 3:
            html += "<script>setTimeout(()=>document.getElementById('list').insertAdjacentHTML('beforeend','" + cells(81,101) + "'),4100)</script>"
        route.fulfill(content_type="text/html",body=html)
    b.route("https://www.amazon.com.br/**",fixture)
    page = b.pages[0]
    page.on("pageerror",lambda e:print(e,flush=True))
    b.route("http://127.0.0.1:8765/**",lambda r:r.fulfill(content_type="text/html",
        body='<div id="batch"><div id="batch-host"></div></div>'))
    page.goto("http://127.0.0.1:8765/?page=batch")
    page.evaluate("window.dispatchEvent(new Event('leida-batch-show'))")
    page.wait_for_selector("#batch-host iframe")
    f = page.frames[-1]
    page.add_style_tag(content="iframe{width:100%;height:700px}")
    f.wait_for_load_state("load")
    f.locator("#open-count").filter(has_text="识别到").wait_for()
    f.press("#tab-bsr","Enter")
    f.press("#bsr-add","Enter")
    f.wait_for_selector("[data-select-entry]:enabled")
    f.select_option("#bsr-list","fashion")
    f.press("#bsr-add","Enter")
    f.wait_for_selector("#entries tr:nth-child(2)")
    f.fill("#page-limit","9")
    f.press("#page-limit","Tab")
    f.wait_for_timeout(400)
    f.press("#start","Enter")
    f.locator("#entries").filter(has_text="30/50").wait_for(timeout=16000)
    f.press("#stop","Enter")
    f.wait_for_selector('#queue-status[data-status="stopped"]')
    f.press("#start","Enter")
    f.wait_for_selector('#queue-status[data-status="paused"]',timeout=45000)
    print(f.inner_text("#entries"))
    assert calls==[(True,False),(True,True),(True,True),(False,False),(False,True)], calls
    f.press("#start","Enter")
    f.wait_for_selector('#queue-status[data-status="done"]',timeout=15000)
    data=f.evaluate("async()=>(await chrome.storage.local.get('fixture')).fixture")
    assert len(data)==4 and all(len(d["payload"]["items"])==50 for d in data)
    assert calls[-1]==(True,True) and len(calls)==6
    print("PASS stop, resume page 2, defer incomplete, recover after slow append",calls)
    b.close()
