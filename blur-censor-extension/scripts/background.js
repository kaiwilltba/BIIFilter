/* ============================================================
 * Blur & Censor (Universal) — background service worker (MV3)
 *
 * Отвечает за:
 *  - контекстное меню («Размыть», «Цензурировать», «Снять эффект»)
 *  - горячие клавиши (commands)
 *  - маршрутизацию сообщений popup -> content script
 * ============================================================ */

const MODES = {
  blur: "Размыть (blur)",
  "censor-block": "Цензурировать (плашка)",
  "censor-hide": "Скрыть полностью",
};

/* ---------- Контекстное меню ---------- */
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    for (const [id, title] of Object.entries(MODES)) {
      chrome.contextMenus.create({
        id: "bc:" + id,
        title: "Blur&Censor: " + title,
        contexts: ["image", "video", "audio"],
      });
    }
    // Пункт для произвольных элементов (обложки-дивы, карточки)
    chrome.contextMenus.create({
      id: "bc:pick-blur",
      title: "Blur&Censor: выбрать элемент и размыть…",
      contexts: ["page", "selection", "link"],
    });
    chrome.contextMenus.create({
      id: "bc:pick-censor",
      title: "Blur&Censor: выбрать элемент и цензурировать…",
      contexts: ["page", "selection", "link"],
    });
    chrome.contextMenus.create({
      id: "bc:clear-all",
      title: "Blur&Censor: снять все эффекты на странице",
      contexts: ["page", "image", "video"],
    });
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!tab || !tab.id) return;
  const action = info.menuItemId;

  if (action === "bc:clear-all") {
    sendToTab(tab.id, { type: "bc:clear-all" });
    return;
  }

  if (action === "bc:pick-blur") {
    sendToTab(tab.id, { type: "bc:start-pick", mode: "blur" });
    return;
  }
  if (action === "bc:pick-censor") {
    sendToTab(tab.id, { type: "bc:start-pick", mode: "censor-block" });
    return;
  }

  if (MODES[action]) {
    const mode = action.replace("bc:", "");
    // Для пунктов "image"/"video" у нас есть srcElementId —
    // просим контент-скрипт найти элемент по URL src и применить эффект.
    sendToTab(tab.id, {
      type: "bc:apply-to-src",
      mode,
      srcUrl: info.srcUrl || null,
    });
  }
});

/* ---------- Сообщения от content script (применить по src) ---------- */
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === "bc:open-popup") {
    // reserved
    sendResponse({ ok: true });
  }
  return false;
});

/* ---------- Горячие клавиши ---------- */
chrome.commands.onCommand.addListener(async (command) => {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs[0];
  if (!tab || !tab.id) return;

  if (command === "toggle-pick-mode") {
    // Узнаем текущий режим из настроек и включаем pick-mode
    const data = await chrome.storage.sync.get({ bcSettings: {} });
    const mode = (data.bcSettings && data.bcSettings.mode) || "blur";
    sendToTab(tab.id, { type: "bc:start-pick", mode });
  } else if (command === "clear-all") {
    sendToTab(tab.id, { type: "bc:clear-all" });
  }
});

/* ---------- Хелпер ---------- */
function sendToTab(tabId, payload) {
  chrome.tabs.sendMessage(tabId, payload, (resp) => {
    if (chrome.runtime.lastError) {
      // Контент-скрипт ещё не внедрён (например, страница открыта до установки).
      // Внедряем его динамически и повторяем попытку.
      chrome.scripting
        .executeScript({
          target: { tabId },
          files: ["scripts/content.js"],
        })
        .then(() => chrome.scripting.insertCSS({ target: { tabId }, files: ["styles/content.css"] }))
        .then(() => chrome.tabs.sendMessage(tabId, payload))
        .catch(() => {
          /* недоступная страница (chrome://, web store и т.п.) */
        });
    }
  });
}
