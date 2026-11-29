/* ============================================================
 * Blur & Censor (Universal) — popup UI
 * Читает/пишет настройки в chrome.storage.sync и управляет
 * content script активного таба через сообщения.
 * ============================================================ */

const DEFAULTS = {
  enabled: true,
  mode: "blur",
  blurRadius: 18,
  revealOnHover: true,
  autoTargets: true,
  pickWholeElement: false,
  orientationFilter: true,
  targetOrientation: "vertical",
  aspectVerticalMax: 0.95,
  aspectHorizontalMin: 1.05,
  minAutoArea: 20000,
};

const $ = (id) => document.getElementById(id);

async function load() {
  const data = await chrome.storage.sync.get({ bcSettings: DEFAULTS });
  const s = { ...DEFAULTS, ...data.bcSettings };

  $("mode").value = s.mode;
  $("blurRadius").value = s.blurRadius;
  $("blurRadiusVal").textContent = s.blurRadius + "px";
  $("revealOnHover").checked = s.revealOnHover;
  $("enabled").checked = s.enabled;
  $("autoTargets").checked = s.autoTargets;
  $("pickWholeElement").checked = s.pickWholeElement;
  $("orientationFilter").checked = s.orientationFilter;
  $("targetOrientation").value = s.targetOrientation;
  return s;
}

async function save() {
  const s = {
    enabled: $("enabled").checked,
    mode: $("mode").value,
    blurRadius: parseInt($("blurRadius").value, 10),
    revealOnHover: $("revealOnHover").checked,
    autoTargets: $("autoTargets").checked,
    pickWholeElement: $("pickWholeElement").checked,
    orientationFilter: $("orientationFilter").checked,
    targetOrientation: $("targetOrientation").value,
    aspectVerticalMax: DEFAULTS.aspectVerticalMax,
    aspectHorizontalMin: DEFAULTS.aspectHorizontalMin,
    minAutoArea: DEFAULTS.minAutoArea,
  };
  await chrome.storage.sync.set({ bcSettings: s });

  // Немедленно обновляем активный таб
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab && tab.id) {
    chrome.tabs.sendMessage(tab.id, { type: "bc:settings-updated", settings: s }, () => {
      void chrome.runtime.lastError; // игнорируем, если скрипт не внедрён
    });
  }
  return s;
}

async function activeTabId() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab && tab.id ? tab.id : null;
}

document.addEventListener("DOMContentLoaded", async () => {
  await load();

  $("blurRadius").addEventListener("input", () => {
    $("blurRadiusVal").textContent = $("blurRadius").value + "px";
  });

  [
    "mode", "blurRadius", "revealOnHover", "enabled", "autoTargets",
    "pickWholeElement", "orientationFilter", "targetOrientation",
  ].forEach((id) => $(id).addEventListener("change", save));
  $("blurRadius").addEventListener("change", save);

  $("startPick").addEventListener("click", async () => {
    const s = await save();
    const tabId = await activeTabId();
    if (tabId) {
      chrome.tabs.sendMessage(tabId, { type: "bc:start-pick", mode: s.mode }, () => {
        if (chrome.runtime.lastError) {
          // фолбэк через background (он внедрит контент-скрипт динамически)
          chrome.runtime.sendMessage({ type: "bc:open-popup" });
        }
      });
      window.close();
    }
  });

  $("clearAll").addEventListener("click", async () => {
    const tabId = await activeTabId();
    if (tabId) {
      chrome.tabs.sendMessage(tabId, { type: "bc:clear-all" }, () => {
        void chrome.runtime.lastError;
      });
    }
  });
});
