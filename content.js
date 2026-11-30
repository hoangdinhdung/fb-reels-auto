(() => {
  function removeStalePanels(keep = null) {
    document.querySelectorAll("#fb-reels-auto-panel").forEach((el) => {
      if (el !== keep) el.remove();
    });
    document.querySelectorAll("#fb-reels-auto-show").forEach((el) => {
      if (el !== keep) el.remove();
    });
    document.querySelectorAll("#fb-reels-translate-box").forEach((el) => {
      if (el !== keep) el.remove();
    });
  }

  // Re-inject (popup/background) after extension reload: clean duplicates, reuse running instance
  if (globalThis.__FB_REELS_AUTO__) {
    removeStalePanels(globalThis.__FB_REELS_AUTO__.getPanelEl?.() || null);
    globalThis.__FB_REELS_AUTO__.refresh?.();
    return;
  }

  const api = {
    getPanelEl: () => null,
    refresh: () => {},
  };
  globalThis.__FB_REELS_AUTO__ = api;
  removeStalePanels();

  console.log("[FB Reels] Started");

  const DEFAULT_SETTINGS = {
    enabled: true,
    skipAds: true,
    muted: false,
    humanDelay: true,
    translateAudio: false,
    maxDurationSec: 60,
    panelLeft: null,
    panelTop: null,
  };

  let settings = { ...DEFAULT_SETTINGS };
  let isMoving = false;
  let watched = new WeakSet();
  let panelCollapsed = false;
  let panelEl = null;
  let showBtnEl = null;
  let translateBoxEl = null;
  let lastHref = location.href;
  let dragState = null;
  let lastAction = "Idle";
  let stuckTracker = null;
  let durationWait = null;
  let stats = { watched: 0, skipAds: 0, skipLong: 0 };
  const countedReelKeys = new Set();
  let lastWatchCountAt = 0;
  let speechRecognition = null;
  let speechStarting = false;
  let speechActive = false;
  let lastSpeechText = "";
  let lastTranslatedText = "";
  let translateTimer = null;
  let micStream = null;

  api.getPanelEl = () => panelEl;
  api.refresh = () => {
    removeStalePanels(panelEl);
    renderPanel();
  };

  function isExtensionContextValid() {
    try {
      return Boolean(chrome.runtime?.id);
    } catch {
      return false;
    }
  }

  function normalizeSettings(raw = {}) {
    const maxDurationSec = Number(raw.maxDurationSec);
    const panelLeft = Number(raw.panelLeft);
    const panelTop = Number(raw.panelTop);
    return {
      enabled: raw.enabled !== false,
      skipAds: raw.skipAds !== false,
      muted: Boolean(raw.muted),
      humanDelay: raw.humanDelay !== false,
      translateAudio: Boolean(raw.translateAudio),
      maxDurationSec:
        Number.isFinite(maxDurationSec) && maxDurationSec >= 5
          ? Math.min(600, Math.round(maxDurationSec))
          : DEFAULT_SETTINGS.maxDurationSec,
      panelLeft: Number.isFinite(panelLeft) ? panelLeft : null,
      panelTop: Number.isFinite(panelTop) ? panelTop : null,
    };
  }

  function isReelsPage() {
    // Active on Reels and Search video results
    const path = location.pathname.toLowerCase().replace(/\/+$/, "") || "/";
    return (
      path === "/reel" ||
      path === "/reels" ||
      path.startsWith("/reel/") ||
      path.startsWith("/reels/") ||
      path === "/search" ||
      path.startsWith("/search/")
    );
  }

  function applyMuteToActiveVideo() {
    const video = getActiveVideo();
    if (video) {
      // Translate audio needs speakers on for mic loopback
      video.muted = settings.translateAudio ? false : Boolean(settings.muted);
    }
  }

  function applySettings(raw) {
    settings = normalizeSettings(raw);
    console.log("[FB Reels] settings =", settings);
    applyMuteToActiveVideo();
    renderPanel();
    syncTranslateAudio();
  }

  async function saveSettings(partial) {
    const next = normalizeSettings({ ...settings, ...partial });
    settings = next;
    if (!isExtensionContextValid()) return;
    await chrome.storage.local.set(next);
    renderPanel();
  }

  function loadSettings() {
    if (!isExtensionContextValid()) return;

    chrome.storage.local.get(DEFAULT_SETTINGS, (data) => {
      if (!isExtensionContextValid()) return;
      applySettings(data);
    });
  }

  loadSettings();

  chrome.storage.onChanged.addListener((changes, area) => {
    if (!isExtensionContextValid() || area !== "local") return;

    const next = { ...settings };
    if (changes.enabled) next.enabled = changes.enabled.newValue;
    if (changes.skipAds) next.skipAds = changes.skipAds.newValue;
    if (changes.muted) next.muted = changes.muted.newValue;
    if (changes.humanDelay) next.humanDelay = changes.humanDelay.newValue;
    if (changes.translateAudio) next.translateAudio = changes.translateAudio.newValue;
    if (changes.maxDurationSec) next.maxDurationSec = changes.maxDurationSec.newValue;
    if (changes.panelLeft) next.panelLeft = changes.panelLeft.newValue;
    if (changes.panelTop) next.panelTop = changes.panelTop.newValue;
    applySettings(next);
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!isExtensionContextValid()) return;

    if (message?.type === "SET_SETTINGS") {
      applySettings(message.settings || {});
      sendResponse({ ok: true, settings });
      return true;
    }

    if (message?.type === "SET_ENABLED") {
      applySettings({ ...settings, enabled: Boolean(message.enabled) });
      sendResponse({ ok: true, settings });
      return true;
    }

    if (message?.type === "PING") {
      sendResponse({ ok: true, settings });
      return true;
    }
  });

  function clampPanelPosition(left, top, panel) {
    const width = panel.offsetWidth || 260;
    const height = panel.offsetHeight || 180;
    const maxLeft = Math.max(8, window.innerWidth - width - 8);
    const maxTop = Math.max(8, window.innerHeight - height - 8);
    return {
      left: Math.min(maxLeft, Math.max(8, left)),
      top: Math.min(maxTop, Math.max(8, top)),
    };
  }

  function applyPanelPosition(panel) {
    if (settings.panelLeft != null && settings.panelTop != null) {
      const pos = clampPanelPosition(settings.panelLeft, settings.panelTop, panel);
      panel.style.left = `${pos.left}px`;
      panel.style.top = `${pos.top}px`;
      panel.style.right = "auto";
    } else {
      panel.style.left = "auto";
      panel.style.right = "16px";
      panel.style.top = "16px";
    }
  }

  function enablePanelDrag(panel) {
    const header = panel.querySelector(".fra-header");
    if (!header || header.dataset.dragBound === "1") return;
    header.dataset.dragBound = "1";

    header.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      if (event.target.closest("[data-action]")) return;

      const rect = panel.getBoundingClientRect();
      dragState = {
        pointerId: event.pointerId,
        offsetX: event.clientX - rect.left,
        offsetY: event.clientY - rect.top,
      };

      panel.classList.add("fra-dragging");
      header.setPointerCapture(event.pointerId);
      event.preventDefault();
    });

    header.addEventListener("pointermove", (event) => {
      if (!dragState || dragState.pointerId !== event.pointerId) return;

      const nextLeft = event.clientX - dragState.offsetX;
      const nextTop = event.clientY - dragState.offsetY;
      const pos = clampPanelPosition(nextLeft, nextTop, panel);

      panel.style.left = `${pos.left}px`;
      panel.style.top = `${pos.top}px`;
      panel.style.right = "auto";
    });

    const endDrag = async (event) => {
      if (!dragState || dragState.pointerId !== event.pointerId) return;

      panel.classList.remove("fra-dragging");
      dragState = null;

      const rect = panel.getBoundingClientRect();
      const pos = clampPanelPosition(rect.left, rect.top, panel);
      await saveSettings({ panelLeft: pos.left, panelTop: pos.top });
    };

    header.addEventListener("pointerup", endDrag);
    header.addEventListener("pointercancel", endDrag);
  }

  function ensurePanel() {
    // Bug fix: panel gắn vào documentElement, không dùng body.contains
    if (panelEl?.isConnected) {
      removeStalePanels(panelEl);
      return panelEl;
    }

    removeStalePanels();

    panelEl = document.createElement("div");
    panelEl.id = "fb-reels-auto-panel";
    panelEl.innerHTML = `
      <div class="fra-header">
        <h2 class="fra-title">FB Reels Auto</h2>
        <div class="fra-actions">
          <button type="button" class="fra-icon-btn" data-action="toggle" title="Collapse/Expand">–</button>
          <button type="button" class="fra-icon-btn" data-action="hide" title="Hide panel">×</button>
        </div>
      </div>
      <div class="fra-body">
        <p class="fra-status" data-role="status">Loading...</p>
        <p class="fra-action" data-role="action">Last: Idle</p>
        <p class="fra-stats" data-role="stats">Stats: 0 watched · 0 ads · 0 long</p>
        <label class="fra-row">
          <input type="checkbox" data-role="enabled" />
          <span class="fra-slider"></span>
          <span data-role="enabled-label">Off</span>
        </label>
        <label class="fra-row">
          <input type="checkbox" data-role="skipAds" />
          <span class="fra-slider"></span>
          <span>Skip ads</span>
        </label>
        <label class="fra-row">
          <input type="checkbox" data-role="sound" />
          <span class="fra-slider"></span>
          <span data-role="sound-label">Sound on</span>
        </label>
        <label class="fra-row">
          <input type="checkbox" data-role="humanDelay" />
          <span class="fra-slider"></span>
          <span>Human delay</span>
        </label>
        <label class="fra-row">
          <input type="checkbox" data-role="translateAudio" />
          <span class="fra-slider"></span>
          <span>Translate audio</span>
        </label>
        <p class="fra-hint">Audio translate uses mic loopback (speakers on + mic). Experimental.</p>
        <label class="fra-field">
          <span class="fra-field-label">Max duration (seconds)</span>
          <input type="number" min="5" max="600" step="1" data-role="maxDuration" />
        </label>
        <p class="fra-hint" data-role="duration-hint">Skip reels that are 60s or longer.</p>
        <p class="fra-hint">Hotkey: Alt+R toggle auto</p>
      </div>
    `;

    (document.body || document.documentElement).appendChild(panelEl);
    enablePanelDrag(panelEl);

    panelEl.addEventListener("click", async (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;

      const actionBtn = target.closest("[data-action]");
      if (actionBtn) {
        const action = actionBtn.getAttribute("data-action");
        if (action === "toggle") {
          panelCollapsed = !panelCollapsed;
          renderPanel();
        }
        if (action === "hide") {
          panelEl.dataset.userHidden = "1";
          renderPanel();
        }
        return;
      }
    });

    panelEl.querySelector('[data-role="enabled"]').addEventListener("change", (e) => {
      saveSettings({ enabled: e.target.checked });
    });

    panelEl.querySelector('[data-role="skipAds"]').addEventListener("change", (e) => {
      saveSettings({ skipAds: e.target.checked });
    });

    panelEl.querySelector('[data-role="sound"]').addEventListener("change", (e) => {
      saveSettings({ muted: !e.target.checked });
    });

    panelEl.querySelector('[data-role="humanDelay"]').addEventListener("change", (e) => {
      saveSettings({ humanDelay: e.target.checked });
    });

    panelEl.querySelector('[data-role="translateAudio"]').addEventListener("change", (e) => {
      saveSettings({ translateAudio: e.target.checked });
    });

    panelEl.querySelector('[data-role="maxDuration"]').addEventListener("change", (e) => {
      saveSettings({ maxDurationSec: Number(e.target.value) });
    });

    panelEl.querySelector('[data-role="stats"]').addEventListener("click", () => {
      stats = { watched: 0, skipAds: 0, skipLong: 0 };
      countedReelKeys.clear();
      lastWatchCountAt = 0;
      setLastAction("Stats reset");
      renderPanel();
    });

    return panelEl;
  }

  function destroyPanel() {
    removeStalePanels();
    panelEl = null;
    showBtnEl = null;
    translateBoxEl = null;
    stopTranslateAudio();
  }

  function ensureShowButton() {
    if (showBtnEl?.isConnected) return showBtnEl;

    document.querySelectorAll("#fb-reels-auto-show").forEach((el) => el.remove());

    showBtnEl = document.createElement("button");
    showBtnEl.id = "fb-reels-auto-show";
    showBtnEl.type = "button";
    showBtnEl.textContent = "FB Reels Auto";
    showBtnEl.title = "Show settings panel";
    showBtnEl.addEventListener("click", () => {
      if (panelEl) {
        panelEl.dataset.userHidden = "0";
      }
      renderPanel();
    });

    (document.body || document.documentElement).appendChild(showBtnEl);
    return showBtnEl;
  }

  function renderPanel() {
    const onReels = isReelsPage();

    // Không phải trang Reels → gỡ panel khỏi DOM hẳn
    if (!onReels) {
      destroyPanel();
      return;
    }

    const panel = ensurePanel();
    const userHidden = panel.dataset.userHidden === "1";
    const shouldShow = !userHidden;

    panel.classList.toggle("fra-hidden", !shouldShow);
    panel.classList.toggle("fra-collapsed", panelCollapsed);
    panel.style.display = shouldShow ? "block" : "none";
    applyPanelPosition(panel);

    const showBtn = ensureShowButton();
    showBtn.style.display = shouldShow ? "none" : "inline-flex";
    // Keep reopen button near last panel position when possible
    if (!shouldShow && settings.panelLeft != null && settings.panelTop != null) {
      showBtn.style.left = `${Math.max(8, settings.panelLeft)}px`;
      showBtn.style.top = `${Math.max(8, settings.panelTop)}px`;
      showBtn.style.right = "auto";
    } else if (!shouldShow) {
      showBtn.style.left = "auto";
      showBtn.style.right = "16px";
      showBtn.style.top = "16px";
    }

    const enabledInput = panel.querySelector('[data-role="enabled"]');
    const skipAdsInput = panel.querySelector('[data-role="skipAds"]');
    const soundInput = panel.querySelector('[data-role="sound"]');
    const humanDelayInput = panel.querySelector('[data-role="humanDelay"]');
    const translateAudioInput = panel.querySelector('[data-role="translateAudio"]');
    const maxDurationInput = panel.querySelector('[data-role="maxDuration"]');
    const enabledLabel = panel.querySelector('[data-role="enabled-label"]');
    const soundLabel = panel.querySelector('[data-role="sound-label"]');
    const status = panel.querySelector('[data-role="status"]');
    const action = panel.querySelector('[data-role="action"]');
    const statsEl = panel.querySelector('[data-role="stats"]');
    const durationHint = panel.querySelector('[data-role="duration-hint"]');
    const toggleBtn = panel.querySelector('[data-action="toggle"]');

    enabledInput.checked = settings.enabled;
    skipAdsInput.checked = settings.skipAds;
    soundInput.checked = !settings.muted;
    if (humanDelayInput) humanDelayInput.checked = settings.humanDelay;
    if (translateAudioInput) translateAudioInput.checked = settings.translateAudio;
    maxDurationInput.value = String(settings.maxDurationSec);
    enabledLabel.textContent = settings.enabled ? "On" : "Off";
    soundLabel.textContent = settings.muted ? "Sound off" : "Sound on";
    durationHint.textContent = `Skip reels that are ${settings.maxDurationSec}s or longer.`;
    status.textContent = settings.enabled
      ? "Auto is running on Reels/Search."
      : "Auto is off. You can watch manually.";
    if (action) action.textContent = `Last: ${lastAction}`;
    if (statsEl) {
      statsEl.textContent = `Stats: ${stats.watched} watched · ${stats.skipAds} ads · ${stats.skipLong} long`;
      statsEl.title = "Click to reset session stats";
    }
    toggleBtn.textContent = panelCollapsed ? "+" : "–";
  }

  function setLastAction(message) {
    lastAction = message;
    if (panelEl?.isConnected) {
      const action = panelEl.querySelector('[data-role="action"]');
      if (action) action.textContent = `Last: ${lastAction}`;
      const statsEl = panelEl.querySelector('[data-role="stats"]');
      if (statsEl) {
        statsEl.textContent = `Stats: ${stats.watched} watched · ${stats.skipAds} ads · ${stats.skipLong} long`;
      }
    }
  }

  function getReelKey(video) {
    const src = video?.currentSrc || video?.src || "";
    // Prefer media identity; fallback to coarse position while src is empty
    if (src) return src.split("?")[0];
    const t = Number.isFinite(video?.duration) ? video.duration.toFixed(2) : "na";
    return `${location.pathname}#${t}`;
  }

  function markWatchedOnce(video) {
    if (!video || isMoving) return false;

    const key = getReelKey(video);
    if (!key || countedReelKeys.has(key)) return false;

    // Ignore transient videos during reel transitions
    if (video.currentTime < 0.5) return false;
    if (Date.now() - lastWatchCountAt < 1500) return false;

    countedReelKeys.add(key);
    lastWatchCountAt = Date.now();
    stats.watched += 1;
    setLastAction("Watching");
    return true;
  }

  function recordStats(reason) {
    const text = String(reason || "");
    if (text.includes("SKIP sponsored")) stats.skipAds += 1;
    else if (text.includes("SKIP long")) stats.skipLong += 1;
  }

  function randomDelayMs() {
    if (!settings.humanDelay) return 0;
    return 350 + Math.floor(Math.random() * 950);
  }

  function watchSpaNavigation() {
    const syncRoute = () => {
      if (location.href === lastHref) return;
      const wasReels = /\/(reels?|search)(\/|$)/i.test(new URL(lastHref).pathname);
      const nowReels = isReelsPage();
      lastHref = location.href;

      // Reset hidden state when entering a supported page again
      if (panelEl && !wasReels && nowReels) {
        panelEl.dataset.userHidden = "0";
      }
      renderPanel();
      syncTranslateAudio();
    };

    window.addEventListener("popstate", syncRoute);
    setInterval(syncRoute, 800);
  }

  function getActiveVideo() {
    // Read each rect once (forces layout at most once per video per call)
    const videos = [];
    for (const v of document.querySelectorAll("video")) {
      const rect = v.getBoundingClientRect();
      if (rect.width > 80 && rect.height > 80) videos.push({ v, rect });
    }

    const playing = videos.find(({ v }) => !v.paused && v.readyState >= 2);
    if (playing) return playing.v;

    // Prefer the video closest to viewport center
    const cx = window.innerWidth / 2;
    const cy = window.innerHeight / 2;
    let best = null;
    let bestDist = Infinity;
    for (const { v, rect } of videos) {
      const dx = rect.left + rect.width / 2 - cx;
      const dy = rect.top + rect.height / 2 - cy;
      const d = dx * dx + dy * dy;
      if (d < bestDist) {
        bestDist = d;
        best = v;
      }
    }
    return best;
  }

  function getReelContext(video) {
    if (!video) return null;

    let node = video.parentElement;
    let best = video.parentElement;

    for (let i = 0; i < 8 && node; i += 1) {
      const textLen = (node.innerText || "").length;
      if (textLen > 20 && textLen < 4000) {
        best = node;
      }
      // Stop before climbing into huge page roots
      if (textLen > 8000) break;
      node = node.parentElement;
    }

    return best;
  }

  const SPONSORED_MARKERS = [
    // Vietnamese
    "Được tài trợ",
    "Quảng cáo",
    "Nội dung tài trợ",
    "Bài viết được tài trợ",
    "Hợp tác trả phí",
    "Đối tác trả phí",
    // English
    "Sponsored",
    "Advertisement",
    "Paid partnership",
    "Paid partnership with",
    "Promoted",
    "Ad ·",
    "Sponsored ·",
  ];

  function textLooksSponsored(text) {
    if (!text) return false;
    return SPONSORED_MARKERS.some((marker) => text.includes(marker));
  }

  // Sponsored label scan walks the reel subtree and reads innerText (forces
  // layout). Cache the verdict per reel and only re-scan for a short window
  // while Facebook is still rendering the label.
  const SPONSORED_RECHECKS = 4;
  const sponsoredCache = new WeakMap();

  function isSponsored(video) {
    const key = getReelKey(video);
    const cached = sponsoredCache.get(video);
    if (cached && cached.key === key) {
      if (cached.result || cached.checks >= SPONSORED_RECHECKS) {
        return cached.result;
      }
      cached.checks += 1;
      cached.result = scanSponsored(video);
      return cached.result;
    }

    const result = scanSponsored(video);
    sponsoredCache.set(video, { key, checks: 1, result });
    return result;
  }

  function scanSponsored(video) {
    const context = getReelContext(video);
    if (!context) return false;

    // Prefer short nearby labels over whole page text
    const labelNodes = context.querySelectorAll(
      '[aria-label], [aria-description], span, div, a'
    );

    for (const el of labelNodes) {
      const aria = `${el.getAttribute("aria-label") || ""} ${el.getAttribute("aria-description") || ""}`;
      if (textLooksSponsored(aria)) return true;

      // Only check short visible text snippets near the reel
      const t = (el.textContent || "").trim();
      if (t && t.length <= 80 && textLooksSponsored(t)) return true;
    }

    const localText = (context.innerText || "").slice(0, 2500);
    return textLooksSponsored(localText);
  }

  function isDurationReady(video) {
    const duration = video.duration;
    return Number.isFinite(duration) && duration > 0;
  }

  function waitForDuration(video) {
    if (isDurationReady(video)) {
      durationWait = null;
      return true;
    }

    const now = Date.now();
    if (!durationWait || durationWait.video !== video) {
      durationWait = { video, since: now };
      setLastAction("Waiting for duration...");
      return false;
    }

    // Give metadata time to load; don't skip-by-length yet
    if (now - durationWait.since > 8000) {
      setLastAction("Duration unavailable");
    } else {
      setLastAction("Waiting for duration...");
    }
    return false;
  }

  function isTooLong(video) {
    if (!isDurationReady(video)) return false;
    return video.duration >= settings.maxDurationSec;
  }

  async function ensurePlaying(video) {
    if (!video) return;

    video.muted = settings.translateAudio ? false : Boolean(settings.muted);

    if (video.paused) {
      try {
        await video.play();
      } catch {}
    }
  }

  function clickNextButton() {
    const selectors = [
      '[aria-label="Thẻ tiếp theo"]',
      '[aria-label="Next Card"]',
      '[aria-label="Next reel"]',
      '[aria-label="Next"]',
      '[aria-label*="Next" i]',
      '[aria-label*="tiếp theo" i]',
    ];

    for (const selector of selectors) {
      const btn = document.querySelector(selector);
      if (!btn) continue;

      btn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      btn.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
      btn.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      return true;
    }

    return false;
  }

  function fallbackNextByKeyboard() {
    const target = document.activeElement || document.body;
    const opts = { key: "ArrowDown", code: "ArrowDown", keyCode: 40, which: 40, bubbles: true, cancelable: true };
    target.dispatchEvent(new KeyboardEvent("keydown", opts));
    window.dispatchEvent(new KeyboardEvent("keydown", opts));
    target.dispatchEvent(new KeyboardEvent("keyup", opts));
  }

  function fallbackNextByWheel() {
    const video = getActiveVideo();
    const target = video || document.body;
    const opts = { deltaY: 900, bubbles: true, cancelable: true };
    target.dispatchEvent(new WheelEvent("wheel", opts));
    window.dispatchEvent(new WheelEvent("wheel", opts));
  }

  function nextReel(reason = "NEXT") {
    if (isMoving) return;

    isMoving = true;
    stuckTracker = null;
    durationWait = null;
    recordStats(reason);

    const delay = randomDelayMs();
    const label = delay > 0 ? `${reason} · wait ${delay}ms` : reason;
    setLastAction(label);
    console.log("[FB Reels]", label);

    setTimeout(() => {
      if (!settings.enabled) {
        isMoving = false;
        return;
      }

      if (!clickNextButton()) {
        fallbackNextByKeyboard();
        fallbackNextByWheel();
        window.scrollBy(0, Math.max(window.innerHeight * 0.9, 600));
      }

      setTimeout(() => {
        isMoving = false;
      }, 1400);
    }, delay);
  }

  function handleStuckVideo(video) {
    const now = Date.now();
    const t = video.currentTime;

    if (
      !stuckTracker ||
      stuckTracker.video !== video ||
      Math.abs(stuckTracker.time - t) > 0.15
    ) {
      stuckTracker = { video, time: t, since: now, forcedPlay: false };
      return false;
    }

    const stuckFor = now - stuckTracker.since;
    if (stuckFor < 2500) return false;

    // First try force play once
    if (!stuckTracker.forcedPlay) {
      stuckTracker.forcedPlay = true;
      setLastAction("STUCK → force play");
      console.log("[FB Reels] STUCK → force play");
      video.play().catch(() => {});
      stuckTracker.since = now;
      return false;
    }

    // Still stuck after force play → skip
    if (stuckFor >= 4500) {
      nextReel("NEXT by stuck");
      return true;
    }

    return false;
  }

  function isEditableTarget(target) {
    if (!(target instanceof Element)) return false;
    const tag = target.tagName;
    return (
      tag === "INPUT" ||
      tag === "TEXTAREA" ||
      tag === "SELECT" ||
      target.isContentEditable
    );
  }

  function bindHotkeys() {
    window.addEventListener("keydown", (event) => {
      if (!isExtensionContextValid()) return;
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.code !== "KeyR" && event.key.toLowerCase() !== "r") return;
      if (isEditableTarget(event.target)) return;
      if (!isReelsPage()) return;

      event.preventDefault();
      const enabled = !settings.enabled;
      setLastAction(enabled ? "Hotkey: Auto ON" : "Hotkey: Auto OFF");
      saveSettings({ enabled });
    });
  }

  const TICK_MS = 500;

  async function tick() {
    if (document.hidden) return;
    if (!isExtensionContextValid()) return;
    if (!settings.enabled) return;
    if (!isReelsPage()) return;

    const video = getActiveVideo();

    if (!video) return;

    await ensurePlaying(video);

    if (handleStuckVideo(video)) return;

    if (settings.skipAds && isSponsored(video)) {
      nextReel("SKIP sponsored");
      return;
    }

    if (!waitForDuration(video)) {
      return;
    }

    if (isTooLong(video)) {
      nextReel(`SKIP long ${video.duration.toFixed(1)}s`);
      return;
    }

    if (!watched.has(video)) {
      watched.add(video);

      video.addEventListener("ended", () => {
        if (!isExtensionContextValid() || !settings.enabled) return;

        nextReel("ENDED");
        watched.delete(video);
      });
    }

    markWatchedOnce(video);
  }

  // Self-scheduling loop: ticks never overlap even if one awaits play().
  async function tickLoop() {
    try {
      await tick();
    } catch (error) {
      console.warn("[FB Reels] tick error", error);
    }
    setTimeout(tickLoop, TICK_MS);
  }
  setTimeout(tickLoop, TICK_MS);

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      renderPanel();
      watchSpaNavigation();
      bindHotkeys();
    });
  } else {
    renderPanel();
    watchSpaNavigation();
    bindHotkeys();
  }

  function ensureTranslateBox() {
    if (translateBoxEl?.isConnected) return translateBoxEl;
    document.querySelectorAll("#fb-reels-translate-box").forEach((el) => el.remove());

    translateBoxEl = document.createElement("div");
    translateBoxEl.id = "fb-reels-translate-box";
    translateBoxEl.innerHTML = `
      <div class="fra-tr-title">Audio → VI</div>
      <div class="fra-tr-line" data-role="speech">Speech: —</div>
      <div class="fra-tr-line fra-tr-vi" data-role="vi">VI: —</div>
      <div class="fra-tr-hint">Tip: speakers ON, mic can hear the room. Experimental.</div>
    `;
    (document.body || document.documentElement).appendChild(translateBoxEl);
    return translateBoxEl;
  }

  function updateTranslateBox(speech, vi, stateText) {
    if (!settings.translateAudio || !isReelsPage()) {
      if (translateBoxEl) {
        translateBoxEl.style.display = "none";
      }
      return;
    }

    const box = ensureTranslateBox();
    box.style.display = "block";
    const speechEl = box.querySelector('[data-role="speech"]');
    const viEl = box.querySelector('[data-role="vi"]');
    if (speechEl) speechEl.textContent = `Speech: ${speech || stateText || "—"}`;
    if (viEl) viEl.textContent = `VI: ${vi || "—"}`;
  }

  async function translateToVietnamese(text) {
    const q = String(text || "").trim();
    if (!q) return "";

    const url =
      "https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=vi&dt=t&q=" +
      encodeURIComponent(q);

    const res = await fetch(url);
    if (!res.ok) throw new Error("translate failed");
    const data = await res.json();
    return (data?.[0] || []).map((part) => part?.[0] || "").join("").trim();
  }

  function queueTranslate(text) {
    lastSpeechText = text;
    updateTranslateBox(text, lastTranslatedText, "Translating...");
    setLastAction("Speech heard");

    if (translateTimer) clearTimeout(translateTimer);
    translateTimer = setTimeout(async () => {
      try {
        const vi = await translateToVietnamese(text);
        lastTranslatedText = vi || lastTranslatedText;
        updateTranslateBox(text, lastTranslatedText);
        if (vi) setLastAction("Translated");
      } catch (error) {
        console.warn("[FB Reels] translate error", error);
        updateTranslateBox(text, lastTranslatedText, "Translate error");
        setLastAction("Translate error");
      }
    }, 450);
  }

  async function ensureMicAccess() {
    if (micStream) return true;
    try {
      micStream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: false,
      });
      // Keep stream alive for permission; recognition uses its own mic path
      return true;
    } catch (error) {
      console.warn("[FB Reels] mic denied", error);
      setLastAction("Mic denied");
      updateTranslateBox("", "", "Mic denied");
      return false;
    }
  }

  function stopTranslateAudio() {
    speechActive = false;
    speechStarting = false;

    if (speechRecognition) {
      try {
        speechRecognition.onend = null;
        speechRecognition.onerror = null;
        speechRecognition.onresult = null;
        speechRecognition.stop();
      } catch {}
      speechRecognition = null;
    }

    if (micStream) {
      micStream.getTracks().forEach((t) => t.stop());
      micStream = null;
    }

    if (translateBoxEl) {
      translateBoxEl.style.display = "none";
    }
  }

  async function startTranslateAudio() {
    if (speechActive || speechStarting) return;
    if (!isReelsPage()) return;

    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) {
      setLastAction("Speech API unsupported");
      updateTranslateBox("", "", "Speech API unsupported");
      return;
    }

    speechStarting = true;
    const ok = await ensureMicAccess();
    if (!ok) {
      speechStarting = false;
      await saveSettings({ translateAudio: false });
      return;
    }

    applyMuteToActiveVideo();

    speechRecognition = new Recognition();
    speechRecognition.continuous = true;
    speechRecognition.interimResults = true;
    speechRecognition.lang = "auto";
    // Some Chrome builds ignore "auto"; fallback handled on error
    try {
      speechRecognition.lang = navigator.language || "en-US";
    } catch {}

    speechRecognition.onresult = (event) => {
      let interim = "";
      let finalText = "";
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const chunk = event.results[i][0]?.transcript || "";
        if (event.results[i].isFinal) finalText += chunk;
        else interim += chunk;
      }
      if (finalText.trim()) {
        queueTranslate(finalText.trim());
      } else if (interim.trim()) {
        updateTranslateBox(interim.trim(), lastTranslatedText, "Listening...");
      }
    };

    speechRecognition.onerror = (event) => {
      console.warn("[FB Reels] speech error", event.error);
      if (event.error === "not-allowed") {
        setLastAction("Mic denied");
        stopTranslateAudio();
        saveSettings({ translateAudio: false });
        return;
      }
      setLastAction(`Speech: ${event.error || "error"}`);
    };

    speechRecognition.onend = () => {
      speechActive = false;
      // Chrome often stops continuous recognition; restart while enabled
      if (settings.translateAudio && isReelsPage()) {
        setTimeout(() => {
          if (settings.translateAudio) startTranslateAudio();
        }, 400);
      }
    };

    try {
      speechRecognition.start();
      speechActive = true;
      speechStarting = false;
      setLastAction("Listening (mic loopback)");
      updateTranslateBox(lastSpeechText, lastTranslatedText, "Listening...");
    } catch (error) {
      speechStarting = false;
      speechActive = false;
      console.warn("[FB Reels] speech start failed", error);
      setLastAction("Speech start failed");
    }
  }

  function syncTranslateAudio() {
    if (settings.translateAudio && isReelsPage()) {
      startTranslateAudio();
    } else {
      stopTranslateAudio();
    }
  }
})();
