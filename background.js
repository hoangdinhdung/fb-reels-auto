const DEFAULT_SETTINGS = {
  enabled: true,
  skipAds: true,
  muted: false,
  humanDelay: true,
  translateAudio: false,
  maxDurationSec: 60,
};

function normalizeSettings(raw = {}) {
  const maxDurationSec = Number(raw.maxDurationSec);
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
  };
}

async function getFacebookTabs() {
  return chrome.tabs.query({
    url: ["*://*.facebook.com/*", "*://facebook.com/*"],
  });
}

async function injectContentScript(tabId) {
  await chrome.scripting.insertCSS({
    target: { tabId },
    files: ["overlay.css"],
  });
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["content.js"],
  });
}

async function sendSettings(tabId, settings) {
  return chrome.tabs.sendMessage(tabId, {
    type: "SET_SETTINGS",
    settings,
  });
}

async function syncFacebookTabs(settings) {
  const tabs = await getFacebookTabs();

  await Promise.all(
    tabs.map(async (tab) => {
      if (!tab.id) return;

      try {
        await sendSettings(tab.id, settings);
      } catch {
        try {
          await injectContentScript(tab.id);
          await sendSettings(tab.id, settings);
        } catch (error) {
          console.warn("[FB Reels] sync failed for tab", tab.id, error);
        }
      }
    })
  );
}

async function syncFromStorage() {
  const data = await chrome.storage.local.get(DEFAULT_SETTINGS);
  await syncFacebookTabs(normalizeSettings(data));
}

chrome.runtime.onInstalled.addListener(syncFromStorage);
chrome.runtime.onStartup.addListener(syncFromStorage);
