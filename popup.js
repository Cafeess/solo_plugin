(() => {
  "use strict";

  const speedRange = document.getElementById("speedRange");
  const errorCount = document.getElementById("errorCount");
  const startButton = document.getElementById("startButton");
  const stopButton = document.getElementById("stopButton");
  const statusText = document.getElementById("statusText");
  const progressBar = document.getElementById("progressBar");
  const progressText = document.getElementById("progressText");
  const speedText = document.getElementById("speedText");
  const errorsText = document.getElementById("errorsText");

  let pollTimer = null;

  function populateRanges() {
    for (let start = 40; start < 700; start += 10) {
      const option = document.createElement("option");
      option.value = String(start);
      option.textContent = `${start}–${start + 10} зн/мин`;
      speedRange.append(option);
    }
  }

  async function activeTab() {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    return tabs[0] || null;
  }

  async function send(command, config = null) {
    const tab = await activeTab();
    if (!tab || typeof tab.id !== "number") {
      throw new Error("Активная вкладка не найдена.");
    }

    if (!tab.url || !tab.url.startsWith("https://sberbank.solocorporate.com/study/rus")) {
      throw new Error("Откройте страницу русского курса.");
    }

    return chrome.tabs.sendMessage(tab.id, {
      channel: "typingbox-qa",
      command,
      config
    });
  }

  function render(status) {
    if (!status) {
      return;
    }

    const progress = Math.max(0, Math.min(100, Number(status.progress) || 0));
    statusText.textContent = status.message || "Готово";
    progressBar.style.width = `${progress}%`;
    progressText.textContent = `${progress}%`;
    speedText.textContent = `${Number(status.currentSpeed) || 0} зн/мин`;
    errorsText.textContent = `Ошибки: ${Number(status.errorsDone) || 0}/${Number(status.errorsPlanned) || 0}`;

    startButton.disabled = Boolean(status.running);
    stopButton.disabled = !status.running && status.phase !== "reloading" && status.phase !== "qa-loaded";
  }

  async function refreshStatus() {
    try {
      const status = await send("get-status");
      render(status);
    } catch (error) {
      statusText.textContent = error.message;
      startButton.disabled = false;
      stopButton.disabled = true;
    }
  }

  startButton.addEventListener("click", async () => {
    const minSpeed = Number(speedRange.value);
    const errors = Number(errorCount.value);

    if (!Number.isInteger(errors) || errors < 0 || errors > 999) {
      statusText.textContent = "Введите количество ошибок от 0 до 999.";
      return;
    }

    await chrome.storage.local.set({
      typingboxQaSettings: { minSpeed, errors }
    });

    try {
      await send("start", {
        minSpeed,
        maxSpeed: minSpeed + 10,
        errors
      });
      statusText.textContent = "Команда запуска отправлена…";
      window.setTimeout(refreshStatus, 120);
    } catch (error) {
      statusText.textContent = error.message;
    }
  });

  stopButton.addEventListener("click", async () => {
    try {
      await send("stop");
      window.setTimeout(refreshStatus, 80);
    } catch (error) {
      statusText.textContent = error.message;
    }
  });

  async function initialize() {
    populateRanges();

    const stored = await chrome.storage.local.get(["typingboxQaSettings", "typingboxQaStatus"]);
    const settings = stored.typingboxQaSettings || { minSpeed: 200, errors: 0 };

    speedRange.value = String(settings.minSpeed || 200);
    errorCount.value = String(Number.isInteger(settings.errors) ? settings.errors : 0);

    if (stored.typingboxQaStatus) {
      render(stored.typingboxQaStatus);
    }

    await refreshStatus();
    pollTimer = window.setInterval(refreshStatus, 500);
  }

  window.addEventListener("unload", () => {
    if (pollTimer) {
      window.clearInterval(pollTimer);
    }
  });

  initialize().catch((error) => {
    statusText.textContent = error.message;
  });
})();
