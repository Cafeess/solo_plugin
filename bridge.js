(() => {
  "use strict";

  const COMMAND_EVENT = "typingbox-qa:command";
  const STATUS_EVENT = "typingbox-qa:status";

  let lastStatus = {
    ok: true,
    phase: "initializing",
    message: "Инициализация расширения…",
    running: false,
    progress: 0,
    errorsDone: 0,
    errorsPlanned: 0,
    currentSpeed: 0
  };

  document.addEventListener(STATUS_EVENT, (event) => {
    if (!event.detail || typeof event.detail !== "object") {
      return;
    }

    lastStatus = event.detail;
    chrome.storage.local.set({ typingboxQaStatus: lastStatus }).catch(() => {});
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || message.channel !== "typingbox-qa") {
      return false;
    }

    if (message.command === "get-status") {
      sendResponse(lastStatus);
      return false;
    }

    document.dispatchEvent(
      new CustomEvent(COMMAND_EVENT, {
        detail: {
          command: message.command,
          config: message.config || null
        }
      })
    );

    sendResponse({ ok: true, accepted: true });
    return false;
  });
})();
