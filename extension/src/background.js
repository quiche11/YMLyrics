import { resolveGeniusUrl, sanitizeTrack } from "./genius.js";

const LOOKUP_MESSAGE = "ymlyrics:lookup";
const TRIGGER_MESSAGE = "ymlyrics:trigger";
const YANDEX_MUSIC_HOME = "https://music.yandex.ru/";

async function openGenius(track) {
  const result = await resolveGeniusUrl(track);
  const tab = await chrome.tabs.create({ url: result.url, active: true });

  return {
    url: result.url,
    exact: result.exact,
    reason: result.reason,
    tabId: tab.id,
  };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== LOOKUP_MESSAGE) return false;

  const track = sanitizeTrack(message.track);
  if (!track.title) {
    sendResponse({ ok: false, error: "missing-track" });
    return false;
  }

  openGenius(track)
    .then((result) => sendResponse({ ok: true, ...result }))
    .catch((error) => {
      console.warn("[YMLyrics] Could not open Genius", error);
      sendResponse({ ok: false, error: "open-failed" });
    });

  return true;
});

chrome.action.onClicked.addListener(async (tab) => {
  if (tab?.id) {
    try {
      const response = await chrome.tabs.sendMessage(tab.id, { type: TRIGGER_MESSAGE });
      if (response?.handled) return;
    } catch {
      // The active tab is not a Yandex Music page with our content script.
    }
  }

  try {
    await chrome.tabs.create({ url: YANDEX_MUSIC_HOME, active: true });
  } catch (error) {
    console.warn("[YMLyrics] Could not open Yandex Music", error);
  }
});
