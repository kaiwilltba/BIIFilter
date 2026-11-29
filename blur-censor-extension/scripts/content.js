/* ============================================================
 * Blur & Censor (Universal) — content script
 *
 * Универсальное размывание / цензура картинок, обложек и видео
 * на любом сайте (видеохостинги, соцсети, новостные ленты...).
 *
 * Возможности:
 *  1. Режим «выбора» (pick mode): включается горячей клавишей,
 *     кнопкой в попапе или контекстным меню. Наводишь курсор на
 *     любой медиа-элемент (или любой элемент) и кликаешь —
 *     он блюрится или цензурируется.
 *  2. Контекстное меню прямо на элементе (через background.js).
 *  3. Автоправила по CSS-селекторам для конкретных сайтов
 *     (YouTube, Rutube, Vimeo, TikTok...) — превью/обложки
 *     размываются автоматически при загрузке.
 *  4. Настройки сохраняются в chrome.storage.sync, поэтому
 *     работают на всех устройствах и переживают перезагрузку.
 * ============================================================ */

(() => {
  "use strict";

  if (window.__bcInitialized) return;
  window.__bcInitialized = true;

  const NS = "bc";
  const CLS = {
    blur: `${NS}-blur`,
    blurParent: `${NS}-blur-parent`,
    blurTarget: `${NS}-blur-target`,
    revealHover: `${NS}-reveal-on-hover`,
    censorBlock: `${NS}-censor-block`,
    censorHidden: `${NS}-censor-hidden`,
    solid: `${NS}-solid`,
    wrap: `${NS}-effect-wrap`,
    unstyleBtn: `${NS}-unstyle-btn`,
    picking: `${NS}-picking`,
    highlight: `${NS}-pick-highlight`,
  };

  const DEFAULT_SETTINGS = {
    enabled: true,
    mode: "blur", // "blur" | "censor-block" | "censor-hide"
    blurRadius: 18, // px
    revealOnHover: true, // показывать оригинал при наведении
    autoTargets: true, // применять автоправила для известных сайтов
    pickWholeElement: false, // в режиме выбора брать любой элемент, а не только медиа

    /* --- Фильтр «только вертикальные» (Shorts/Reels/TikTok) ---
     * Проблема ранних версий: автоправила блюрили ВСЕ горизонтальные
     * видео/превью, даже без триггеров. Теперь по умолчанию автоэффект
     * применяется только к вертикальному контенту (aspect < 1), а
     * горизонтальный остаётся чистым — его можно закрыть вручную
     * (pick-mode / контекстное меню). */
    orientationFilter: true,
    targetOrientation: "vertical", // "vertical" | "horizontal" | "any"
    aspectVerticalMax: 0.95, // w/h <= значения => вертикальный
    aspectHorizontalMin: 1.05, // w/h >= значения => горизонтальный
    minAutoArea: 20000, // px^2 — мелкие иконки/аватарки автоправила не трогают
  };

  /* ----------------------------------------------------------
   * Триггер-слова (BII-фобия и смежные триггеры). Если в alt,
   * aria-label или title элемента есть такое слово — эффект
   * применяется независимо от ориентации (предосторожность).
   * Список легко отредактировать/дополнить под себя.
   * -------------------------------------------------------- */
  const TRIGGER_WORDS = [
    // ru
    "ампут", "инвалид", "калека", "кукол", "протез", "коляск",
    "уродств", "деформ", "без руки", "без ноги", "нет руки", "нет ноги",
    "изувеч", "ранен", "ожог", "мутант", "челюст",
    // en
    "amput", "disabled", "crutch", "prosthe", "wheelchair",
    "deform", "disfigure", "stump", "one-arm", "missing arm",
    "missing limb", "no limbs", "war wound", "burn surv",
  ];

  function hasTriggerWords(el) {
    if (!el || el.nodeType !== 1) return false;
    const text = [
      el.getAttribute && el.getAttribute("alt"),
      el.getAttribute && el.getAttribute("aria-label"),
      el.getAttribute && el.getAttribute("title"),
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    if (!text) return false;
    return TRIGGER_WORDS.some((w) => text.includes(w));
  }

  /* ----------------------------------------------------------
   * Ориентация элемента
   * -------------------------------------------------------- */

  /** Интринсивные размеры img (нативное разрешение, а не растянутый CSS) */
  function intrinsicSize(el) {
    const tag = el.tagName ? el.tagName.toLowerCase() : "";
    if (tag === "img") {
      if (el.naturalWidth > 0 && el.naturalHeight > 0) {
        return { w: el.naturalWidth, h: el.naturalHeight };
      }
      // srcset ещё не загружен — пробуем дождаться
      return null;
    }
    if (tag === "video") {
      if (el.videoWidth > 0 && el.videoHeight > 0) {
        return { w: el.videoWidth, h: el.videoHeight };
      }
      return null;
    }
    return null; // div/iframe — используем getBoundingClientRect
  }

  /**
   * Возвращает "vertical" | "horizontal" | "square" | "unknown".
   * unknown — размеры ещё не определены (например, картинка грузится).
   */
  function orientationOf(el) {
    let w = 0, h = 0;
    const intr = intrinsicSize(el);
    if (intr) {
      w = intr.w; h = intr.h;
    } else {
      // Для карточки-контейнера: если внутри один img/video — берём его нативные размеры
      const inner = el.querySelector && el.querySelector("img, video");
      const ii = inner ? intrinsicSize(inner) : null;
      if (ii) {
        w = ii.w; h = ii.h;
      } else {
        const r = el.getBoundingClientRect();
        w = r.width; h = r.height;
      }
    }
    if (!(w > 0) || !(h > 0)) return "unknown";
    const ar = w / h;
    if (ar <= settings.aspectVerticalMax) return "vertical";
    if (ar >= settings.aspectHorizontalMin) return "horizontal";
    return "square";
  }

  /**
   * Главный фильтр автоправил: стоит ли применять эффект к элементу
   * автоматически. Ручные действия (pick-mode, контекстное меню)
   * этот фильтр НЕ проверяют — пользователь решает сам.
   */
  function shouldAutoApply(el) {
    if (hasTriggerWords(el)) return true; // триггер в alt/title — закрываем всегда
    if (!settings.orientationFilter) return true;

    const orient = orientationOf(el);
    if (orient === "unknown") return "pending"; // подождём загрузки и решим позже

    // Мелкие элементы (иконки, аватарки) не трогаем ни при какой ориентации
    const r = el.getBoundingClientRect();
    if (r.width * r.height < settings.minAutoArea && orient !== "vertical") {
      return false;
    }

    switch (settings.targetOrientation) {
      case "vertical":
        return orient === "vertical";
      case "horizontal":
        return orient === "horizontal";
      default: // "any"
        return true;
    }
  }

  /* ----------------------------------------------------------
   * Автоправила: селекторы типичных превью/обложек для популярных
   * видеохостингов и площадок. Легко расширить под любой сайт:
   * добавьте свой домен и список CSS-селекторов.
   * -------------------------------------------------------- */
  const SITE_RULES = [
    {
      hosts: ["youtube.com", "m.youtube.com", "music.youtube.com", "youtube-nocookie.com"],
      selectors: [
        "ytd-thumbnail img",            // превью в списках/сетках
        "ytd-rich-item-renderer #thumbnail",
        "yt-image img",
        "#player .ytp-large-play-button-bg", // обложка до нажатия «Играть»
        "ytd-video-preview video",      // предпросмотр при наведении
        "img.ytThumbnail-deprecated",
      ],
    },
    {
      hosts: ["rutube.ru"],
      selectors: [
        ".video-preview img",
        ".overlay-card img",
        "figure img",
        "[class*='thumbnail'] img",
        "[class*='preview'] img",
      ],
    },
    {
      hosts: ["vimeo.com"],
      selectors: [
        ".video_list_item img",
        "[class*='thumbnail'] img",
        ".page_header + div img",
      ],
    },
    {
      hosts: ["dailymotion.com", "www.dailymotion.com"],
      selectors: [
        "[data-testid='DmVideoItem'] img",
        ".dmpv_thumbnail img",
        "a[data-testid='Video_preview_image'] img",
      ],
    },
    {
      hosts: ["tiktok.com"],
      selectors: [
        "[data-e2e='feed-video']",
        "[class*='ImageContainer'] img",
        "div[data-test-id='video-container'] img",
      ],
    },
    {
      hosts: ["twitch.tv"],
      selectors: [
        "div[class*='video-preview-card'] img",
        "article div[class*='thumbnail'] img",
      ],
    },
    {
      // Универсальный «эвристический» набор для неизвестных сайтов:
      // типовые имена классов превью/обложек
      hosts: ["*"],
      generic: true,
      selectors: [
        "[class*='thumbnail'] img",
        "[class*='thumb'] > img",
        "[class*='preview'] img",
        "[class*='cover'] img",
        "[data-thumbnail]",
        "a[href*='/watch'] img",
        "a[href*='/video'] img",
      ],
    },
  ];

  /* ----------------------------------------------------------
   * Утилиты
   * -------------------------------------------------------- */
  let settings = { ...DEFAULT_SETTINGS };

  function loadSettings() {
    return new Promise((resolve) => {
      try {
        chrome.storage.sync.get({ bcSettings: DEFAULT_SETTINGS }, (data) => {
          settings = { ...DEFAULT_SETTINGS, ...(data.bcSettings || {}) };
          resolve(settings);
        });
      } catch (e) {
        resolve(settings);
      }
    });
  }

  function isMediaElement(el) {
    if (!el || el.nodeType !== 1) return false;
    const tag = el.tagName ? el.tagName.toLowerCase() : "";
    if (["img", "video", "picture", "canvas", "svg"].includes(tag)) return true;
    // Блок с фоновым изображением (частый случай обложек)
    const bg = window.getComputedStyle(el).backgroundImage;
    if (bg && bg !== "none") return true;
    // Внутри элемента есть img/video (карточка превью)
    if (el.querySelector && el.querySelector("img, video")) return true;
    return false;
  }

  /** Поднимаемся от элемента вверх, пока не найдём «разумный» блок-цель */
  function resolveTarget(el) {
    if (settings.pickWholeElement) return el;
    let node = el;
    let best = null;
    for (let i = 0; i < 6 && node && node !== document.documentElement; i++) {
      if (isMediaElement(node)) best = node;
      else break;
      node = node.parentElement;
    }
    return best || el;
  }

  function uniqueIdFor(el) {
    if (!el.dataset.bcId) {
      el.dataset.bcId =
        "bc-" + Math.random().toString(36).slice(2, 9) + Date.now().toString(36);
    }
    return el.dataset.bcId;
  }

  function persistRule(el, effect) {
    // Сохраняем правило по URL страницы + стабильному селектору,
    // чтобы эффект применялся после перезагрузки страницы.
    const selector = buildSelector(el);
    if (!selector) return;
    const key = "bcRules:" + location.hostname;
    chrome.storage.sync.get({ [key]: [] }, (data) => {
      const rules = data[key] || [];
      if (!rules.some((r) => r.selector === selector)) {
        rules.push({ selector, effect });
        chrome.storage.sync.set({ [key]: rules });
      }
    });
  }

  /** Пытаемся собрать достаточно стабильный CSS-селектор для элемента */
  function buildSelector(el) {
    if (!(el instanceof Element)) return null;
    if (el.id) return `#${CSS.escape(el.id)}`;
    const parts = [];
    let node = el;
    for (let depth = 0; node && depth < 5; depth++) {
      let part = node.tagName.toLowerCase();
      if (node.classList.length) {
        const cls = Array.from(node.classList)
          .filter((c) => !c.startsWith("bc-") && /^[a-zA-Z_-][\w-]*$/.test(c))
          .slice(0, 2);
        if (cls.length) part += "." + cls.map((c) => CSS.escape(c)).join(".");
      }
      const parent = node.parentElement;
      if (parent) {
        const siblings = Array.from(parent.children).filter(
          (c) => c.tagName === node.tagName
        );
        if (siblings.length > 1) {
          part += `:nth-of-type(${siblings.indexOf(node) + 1})`;
        }
      }
      parts.unshift(part);
      if (parent && parent.id) {
        parts.unshift(`#${CSS.escape(parent.id)}`);
        break;
      }
      node = parent;
    }
    return parts.join(" > ");
  }

  /* ----------------------------------------------------------
   * Применение эффектов
   * -------------------------------------------------------- */
  function applyEffect(el, mode) {
    if (!el) return;
    clearEffect(el);
    el.classList.add(CLS.wrap);

    switch (mode) {
      case "blur":
        el.style.setProperty("--bc-blur-radius", settings.blurRadius + "px");
        el.classList.add(CLS.blurParent);
        addBlurToMediaInside(el);
        if (settings.revealOnHover) el.classList.add(CLS.revealHover);
        break;

      case "censor-block":
        el.classList.add(CLS.censorBlock);
        break;

      case "censor-hide":
        el.classList.add(CLS.censorHidden);
        break;
    }

    ensureUnstyleButton(el);
    persistRule(el, mode);
  }

  function addBlurToMediaInside(el) {
    const media = collectMedia(el);
    if (media.length === 0) {
      // Сам элемент — цель (например, <img>)
      el.classList.add(CLS.blur);
    } else {
      media.forEach((m) => m.classList.add(CLS.blurTarget));
      // Если у цели фон-картинка — блюрим её саму тоже
      const bg = window.getComputedStyle(el).backgroundImage;
      if (bg && bg !== "none") el.classList.add(CLS.blur);
    }
  }

  function collectMedia(el) {
    const list = [];
    if (el instanceof Element) {
      el.querySelectorAll("img, video, canvas, [style*='background-image']").forEach((n) =>
        list.push(n)
      );
    }
    return list;
  }

  function clearEffect(el) {
    if (!el) return;
    el.classList.remove(
      CLS.blur,
      CLS.blurParent,
      CLS.revealHover,
      CLS.censorBlock,
      CLS.censorHidden,
      CLS.solid
    );
    el.style.removeProperty("--bc-blur-radius");
    collectMedia(el).forEach((m) => m.classList.remove(CLS.blurTarget));
    const btn = el.querySelector(`:scope > .${CLS.unstyleBtn}`);
    if (btn) btn.remove();
  }

  function clearAllOnPage() {
    document
      .querySelectorAll(
        `.${CLS.wrap}, .${CLS.blur}, .${CLS.blurParent}, .${CLS.censorBlock}, .${CLS.censorHidden}`
      )
      .forEach((el) => clearEffect(el));
  }

  /**
   * Снимает только эффекты, наложенные автоправилами (не сохранённые
   * пользователем вручную). Используется при смене фильтра ориентации,
   * чтобы случайно не удалить ручные «закрытия».
   */
  async function clearAutoEffectsOnly() {
    const key = "bcRules:" + location.hostname;
    const data = await new Promise((resolve) =>
      chrome.storage.sync.get({ [key]: [] }, resolve)
    );
    const manualSelectors = new Set((data[key] || []).map((r) => r.selector));
    document
      .querySelectorAll(
        `.${CLS.wrap}, .${CLS.blur}, .${CLS.blurParent}, .${CLS.censorBlock}, .${CLS.censorHidden}`
      )
      .forEach((el) => {
        const sel = buildSelector(el);
        if (sel && manualSelectors.has(sel)) return; // ручное правило — не трогаем
        clearEffect(el);
      });
  }

  function ensureUnstyleButton(el) {
    if (el.querySelector(`:scope > .${CLS.unstyleBtn}`)) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = CLS.unstyleBtn;
    btn.textContent = "×";
    btn.title = "Снять эффект Blur & Censor";
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      ev.preventDefault();
      clearEffect(el);
      removePersistedRule(el);
    });
    el.appendChild(btn);
  }

  function removePersistedRule(el) {
    const selector = buildSelector(el);
    if (!selector) return;
    const key = "bcRules:" + location.hostname;
    chrome.storage.sync.get({ [key]: [] }, (data) => {
      const rules = (data[key] || []).filter((r) => r.selector !== selector);
      chrome.storage.sync.set({ [key]: rules });
    });
  }

  /* ----------------------------------------------------------
   * Автоправила (по сайтам + сохранённые пользователем)
   * -------------------------------------------------------- */
  function matchSiteRules(hosts) {
    const h = location.hostname;
    return hosts.some((rule) => {
      if (rule === "*") return true;
      return h === rule || h.endsWith("." + rule);
    });
  }

  /** Элементы, чья ориентация ещё неизвестна (картинка грузится) */
  const pendingEls = new Set();

  function autoApplyOne(el, mode) {
    if (el.classList.contains(CLS.wrap)) return;
    const decision = shouldAutoApply(el);
    if (decision === true) {
      applyEffectSilently(el, mode);
      pendingEls.delete(el);
    } else if (decision === "pending") {
      pendingEls.add(el);
      // Когда картинка досрочно загрузится — перепроверим
      if (el.tagName === "IMG") {
        el.addEventListener(
          "load",
          () => {
            if (pendingEls.has(el)) autoApplyOne(el, mode);
          },
          { once: true }
        );
      }
    }
  }

  function applyAutoRules() {
    if (!settings.enabled || !settings.autoTargets) return;

    // Правила для текущего сайта из встроенного списка.
    // ВАЖНО: эффект применяется только если элемент проходит фильтр
    // shouldAutoApply() — по умолчанию это вертикальные видео/Shorts
    // либо элементы с триггер-словами. Горизонтальные превью без
    // триггеров НЕ блюрятся автоматически.
    for (const site of SITE_RULES) {
      if (!matchSiteRules(site.hosts)) continue;
      if (site.generic && !hasSpecificRules()) continue;
      site.selectors.forEach((sel) => {
        safeQueryAll(sel).forEach((el) => autoApplyOne(el, "blur"));
      });
    }

    // Пользовательские сохранённые правила применяются всегда —
    // пользователь сам решил закрыть этот элемент вручную ранее.
    const key = "bcRules:" + location.hostname;
    chrome.storage.sync.get({ [key]: [] }, (data) => {
      (data[key] || []).forEach((r) => {
        safeQueryAll(r.selector).forEach((el) => {
          if (!el.classList.contains(CLS.wrap)) applyEffectSilently(el, r.effect);
        });
      });
    });
  }

  /** Повторная проверка элементов, дожидавшихся загрузки изображений */
  function recheckPending() {
    for (const el of Array.from(pendingEls)) {
      if (!el.isConnected) {
        pendingEls.delete(el);
        continue;
      }
      autoApplyOne(el, "blur");
    }
  }

  function hasSpecificRules() {
    return SITE_RULES.some(
      (s) => !s.generic && matchSiteRules(s.hosts)
    );
  }

  function safeQueryAll(sel) {
    try {
      return Array.from(document.querySelectorAll(sel));
    } catch (e) {
      return [];
    }
  }

  /** Как applyEffect, но без персиста правила (для автоправил) */
  function applyEffectSilently(el, mode) {
    const prevPersist = persistRule;
    persistRule = () => {};
    applyEffect(el, mode);
    persistRule = prevPersist;
  }

  /* ----------------------------------------------------------
   * MutationObserver: новые элементы (подгрузка ленты) тоже
   * получают эффекты
   * -------------------------------------------------------- */
  const observer = new MutationObserver((mutations) => {
    if (!settings.enabled) return;
    let needApply = false;
    for (const m of mutations) {
      for (const n of m.addedNodes) {
        if (n.nodeType === 1) {
          needApply = true;
          break;
        }
      }
      if (needApply) break;
    }
    if (needApply) {
      applyAutoRules();
      // возможно, у каких-то «ожидающих» картинок появились размеры
      recheckPending();
    }
  });

  /* ----------------------------------------------------------
   * Режим выбора (pick mode)
   * -------------------------------------------------------- */
  let picking = false;
  let hovered = null;
  let banner = null;

  function startPickMode(mode) {
    if (picking) stopPickMode();
    picking = true;
    document.documentElement.classList.add(CLS.picking);

    banner = document.createElement("div");
    banner.id = "bc-pick-banner";
    banner.innerHTML =
      `<span>Blur&nbsp;&amp;&nbsp;Censor: кликните по элементу (${labelForMode(
        mode
      )}). Esc — отмена.</span>`;
    const cancel = document.createElement("button");
    cancel.textContent = "Отмена";
    cancel.addEventListener("click", () => stopPickMode());
    banner.appendChild(cancel);
    document.documentElement.appendChild(banner);

    document.addEventListener("mouseover", onPickOver, true);
    document.addEventListener("click", onPickClick, true);
    document.addEventListener("keydown", onPickKey, true);
  }

  function labelForMode(mode) {
    if (mode === "blur") return "блюр";
    if (mode === "censor-block") return "цензура-плашка";
    return "полное скрытие";
  }

  function stopPickMode() {
    picking = false;
    document.documentElement.classList.remove(CLS.picking);
    if (hovered) hovered.classList.remove(CLS.highlight);
    hovered = null;
    if (banner) banner.remove();
    banner = null;
    document.removeEventListener("mouseover", onPickOver, true);
    document.removeEventListener("click", onPickClick, true);
    document.removeEventListener("keydown", onPickKey, true);
  }

  function onPickOver(ev) {
    if (!picking) return;
    const el = resolveTarget(ev.target);
    if (hovered && hovered !== el) hovered.classList.remove(CLS.highlight);
    if (el && el !== document.documentElement && el !== document.body) {
      hovered = el;
      el.classList.add(CLS.highlight);
    }
  }

  function onPickClick(ev) {
    if (!picking) return;
    ev.preventDefault();
    ev.stopPropagation();
    const el = resolveTarget(ev.target);
    const mode = banner && banner.dataset.mode ? banner.dataset.mode : settings.mode;
    if (el && el !== document.documentElement && el !== document.body) {
      applyEffect(el, mode);
    }
    stopPickMode();
  }

  function onPickKey(ev) {
    if (ev.key === "Escape") stopPickMode();
  }

  /* ----------------------------------------------------------
   * Сообщения от popup / background
   * -------------------------------------------------------- */
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    switch (msg && msg.type) {
      case "bc:start-pick":
        settings.mode = msg.mode || settings.mode;
        if (banner) banner.dataset.mode = settings.mode;
        document.documentElement.setAttribute("data-bc-mode", settings.mode);
        startPickMode(settings.mode);
        sendResponse({ ok: true });
        break;

      case "bc:stop-pick":
        stopPickMode();
        sendResponse({ ok: true });
        break;

      case "bc:apply-to-src": {
        // Пункт контекстного меню для <img>/<video>: ищем элемент по srcUrl
        let el = null;
        if (msg.srcUrl) {
          const esc = (s) => s.replace(/"/g, '\\"');
          el =
            document.querySelector(`img[src="${esc(msg.srcUrl)}"]`) ||
            document.querySelector(`video[src="${esc(msg.srcUrl)}"]`) ||
            document.querySelector(`video source[src="${esc(msg.srcUrl)}"]`)?.closest("video") ||
            null;
        }
        if (!el) {
          // Фолбэк: первый медиа-элемент под курсором неизвестен — берём самый крупный video/img
          el =
            document.querySelector("video") ||
            document.querySelector("img");
        }
        if (el) applyEffect(resolveTarget(el), msg.mode || settings.mode);
        sendResponse({ ok: !!el });
        break;
      }

      case "bc:clear-all":
        clearAllOnPage();
        sendResponse({ ok: true });
        break;

      case "bc:settings-updated": {
        const prev = { ...settings };
        settings = { ...DEFAULT_SETTINGS, ...(msg.settings || {}) };
        const filterChanged =
          prev.orientationFilter !== settings.orientationFilter ||
          prev.targetOrientation !== settings.targetOrientation ||
          prev.aspectVerticalMax !== settings.aspectVerticalMax ||
          prev.aspectHorizontalMin !== settings.aspectHorizontalMin;
        if (filterChanged) {
          // При смене фильтра ориентации снимаем только АВТОМАТИЧЕСКИ
          // наложенные эффекты (ручные, сохранённые пользователем, остаются).
          clearAutoEffectsOnly();
        } else {
          clearAllOnPage();
        }
        applyAutoRules();
        sendResponse({ ok: true });
        break;
      }

      case "bc:ping":
        sendResponse({ ok: true, url: location.href });
        break;
    }
    return true; // async
  });

  /* ----------------------------------------------------------
   * Инициализация
   * -------------------------------------------------------- */
  async function init() {
    await loadSettings();
    applyAutoRules();
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });

    // Картинки догружаются после document_idle — периодически
    // перепроверяем элементы, чья ориентация была неизвестна.
    let checks = 0;
    const pendingTimer = setInterval(() => {
      if (pendingEls.size === 0 && ++checks > 12) {
        clearInterval(pendingTimer);
        return;
      }
      recheckPending();
    }, 1000);

    window.addEventListener("load", () => setTimeout(applyAutoRules, 500));
  }

  init();
})();
