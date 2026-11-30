const download = document.querySelector("#download");
const share = document.querySelector("#share");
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
    try {
      const payload = photo ? {files:[photo]} : {url:location.href};
      await navigator.share({...payload, title:document.title});
    } catch (error) {
      if (error.name !== "AbortError") status.textContent = "Sharing is unavailable. Use Download photo to save your portrait.";
    } finally {
      share.disabled = false;
      updateLabel();
    }
  });
}
