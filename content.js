(() => {
  const STORAGE_KEY = "gtm_5h_events_v2";
  const TIER_KEY = "gtm_pricing_tier_v2";
  const POS_KEY = "gtm_pos_v1";
  const PRICING_CACHE_KEY = "gtm_remote_pricing_v1";

  const WINDOW_MS = 5 * 60 * 60 * 1000;
  const SYNC_INTERVAL_MS = 24 * 60 * 60 * 1000;
  const PRICING_URL = "https://cdn.jsdelivr.net/gh/fq-labs/token-receipt@main/pricing.json";
  const ISSUE_URL = "https://github.com/fq-labs/token-receipt/issues/new?title=Pricing%20Update%20Request";

  const EXT_VERSION = chrome.runtime?.getManifest?.()?.version || "0.2.0";

  function detectPlatform() {
    const host = location.hostname;
    if (host.includes("gemini.google.com")) return "gemini";
    if (host.includes("chatgpt.com")) return "chatgpt";
    if (host.includes("claude.ai")) return "claude";
    return "gemini";
  }

  function isNewChatUrl(url) {
    try {
      const path = new URL(url).pathname.replace(/\/+$/, "");
      return path === "" || path === "/app" || path === "/new" || path === "/chat";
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

  const PLATFORM = detectPlatform();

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

  let activeConfig = loadCachedConfig();
  let currentTier = getValidTier();
  let lastUrl = location.href;
  let baselineSet = false;
  let prevChatStats = { inTok: 0, outTok: 0 };

  function loadCachedConfig() {
    try {
      const cached = JSON.parse(localStorage.getItem(PRICING_CACHE_KEY));
      if (cached && cached.data && cached.data.platforms?.[PLATFORM]) {
        return cached.data;
      }
    } catch {}
    return DEFAULT_CONFIG;
  }

  function getPlatformPricing() {
    return activeConfig.platforms?.[PLATFORM] || DEFAULT_CONFIG.platforms[PLATFORM];
  }

  function getValidTier() {
    const pricing = getPlatformPricing();
    const saved = localStorage.getItem(TIER_KEY);
    if (saved && pricing[saved]) return saved;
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

  async function syncRemotePricing() {
    try {
      const cached = JSON.parse(localStorage.getItem(PRICING_CACHE_KEY) || "null");
      if (cached && Date.now() - cached.fetchedAt < SYNC_INTERVAL_MS) {
        return;
      }
      const res = await fetch(PRICING_URL, { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      if (data && data.platforms && data.platforms[PLATFORM]) {
        localStorage.setItem(PRICING_CACHE_KEY, JSON.stringify({ fetchedAt: Date.now(), data }));
        activeConfig = data;
        currentTier = getValidTier();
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
    return arr.filter(node => !arr.some(other => other !== node && other.contains(node)));
  }

  function scrapeCurrentChat() {
    let inTok = 0;
    let outTok = 0;
    let turnsCount = 0;

    if (PLATFORM === "gemini") {
      const userNodes = dedupeNodes(document.querySelectorAll("user-query, .user-query-container, [data-test-id='user-query']"));
      const modelNodes = document.querySelectorAll("model-response, message-content");

      turnsCount = userNodes.length;
      userNodes.forEach(node => {
        inTok += estimateTokens(node.innerText || "");
      });

      const filteredModelNodes = Array.from(modelNodes).filter(node => {
        if (node.tagName.toLowerCase() === "message-content") {
          return !node.closest("model-response");
        }
        return true;
      });
      dedupeNodes(filteredModelNodes).forEach(node => {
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
      userNodes.forEach(node => { inTok += estimateTokens(node.innerText || ""); });
      modelNodes.forEach(node => { outTok += estimateTokens(node.innerText || ""); });
    } else if (PLATFORM === "claude") {
      const userNodes = dedupeNodes(document.querySelectorAll("[data-testid='user-message']"));
      const modelNodes = dedupeNodes(
        document.querySelectorAll(".font-claude-message, .font-claude-response, [data-is-streaming]")
      );

      turnsCount = userNodes.length;
      userNodes.forEach(node => { inTok += estimateTokens(node.innerText || ""); });
      modelNodes.forEach(node => { outTok += estimateTokens(node.innerText || ""); });
    }

    return { inTok, outTok, turnsCount };
  }

  function loadEvents() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
      const cutoff = Date.now() - WINDOW_MS;
      return raw.filter(e => e.t > cutoff);
    } catch {
      return [];
    }
  }

  function saveEvents(events) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(events));
  }

  function recordDelta(deltaIn, deltaOut) {
    if (deltaIn <= 0 && deltaOut <= 0) return;
    const events = loadEvents();
    events.push({ t: Date.now(), inTok: deltaIn, outTok: deltaOut });
    saveEvents(events);
  }

  function get5hTotals() {
    const events = loadEvents();
    return events.reduce(
      (acc, e) => {
        acc.inTok += e.inTok;
        acc.outTok += e.outTok;
        return acc;
      },
      { inTok: 0, outTok: 0 }
    );
  }

  function updatePanelDirection(root, panel) {
    const rect = root.getBoundingClientRect();
    panel.classList.toggle("open-down", rect.top < 260);
    panel.classList.toggle("open-right", rect.left < 280);
  }

  function enableDrag(root, handles, panel) {
    try {
      const saved = JSON.parse(localStorage.getItem(POS_KEY));
      if (saved && typeof saved.left === "number" && typeof saved.top === "number") {
        root.style.left = Math.min(Math.max(8, saved.left), window.innerWidth - 150) + "px";
        root.style.top = Math.min(Math.max(8, saved.top), window.innerHeight - 44) + "px";
        root.style.right = "auto";
        root.style.bottom = "auto";
      }
    } catch {}

    let isDragging = false;
    let hasMoved = false;
    let startX = 0, startY = 0, origLeft = 0, origTop = 0;

    handles.forEach(handle => {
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
        localStorage.setItem(POS_KEY, JSON.stringify({ left: rect.left, top: rect.top }));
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

        <div class="gtm-footer">
          <select id="gtm-tier" class="gtm-select"></select>
          <button id="gtm-reset" class="gtm-btn">Reset 5h</button>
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
      localStorage.setItem(TIER_KEY, currentTier);
      tick();
    });

    resetBtn.addEventListener("click", () => {
      saveEvents([]);
      tick();
    });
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
      // 如果是从空白新对话刚发出第一轮对话触发的 URL 跳变，保留基线让首轮正常计入 5h 窗口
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
        recordDelta(deltaIn, deltaOut);
        prevChatStats = { inTok: chat.inTok, outTok: chat.outTok };
      }
    }

    const totalChatTok = chat.inTok + chat.outTok;
    const chatCost = calcCost(chat.inTok, chat.outTok);

    const w5h = get5hTotals();
    const total5hTok = w5h.inTok + w5h.outTok;
    const cost5h = calcCost(w5h.inTok, w5h.outTok);

    document.getElementById("gtm-pill-tok").textContent = `~${formatNum(totalChatTok)} tok`;
    document.getElementById("gtm-pill-cost").textContent = `≈ ${formatUsd(chatCost)}`;

    document.getElementById("gtm-chat-io").textContent = `${formatNum(chat.inTok)} / ${formatNum(chat.outTok)}`;
    document.getElementById("gtm-chat-cost").textContent = formatUsd(chatCost);

    document.getElementById("gtm-5h-tok").textContent = formatNum(total5hTok);
    document.getElementById("gtm-5h-cost").textContent = formatUsd(cost5h);
  }

  setInterval(tick, 1500);
  tick();
  syncRemotePricing();
})();
