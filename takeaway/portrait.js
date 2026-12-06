const photoId = document.querySelector("main").dataset.photoId;
const environment = location.protocol === "https:" ? "live" : "test";
function track(name) {
  const id = crypto.randomUUID?.() || `event-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const body = JSON.stringify({events:[{id,name,photoId,environment,site:"takeaway"}]});
  if (!navigator.sendBeacon?.("/api/analytics", body)) {
    fetch("/api/analytics", {method:"POST", body, keepalive:true}).catch(() => {});
  }
}
track("takeaway_view");
const portrait = document.querySelector(".portrait");
if (portrait.complete && portrait.naturalWidth) track("portrait_loaded");
else portrait.addEventListener("load", () => track("portrait_loaded"), {once:true});

const download = document.querySelector("#download");
const share = document.querySelector("#share");
download.addEventListener("click", () => track("download_started"));
const status = document.querySelector("#status");

if (typeof navigator.share === "function") {
  let photo;
  // Prepare the file before the tap. iOS requires share() inside the gesture.
  if (navigator.canShare?.({files:[new File([], download.download, {type:"image/jpeg"})]})) {
    fetch(download.href, {cache:"force-cache"}).then(async response => {
      if (!response.ok) return;
      const file = new File([await response.blob()], download.download, {type:"image/jpeg"});
      if (navigator.canShare({files:[file]})) { photo = file; updateLabel(); }
    }).catch(() => {});
  }
  function updateLabel() { share.textContent = photo ? "Share photo" : "Share link"; }
  share.hidden = false;
  updateLabel();
  // Prefer the prepared image when available. URL sharing also works while it loads.
  share.addEventListener("click", async () => {
    if (share.disabled) return;
    share.disabled = true;
    status.textContent = "";
    track("share_start");
    try {
      const payload = photo ? {files:[photo]} : {url:location.href};
      await navigator.share({...payload, title:document.title});
      track("share_complete");
    } catch (error) {
      track(error.name === "AbortError" ? "share_cancelled" : "share_error");
      if (error.name !== "AbortError") status.textContent = "Sharing is unavailable. Use Download photo to save your portrait.";
    } finally {
      share.disabled = false;
      updateLabel();
    }
  });
}
