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
      return {ok:true,json:async()=>({products:1,new_products:1})};
    };
    """ + worker.read_text("utf8"), "utf8")
    b = p.chromium.launch_persistent_context(str(Path(tmp)/"profile"),channel="msedge",headless=True,
        args=[f"--load-extension={ext}",f"--disable-extensions-except={ext}"])
    b.set_default_timeout(9500)
    def fixture(route):
        current = "k=livros" in route.request.url
        second = ("page=4" if current else "page=2") in route.request.url
        html = f"""<html><meta charset="utf-8"><body>
          <div data-component-type="s-search-result" data-asin="B01234567{int(second)}">
          <h2>Caneta azul</h2><div class="a-price"><span class="a-offscreen">R$ 1.299,90</span></div>
          <span class="a-icon-alt">4,7 de 5 estrelas</span>
          <a href="#customerReviews"><span class="a-size-base">(1.234)</span></a>
          Mais de 1 mil compras no mês passado
          </div>"""
        if current:
            html = html.replace('href="#customerReviews"', 'aria-label="163 classificações"').replace('(1.234)','(163)')
        if current and not second:
            html += '<ul><li class="a-last"><a href="/s/ref=sr_pg_4?k=livros&page=4">Próxima</a></li></ul>'
        elif not second:
            html += '<a class="s-pagination-next" href="/s?k=caneta&page=2">Próxima</a>'
        route.fulfill(content_type="text/html",body=html+"</body></html>")
    b.route("https://www.amazon.com.br/**",fixture)
    page = b.pages[0]
    b.route("http://127.0.0.1:8765/**",lambda r:r.fulfill(content_type="text/html",
        body='<div id="batch"><div id="batch-host"></div></div>'))
    page.goto("http://127.0.0.1:8765/?page=batch")
    page.evaluate("window.dispatchEvent(new Event('leida-batch-show'))")
    page.wait_for_selector("#batch-host iframe")
    f = page.frames[-1]
    f.locator("#open-count").filter(has_text="识别到").wait_for()
    f.press("#tab-amazon","Enter")
    f.fill("#amazon-input","caneta\nhttps://www.amazon.com.br/s?k=caneta&page=2\nhttps://amazon.com/s?k=test")
    f.press("#amazon-add","Enter")
    f.wait_for_selector("[data-select-entry]:enabled")
    assert f.locator("[data-select-entry]").count()==1
    f.press("#start","Enter")
    try:
        f.wait_for_selector('#queue-status[data-status="done"]')
    finally:
        print(f.inner_text("#queue-status"), f.inner_text("#queue-stats"))
    data = f.evaluate("async()=>(await chrome.storage.local.get('fixture')).fixture")
    assert len(data)==2
    item=data[0]["payload"]["items"][0]
    print(item)
    assert (item["monthly"],item["rating"],item["reviews"],item["price"])==(1000,4.7,1234,1299.9)
    source = b.new_page()
    source.goto("https://www.amazon.com.br/s?k=livros&page=3")
    popup = b.new_page()
    source.bring_to_front()
    popup.goto(f.url.split("/queue.html")[0]+"/popup.html")
    popup.get_by_role("button", name="自动翻页采集").wait_for()
    with b.expect_page() as task:
        popup.click("#bulk-start")
    progress = task.value
    progress.wait_for_selector('#queue-status[data-status="done"]')
    assert "page=4" in source.url
    data = f.evaluate("async()=>(await chrome.storage.local.get('fixture')).fixture")
    assert len(data)==4 and [x["payload"]["items"][0]["asin"] for x in data[2:]]==["B012345670","B012345671"]
    assert data[2]["payload"]["items"][0]["reviews"]==163
    print("PASS Amazon current tab pages 3 -> 4",progress.inner_text("#queue-stats"))
    b.close()
