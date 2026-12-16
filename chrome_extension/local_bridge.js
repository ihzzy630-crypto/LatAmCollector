(() => {
  "use strict";
  const origin = "http://127.0.0.1:8765";
  if (location.origin !== origin || window.top !== window) return;

  function publish(s={}) {
    if (!chrome.runtime?.id) return;
    const {days,index,checked,note,enabled,lastAt,until} = s;
    window.dispatchEvent(new CustomEvent("leida-assistant-status", {detail:JSON.stringify({
      version:chrome.runtime.getManifest().version,days,index,checked,note,enabled,lastAt,until
    })}));
  }
  window.addEventListener("leida-assistant-check", async()=>{
    if (chrome.runtime?.id) publish((await chrome.storage.local.get("leidaRecheck")).leidaRecheck);
  });
  chrome.storage.onChanged.addListener((change,area)=>{
    if (area==="local" && change.leidaRecheck) publish(change.leidaRecheck.newValue);
  });

  let frame, ready = false;
  const extensionOrigin = "chrome-extension://" + chrome.runtime.id;
  function visible(active) {
    frame.contentWindow.postMessage({ type: "LEIDA_BATCH_VISIBLE", active }, extensionOrigin);
  }
  window.addEventListener("leida-batch-show", () => {
    const host = document.getElementById("batch-host");
    if (!host || !chrome.runtime.id) return;
    if (!frame) {
      frame = document.createElement("iframe");
      frame.title = "批量采集队列";
      frame.src = chrome.runtime.getURL("queue.html");
      host.replaceChildren(frame);
    } else if (ready) {
      visible(true);
      window.dispatchEvent(new Event("leida-batch-ready"));
    }
  });
  window.addEventListener("leida-batch-hide", () => { if (ready) visible(false); });
  window.addEventListener("message", event => {
    if (event.origin !== extensionOrigin || event.source !== frame?.contentWindow ||
        event.data !== "LEIDA_BATCH_READY") return;
    ready = true;
    visible(!document.getElementById("batch").hidden);
    window.dispatchEvent(new Event("leida-batch-ready"));
  });
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type !== "LEIDA_OPEN_BATCH" || !document.getElementById("batch-host")) return;
    window.dispatchEvent(new Event("leida-batch-open"));
    respond(true);
  });

  window.addEventListener("message", async event => {
    if (event.source !== window || event.origin !== origin) return;
    const { type, id, action, productId } = event.data || {};
    if (type !== "LATAM_LOCAL_REVIEW_COMMAND" || typeof id !== "string" ||
        !["start", "stop", "open", "status"].includes(action) || !Number.isSafeInteger(productId)) return;
    try {
      const response = await chrome.runtime.sendMessage({ type: "LATAM_REVIEW_DASHBOARD", action, productId });
      window.postMessage({ type: "LATAM_LOCAL_REVIEW_RESULT", id, ...response }, origin);
    } catch {
      window.postMessage({ type: "LATAM_LOCAL_REVIEW_RESULT", id, ok: false, error: "请重新加载 Chrome 采集助手并刷新本地平台" }, origin);
    }
  });
})();
