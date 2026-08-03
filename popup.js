const DEFAULT_SETTINGS = {
  enabled: true,
  skipAds: true,
  muted: false,
  humanDelay: true,
  translateAudio: false,
  maxDurationSec: 60,
};

const enabledToggle = document.getElementById("enabledToggle");
const skipAdsToggle = document.getElementById("skipAdsToggle");
const soundToggle = document.getElementById("soundToggle");
const humanDelayToggle = document.getElementById("humanDelayToggle");
const translateAudioToggle = document.getElementById("translateAudioToggle");
const maxDurationInput = document.getElementById("maxDurationInput");
const statusText = document.getElementById("statusText");
const toggleLabel = document.getElementById("toggleLabel");
const soundLabel = document.getElementById("soundLabel");
const durationHint = document.getElementById("durationHint");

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

function render(settings) {
  enabledToggle.checked = settings.enabled;
  skipAdsToggle.checked = settings.skipAds;
  soundToggle.checked = !settings.muted;
  humanDelayToggle.checked = settings.humanDelay;
  translateAudioToggle.checked = settings.translateAudio;
  maxDurationInput.value = String(settings.maxDurationSec);
  toggleLabel.textContent = settings.enabled ? "On" : "Off";
  soundLabel.textContent = settings.muted ? "Sound off" : "Sound on";
  durationHint.textContent = `Skip reels that are ${settings.maxDurationSec}s or longer.`;
  statusText.textContent = settings.enabled
    ? "Auto is running on Facebook Reels/Search."
    : "Auto is off. You can watch manually.";
}

async function getFacebookTabs() {
  return chrome.tabs.query({
    url: ["*://*.facebook.com/*", "*://facebook.com/*"],
  });
}

async function syncFacebookTabs(settings) {
  const tabs = await getFacebookTabs();

  await Promise.all(
    tabs.map(async (tab) => {
      if (!tab.id) return;

      try {
        await chrome.tabs.sendMessage(tab.id, {
          type: "SET_SETTINGS",
          settings,
        });
      } catch {
        try {
          await chrome.scripting.insertCSS({
            target: { tabId: tab.id },
            files: ["overlay.css"],
          });
          await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            files: ["content.js"],
          });
          await chrome.tabs.sendMessage(tab.id, {
            type: "SET_SETTINGS",
            settings,
          });
        } catch (error) {
          console.warn("[FB Reels] sync failed for tab", tab.id, error);
        }
      }
    })
  );
}

async function saveAndSync(partial) {
  const current = normalizeSettings(
    await chrome.storage.local.get(DEFAULT_SETTINGS)
  );
  const next = normalizeSettings({ ...current, ...partial });
  await chrome.storage.local.set(next);
  render(next);
  await syncFacebookTabs(next);
  return next;
}

chrome.storage.local.get(DEFAULT_SETTINGS, async (data) => {
  const settings = normalizeSettings(data);
  render(settings);
  await syncFacebookTabs(settings);
});

enabledToggle.addEventListener("change", async () => {
  await saveAndSync({ enabled: enabledToggle.checked });
});

skipAdsToggle.addEventListener("change", async () => {
  await saveAndSync({ skipAds: skipAdsToggle.checked });
});

soundToggle.addEventListener("change", async () => {
  await saveAndSync({ muted: !soundToggle.checked });
});

humanDelayToggle.addEventListener("change", async () => {
  await saveAndSync({ humanDelay: humanDelayToggle.checked });
});

translateAudioToggle.addEventListener("change", async () => {
  await saveAndSync({ translateAudio: translateAudioToggle.checked });
});

maxDurationInput.addEventListener("change", async () => {
  await saveAndSync({ maxDurationSec: Number(maxDurationInput.value) });
});
