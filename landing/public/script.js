const video = document.querySelector("#demo-video");
const status = document.querySelector("#playback-status");

for (const button of document.querySelectorAll("[data-time]")) {
  button.addEventListener("click", async () => {
    try {
      video.currentTime = Number(button.dataset.time);
      await video.play();
      status.textContent =
        "正在播放" + button.textContent.trim().replace(/\s+/g, " ");
    } catch {
      status.textContent = "请点击视频中的播放按钮继续观看。";
      video.focus();
    }
  });
}
