import {
  resolveGeniusArtistUrl,
  resolveGeniusUrl,
  sanitizeArtistName,
  sanitizeTrack,
} from "./genius.js";
import { fetchGeniusSongMetadata } from "./genius-page.js";
import {
  buildArtistIndex,
  buildSongIndex,
  initializeUserStorage,
  loadBuiltinMappings,
  readUserData,
  resolveArtistWithMappings,
  resolveTrackWithMappings,
} from "./mapping.js";

const LOOKUP_MESSAGE = "ymlyrics:lookup";
const ARTIST_LOOKUP_MESSAGE = "ymlyrics:lookup-artist";
const METADATA_MESSAGE = "ymlyrics:genius-metadata";

async function getMappingIndexes() {
  const [builtin, stored] = await Promise.all([
    loadBuiltinMappings(),
    readUserData(),
  ]);

  return {
    artistIndex: buildArtistIndex(stored.artists, builtin.artists),
    songIndex: buildSongIndex(stored.songs, builtin.songs),
  };
}

async function openResolvedTab(result) {
  const tab = await chrome.tabs.create({ url: result.url, active: true });

  return {
    url: result.url,
    exact: result.exact,
    reason: result.reason,
    source: result.source,
    tabId: tab.id,
  };
}

async function openGenius(track) {
  let indexes;
  try {
    indexes = await getMappingIndexes();
  } catch (error) {
    console.warn("[YMLyrics] Could not read mapping database; using search", error);
    indexes = { artistIndex: new Map(), songIndex: new Map() };
  }

  const result = await resolveTrackWithMappings(track, {
    artistIndex: indexes.artistIndex,
    songIndex: indexes.songIndex,
    resolveTrack: resolveGeniusUrl,
  });
  return openResolvedTab(result);
}

async function openGeniusArtist(artist) {
  let artistIndex = new Map();
  try {
    artistIndex = (await getMappingIndexes()).artistIndex;
  } catch (error) {
    console.warn("[YMLyrics] Could not read artist mappings; using Genius search", error);
  }

  const result = await resolveArtistWithMappings(artist, {
    artistIndex,
    resolveArtist: resolveGeniusArtistUrl,
  });
  return openResolvedTab(result);
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === LOOKUP_MESSAGE) {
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
  }

  if (message?.type === ARTIST_LOOKUP_MESSAGE) {
    const artist = sanitizeArtistName(message.artist);
    if (!artist) {
      sendResponse({ ok: false, error: "missing-artist" });
      return false;
    }

    openGeniusArtist(artist)
      .then((result) => sendResponse({ ok: true, ...result }))
      .catch((error) => {
        console.warn("[YMLyrics] Could not open Genius artist", error);
        sendResponse({ ok: false, error: "open-failed" });
      });

    return true;
  }

  if (message?.type === METADATA_MESSAGE) {
    const url = typeof message.url === "string" ? message.url.trim() : "";
    if (!url || url.length > 2048) {
      sendResponse({ ok: false, error: "invalid-url" });
      return false;
    }

    fetchGeniusSongMetadata(url)
      .then((result) => sendResponse(result))
      .catch((error) => {
        console.warn("[YMLyrics] Could not read Genius page metadata", error);
        sendResponse({ ok: false, error: "network-error" });
      });

    return true;
  }

  return false;
});

chrome.runtime.onInstalled.addListener(() => {
  initializeUserStorage().catch((error) => {
    console.warn("[YMLyrics] Could not initialize user storage", error);
  });
});
