(() => {
  const WINDOW_5H_MS = 5 * 60 * 60 * 1000;
  const WINDOW_7D_MS = 7 * 24 * 60 * 60 * 1000;
  const SYNC_INTERVAL_MS = 24 * 60 * 60 * 1000;
  const PRICING_URL = "https://cdn.jsdelivr.net/gh/fq-labs/token-receipt@main/pricing.json";
  const ISSUE_URL = "https://github.com/fq-labs/token-receipt/issues/new?title=Pricing%20Update%20Request";

  const EXT_VERSION = chrome.runtime?.getManifest?.()?.version || "0.2.1";

  function detectPlatform() {
    const host = location.hostname;
    if (host.includes("gemini.google.com")) return "gemini";
    if (host.includes("chatgpt.com")) return "chatgpt";
    if (host.includes("claude.ai")) return "claude";
    return "gemini";
  }

  const PLATFORM = detectPlatform();
  // 保持与 v0.2.0 相同的 storage key，升级后无损保留已有记录，仅将保留期延长至 7 天
  const EVENTS_KEY = `tr_5h_events_${PLATFORM}`;
  const TIER_KEY = `tr_tier_${PLATFORM}`;
  const POS_KEY = "tr_pos_v1";
  const PRICING_CACHE_KEY = "tr_remote_pricing_v1";

  const hasChromeStorage = typeof chrome !== "undefined" && !!chrome.storage?.local;

  // 统一本地存储封装：优先使用 chrome.storage.local（不受网站清缓存或 localStorage 配额影响，支持多标签页实时同步）
  function storageGet(keys) {
    return new Promise((resolve) => {
      if (hasChromeStorage) {
        try {
          chrome.storage.local.get(keys, (res) => resolve(res || {}));
          return;
        } catch {}
      }
      const out = {};
      keys.forEach((k) => {
        try {
          const raw = localStorage.getItem(k);
          if (raw !== null) out[k] = JSON.parse(raw);
        } catch {}
      });
      resolve(out);
    });
  }

  function storageSet(obj) {
    return new Promise((resolve) => {
      if (hasChromeStorage) {
        try {
          chrome.storage.local.set(obj, () => resolve());
          return;
        } catch {}
      }
      Object.entries(obj).forEach(([k, v]) => {
        try {
          localStorage.setItem(k, JSON.stringify(v));
        } catch {}
      });
      resolve();
    });
  }

  function isNewChatUrl(url) {
    try {
      const path = new URL(url).pathname.replace(/\/+$/, "");
      return /^(\/u\/\d+)?(\/(app|new|chat))?$/.test(path);
    } catch {
      return false;
    }
  }

  function isPageDark() {
    const html = document.documentElement;
    const body = document.body;
    if (
      html.classList.contains("dark") ||
      html.getAttribute("data-theme") === "dark" ||
      body?.getAttribute("data-theme") === "dark"
    ) {
      return true;
    }
    if (
      html.classList.contains("light") ||
      html.getAttribute("data-theme") === "light" ||
      body?.getAttribute("data-theme") === "light"
    ) {
      return false;
    }
    const bg = (body && getComputedStyle(body).backgroundColor) || getComputedStyle(html).backgroundColor;
    const match = bg && bg.match(/\d+/g);
    if (match && match.length >= 3) {
      const [r, g, b, a] = match.map(Number);
      if (a !== 0) {
        return 0.299 * r + 0.587 * g + 0.114 * b < 128;
      }
    }
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  }

  const DEFAULT_CONFIG = {
    pricing_version: "2026.12.07",
    latest_ext_version: EXT_VERSION,
    release_url: "https://github.com/fq-labs/token-receipt/releases",
    platforms: {
      gemini: {
        pro: { label: "Pro API ($2/$10)", input: 2.0, output: 10.0 },
        flash: { label: "Flash API ($0.3/$2.5)", input: 0.3, output: 2.5 }
      },
      chatgpt: {
        flagship: { label: "Flagship ($2.5/$10)", input: 2.5, output: 10.0 },
        mini: { label: "Mini ($0.15/$0.6)", input: 0.15, output: 0.6 }
      },
      claude: {
        sonnet: { label: "Sonnet ($3/$15)", input: 3.0, output: 15.0 },
        opus: { label: "Opus ($15/$75)", input: 15.0, output: 75.0 },
        haiku: { label: "Haiku ($0.8/$4)", input: 0.8, output: 4.0 }
      }
    }
  };

  const PLATFORM_NAMES = { gemini: "Gemini", chatgpt: "ChatGPT", claude: "Claude" };

  let activeConfig = DEFAULT_CONFIG;
  let currentTier = Object.keys(DEFAULT_CONFIG.platforms[PLATFORM])[0];
  let cachedEvents = [];
  let savedPos = null;
  let lastUrl = location.href;
  let baselineSet = false;
  let prevChatStats = { inTok: 0, outTok: 0 };
  let isWritingEvents = false;

  function pruneEvents(events) {
    if (!Array.isArray(events)) return [];
    const cutoff = Date.now() - WINDOW_7D_MS;
    return events.filter((e) => e && typeof e.t === "number" && e.t > cutoff);
  }

  function getPlatformPricing() {
    return activeConfig.platforms?.[PLATFORM] || DEFAULT_CONFIG.platforms[PLATFORM];
  }

  function resolveValidTier(candidate) {
    const pricing = getPlatformPricing();
    if (candidate && pricing[candidate]) return candidate;
    return Object.keys(pricing)[0];
  }

  function isNewerVersion(latest, current) {
    if (!latest || !current) return false;
    const a = latest.split(".").map(Number);
    const b = current.split(".").map(Number);
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const diff = (a[i] || 0) - (b[i] || 0);
      if (diff !== 0) return diff > 0;
    }
    return false;
  }

  async function syncRemotePricing(cachedPricing) {
    try {
      if (cachedPricing && Date.now() - cachedPricing.fetchedAt < SYNC_INTERVAL_MS) {
        return;
      }
      const res = await fetch(PRICING_URL, { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      if (data && data.platforms && data.platforms[PLATFORM]) {
        await storageSet({ [PRICING_CACHE_KEY]: { fetchedAt: Date.now(), data } });
        activeConfig = data;
        currentTier = resolveValidTier(currentTier);
        refreshPricingDropdown();
        updateHeaderStatus();
        tick();
      }
    } catch {}
  }

  function estimateTokens(text) {
    if (!text) return 0;
    const cleaned = text.trim();
    if (!cleaned) return 0;
    const cjkMatches = cleaned.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g);
    const cjkCount = cjkMatches ? cjkMatches.length : 0;
    const nonCjkCount = cleaned.length - cjkCount;
    return Math.ceil(cjkCount / 1.4 + nonCjkCount / 4);
  }

  function calcCost(inTok, outTok) {
    const pricing = getPlatformPricing();
    const rate = pricing[currentTier] || Object.values(pricing)[0];
    return (inTok / 1e6) * rate.input + (outTok / 1e6) * rate.output;
  }

  function formatNum(n) {
    if (n >= 1000000) return (n / 1000000).toFixed(2) + "M";
    if (n >= 1000) return (n / 1000).toFixed(1) + "k";
    return String(n);
  }

  function formatUsd(val) {
    if (val === 0) return "$0.00";
    if (val < 0.01) return "$" + val.toFixed(4);
    return "$" + val.toFixed(3);
  }

  function dedupeNodes(nodeList) {
    const arr = Array.from(nodeList);
    return arr.filter((node) => !arr.some((other) => other !== node && other.contains(node)));
  }

  function scrapeCurrentChat() {
    let inTok = 0;
    let outTok = 0;
    let turnsCount = 0;

    if (PLATFORM === "gemini") {
      const userNodes = dedupeNodes(document.querySelectorAll("user-query, .user-query-container, [data-test-id='user-query']"));
      const modelNodes = document.querySelectorAll("model-response, message-content");

      turnsCount = userNodes.length;
      userNodes.forEach((node) => {
        inTok += estimateTokens(node.innerText || "");
      });

      const filteredModelNodes = Array.from(modelNodes).filter((node) => {
        if (node.tagName.toLowerCase() === "message-content") {
          return !node.closest("model-response");
        }
        return true;
      });
      dedupeNodes(filteredModelNodes).forEach((node) => {
        outTok += estimateTokens(node.innerText || "");
      });
    } else if (PLATFORM === "chatgpt") {
      let userNodes = dedupeNodes(
        document.querySelectorAll(
          "[data-message-author-role='user'], [data-turn='user'], [data-dil-prompt], [data-dil-user-message]"
        )
      );
      let modelNodes = dedupeNodes(
        document.querySelectorAll(
          "[data-message-author-role='assistant'], [data-turn='assistant'], [data-dil-response]"
        )
      );

      if (userNodes.length === 0 && modelNodes.length === 0) {
        const turns = Array.from(document.querySelectorAll("article[data-testid^='conversation-turn-'], main article"));
        userNodes = turns.filter((_, i) => i % 2 === 0);
        modelNodes = turns.filter((_, i) => i % 2 === 1);
      }

      turnsCount = Math.max(userNodes.length, modelNodes.length);
      userNodes.forEach((node) => { inTok += estimateTokens(node.innerText || ""); });
      modelNodes.forEach((node) => { outTok += estimateTokens(node.innerText || ""); });
    } else if (PLATFORM === "claude") {
      const userNodes = dedupeNodes(document.querySelectorAll("[data-testid='user-message']"));
      const modelNodes = dedupeNodes(
        document.querySelectorAll(".font-claude-message, .font-claude-response, [data-is-streaming]")
      );

      turnsCount = userNodes.length;
      userNodes.forEach((node) => { inTok += estimateTokens(node.innerText || ""); });
      modelNodes.forEach((node) => { outTok += estimateTokens(node.innerText || ""); });
    }

    return { inTok, outTok, turnsCount };
  }

  async function recordDelta(deltaIn, deltaOut) {
    if (deltaIn <= 0 && deltaOut <= 0) return;
    const entry = { t: Date.now(), inTok: deltaIn, outTok: deltaOut };
    cachedEvents = pruneEvents([...cachedEvents, entry]);
    if (isWritingEvents) return;
    isWritingEvents = true;
    try {
      const res = await storageGet([EVENTS_KEY]);
      const latest = pruneEvents(res[EVENTS_KEY] || []);
      latest.push(entry);
      cachedEvents = latest;
      await storageSet({ [EVENTS_KEY]: latest });
    } finally {
      isWritingEvents = false;
    }
  }

  function getWindowTotals(windowMs) {
    cachedEvents = pruneEvents(cachedEvents);
    const cutoff = Date.now() - windowMs;
    return cachedEvents.reduce(
      (acc, e) => {
        if (e.t > cutoff) {
          acc.inTok += e.inTok || 0;
          acc.outTok += e.outTok || 0;
        }
        return acc;
      },
      { inTok: 0, outTok: 0 }
    );
  }

  function updatePanelDirection(root, panel) {
    const rect = root.getBoundingClientRect();
    panel.classList.toggle("open-down", rect.top < 320);
    panel.classList.toggle("open-right", rect.left < 280);
  }

  function applyPosition(root, pos) {
    if (pos && typeof pos.left === "number" && typeof pos.top === "number") {
      root.style.left = Math.min(Math.max(8, pos.left), window.innerWidth - 150) + "px";
      root.style.top = Math.min(Math.max(8, pos.top), window.innerHeight - 44) + "px";
      root.style.right = "auto";
      root.style.bottom = "auto";
    }
  }

  function enableDrag(root, handles, panel) {
    applyPosition(root, savedPos);

    let isDragging = false;
    let hasMoved = false;
    let startX = 0, startY = 0, origLeft = 0, origTop = 0;

    handles.forEach((handle) => {
      handle.addEventListener("mousedown", (e) => {
        if (e.button !== 0) return;
        if (e.target.closest("a, button, select")) return;
        isDragging = true;
        hasMoved = false;
        const rect = root.getBoundingClientRect();
        startX = e.clientX;
        startY = e.clientY;
        origLeft = rect.left;
        origTop = rect.top;
        e.preventDefault();
      });
    });

    window.addEventListener("mousemove", (e) => {
      if (!isDragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) hasMoved = true;
      if (hasMoved) {
        const newLeft = Math.min(Math.max(8, origLeft + dx), window.innerWidth - root.offsetWidth - 8);
        const newTop = Math.min(Math.max(8, origTop + dy), window.innerHeight - root.offsetHeight - 8);
        root.style.left = newLeft + "px";
        root.style.top = newTop + "px";
        root.style.right = "auto";
        root.style.bottom = "auto";
        updatePanelDirection(root, panel);
      }
    });

    window.addEventListener("mouseup", () => {
      if (!isDragging) return;
      isDragging = false;
      if (hasMoved) {
        const rect = root.getBoundingClientRect();
        savedPos = { left: rect.left, top: rect.top };
        storageSet({ [POS_KEY]: savedPos });
      }
    });

    return () => hasMoved;
  }

  function refreshPricingDropdown() {
    const tierSelect = document.getElementById("gtm-tier");
    if (!tierSelect) return;
    const pricing = getPlatformPricing();
    tierSelect.innerHTML = Object.entries(pricing)
      .map(([key, item]) => `<option value="${key}">${item.label}</option>`)
      .join("");
    tierSelect.value = currentTier;

    const verEl = document.getElementById("gtm-price-ver");
    if (verEl) verEl.textContent = `Rates: ${activeConfig.pricing_version || "local"}`;
  }

  function updateHeaderStatus() {
    const statusEl = document.getElementById("gtm-status");
    if (!statusEl) return;
    if (isNewerVersion(activeConfig.latest_ext_version, EXT_VERSION)) {
      statusEl.innerHTML = `<a class="gtm-update-link" href="${activeConfig.release_url}" target="_blank" rel="noopener">Update v${activeConfig.latest_ext_version} ↗</a>`;
    } else {
      statusEl.innerHTML = `<span class="gtm-badge">100% Local</span>`;
    }
  }

  function mountUI() {
    if (document.getElementById("gtm-root")) return;

    const root = document.createElement("div");
    root.id = "gtm-root";
    root.innerHTML = `
      <div id="gtm-panel">
        <div class="gtm-header" id="gtm-panel-header" title="Drag to move">
          <span>TokenReceipt · ${PLATFORM_NAMES[PLATFORM]}</span>
          <span id="gtm-status"></span>
        </div>

        <div class="gtm-section-title">Current Chat (Est. Base)</div>
        <div class="gtm-row"><span>Input / Output</span><span class="gtm-val" id="gtm-chat-io">0 / 0</span></div>
        <div class="gtm-row"><span>Est. API Value</span><span class="gtm-val gtm-cost" id="gtm-chat-cost">$0.00</span></div>

        <div class="gtm-section-title">Rolling 5-Hour Window</div>
        <div class="gtm-row"><span>Total Tokens</span><span class="gtm-val" id="gtm-5h-tok">0</span></div>
        <div class="gtm-row"><span>Est. API Value</span><span class="gtm-val gtm-cost" id="gtm-5h-cost">$0.00</span></div>

        <div class="gtm-section-title">Rolling 7-Day Window</div>
        <div class="gtm-row"><span>Total Tokens</span><span class="gtm-val" id="gtm-7d-tok">0</span></div>
        <div class="gtm-row"><span>Est. API Value</span><span class="gtm-val gtm-cost" id="gtm-7d-cost">$0.00</span></div>

        <div class="gtm-footer">
          <select id="gtm-tier" class="gtm-select"></select>
          <button id="gtm-reset" class="gtm-btn" title="Clear local 5h & 7d history">Reset</button>
        </div>

        <div class="gtm-meta">
          <span id="gtm-price-ver">Rates: ${activeConfig.pricing_version}</span>
          <a href="${ISSUE_URL}" target="_blank" rel="noopener">Price outdated?</a>
        </div>
      </div>

      <div id="gtm-pill" title="Drag to move · Click for details">
        <span class="gtm-dot"></span>
        <span id="gtm-pill-tok">~0 tok</span>
        <span>·</span>
        <span id="gtm-pill-cost" class="gtm-cost">$0.00</span>
      </div>
    `;

    document.body.appendChild(root);

    refreshPricingDropdown();
    updateHeaderStatus();

    const pill = document.getElementById("gtm-pill");
    const panel = document.getElementById("gtm-panel");
    const panelHeader = document.getElementById("gtm-panel-header");
    const tierSelect = document.getElementById("gtm-tier");
    const resetBtn = document.getElementById("gtm-reset");

    const didDrag = enableDrag(root, [pill, panelHeader], panel);
    updatePanelDirection(root, panel);

    pill.addEventListener("click", () => {
      if (didDrag()) return;
      updatePanelDirection(root, panel);
      panel.classList.toggle("open");
    });

    tierSelect.addEventListener("change", (e) => {
      currentTier = e.target.value;
      storageSet({ [TIER_KEY]: currentTier });
      tick();
    });

    resetBtn.addEventListener("click", async () => {
      cachedEvents = [];
      await storageSet({ [EVENTS_KEY]: [] });
      tick();
    });
  }

  function renderMetrics(chat) {
    const totalChatTok = chat.inTok + chat.outTok;
    const chatCost = calcCost(chat.inTok, chat.outTok);

    const w5h = getWindowTotals(WINDOW_5H_MS);
    const total5hTok = w5h.inTok + w5h.outTok;
    const cost5h = calcCost(w5h.inTok, w5h.outTok);

    const w7d = getWindowTotals(WINDOW_7D_MS);
    const total7dTok = w7d.inTok + w7d.outTok;
    const cost7d = calcCost(w7d.inTok, w7d.outTok);

    const pillTokEl = document.getElementById("gtm-pill-tok");
    const pillCostEl = document.getElementById("gtm-pill-cost");

    // 空白新页面时，胶囊优先展示 5h 累计，若 5h 已过期则自动回退展示 7d 累计，避免满屏 0
    if (totalChatTok === 0 && total5hTok > 0) {
      pillTokEl.textContent = `5h: ~${formatNum(total5hTok)} tok`;
      pillCostEl.textContent = `≈ ${formatUsd(cost5h)}`;
    } else if (totalChatTok === 0 && total7dTok > 0) {
      pillTokEl.textContent = `7d: ~${formatNum(total7dTok)} tok`;
      pillCostEl.textContent = `≈ ${formatUsd(cost7d)}`;
    } else {
      pillTokEl.textContent = `~${formatNum(totalChatTok)} tok`;
      pillCostEl.textContent = `≈ ${formatUsd(chatCost)}`;
    }

    document.getElementById("gtm-chat-io").textContent = `${formatNum(chat.inTok)} / ${formatNum(chat.outTok)}`;
    document.getElementById("gtm-chat-cost").textContent = formatUsd(chatCost);

    document.getElementById("gtm-5h-tok").textContent = formatNum(total5hTok);
    document.getElementById("gtm-5h-cost").textContent = formatUsd(cost5h);

    document.getElementById("gtm-7d-tok").textContent = formatNum(total7dTok);
    document.getElementById("gtm-7d-cost").textContent = formatUsd(cost7d);
  }

  function tick() {
    mountUI();

    const root = document.getElementById("gtm-root");
    if (root) {
      root.classList.toggle("gtm-dark", isPageDark());
    }

    const chat = scrapeCurrentChat();

    if (location.href !== lastUrl) {
      const fromNewChat = isNewChatUrl(lastUrl);
      lastUrl = location.href;
      if (!(fromNewChat && chat.turnsCount <= 1)) {
        baselineSet = false;
        prevChatStats = { inTok: 0, outTok: 0 };
      }
    }

    if (!baselineSet) {
      prevChatStats = { inTok: chat.inTok, outTok: chat.outTok };
      baselineSet = true;
    } else {
      const deltaIn = Math.max(0, chat.inTok - prevChatStats.inTok);
      const deltaOut = Math.max(0, chat.outTok - prevChatStats.outTok);
      if (deltaIn > 0 || deltaOut > 0) {
        prevChatStats = { inTok: chat.inTok, outTok: chat.outTok };
        recordDelta(deltaIn, deltaOut);
      }
    }

    renderMetrics(chat);
  }

  async function init() {
    const stored = await storageGet([EVENTS_KEY, TIER_KEY, POS_KEY, PRICING_CACHE_KEY]);

    if (stored[PRICING_CACHE_KEY]?.data?.platforms?.[PLATFORM]) {
      activeConfig = stored[PRICING_CACHE_KEY].data;
    }
    currentTier = resolveValidTier(stored[TIER_KEY]);
    cachedEvents = pruneEvents(stored[EVENTS_KEY] || []);
    savedPos = stored[POS_KEY] || null;

    if (hasChromeStorage && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== "local") return;
        if (changes[EVENTS_KEY]) {
          cachedEvents = pruneEvents(changes[EVENTS_KEY].newValue || []);
          renderMetrics(scrapeCurrentChat());
        }
        if (changes[TIER_KEY]?.newValue) {
          currentTier = resolveValidTier(changes[TIER_KEY].newValue);
          refreshPricingDropdown();
          renderMetrics(scrapeCurrentChat());
        }
      });
    }

    tick();
    setInterval(tick, 1500);
    syncRemotePricing(stored[PRICING_CACHE_KEY]);
  }

  init();
})();
