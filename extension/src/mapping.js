import {
  resolveGeniusArtistUrl,
  resolveGeniusUrl,
  safeGeniusUrl,
  sanitizeArtistName,
  sanitizeTrack,
} from "./genius.js";

export const SCHEMA_VERSION = 1;

export const STORAGE_KEYS = Object.freeze({
  schema: "ymlyrics_schema_version",
  artists: "ymlyrics_user_artists_v1",
  songs: "ymlyrics_user_songs_v1",
});

export const BUILTIN_PATHS = Object.freeze({
  artists: "data/artists.json",
  songs: "data/songs.json",
});

export const MAX_NAME_LENGTH = 300;
export const MAX_URL_LENGTH = 2048;

const ARTIST_SPLIT =
  /\s*(?:,|;|\bfeat\b\.?|\bft\b\.?|\bfeaturing\b|\bx\b|×)\s*/giu;

let builtinCache = null;

export class MappingValidationError extends Error {
  constructor(errors, message = "Invalid mapping") {
    super(message);
    this.name = "MappingValidationError";
    this.errors = errors;
  }
}

export function cleanField(value) {
  return String(value ?? "")
    .normalize("NFC")
    .replace(/\s+/gu, " ")
    .trim();
}

/**
 * Key normalization for database lookups. It deliberately ignores only
 * presentation differences and never transliterates or drops version words.
 */
export function normalizeLookupText(value) {
  return cleanField(value)
    .toLowerCase()
    .replace(/ё/gu, "е")
    .replace(/[’‘`´]/gu, "'")
    .replace(/[‐‑‒–—―−]/gu, "-");
}

export function normalizeArtistKey(value) {
  return normalizeLookupText(value);
}

export function normalizeTitleKey(value) {
  return normalizeLookupText(value);
}

export function normalizeSongLookupKey(artist, title) {
  return `${normalizeArtistKey(artist)}|${normalizeTitleKey(title)}`;
}

export function normalizeSongRecordKey(rawKey) {
  const text = String(rawKey ?? "");
  const separator = text.indexOf("|");
  if (separator === -1) return normalizeLookupText(text);
  return `${normalizeArtistKey(text.slice(0, separator))}|${normalizeTitleKey(
    text.slice(separator + 1),
  )}`;
}

function validateRequiredText(value, field, errors, maxLength = MAX_NAME_LENGTH) {
  if (!value) {
    errors[field] = "required";
  } else if (Array.from(value).length > maxLength) {
    errors[field] = "tooLong";
  }
}

function validateGeniusUrl(rawValue, field, errors) {
  if (!rawValue) {
    errors[field] = "required";
    return null;
  }
  if (rawValue.length > MAX_URL_LENGTH) {
    errors[field] = "tooLong";
    return null;
  }
  const url = safeGeniusUrl(rawValue);
  if (!url) {
    errors[field] = "invalidUrl";
    return null;
  }
  return url;
}

export function validateArtistInput(input) {
  const yandexName = cleanField(input?.yandexName);
  const geniusName = cleanField(input?.geniusName);
  const rawUrl = cleanField(input?.geniusUrl);
  const errors = {};

  validateRequiredText(yandexName, "yandexName", errors);
  validateRequiredText(geniusName, "geniusName", errors);
  const geniusUrl = validateGeniusUrl(rawUrl, "geniusUrl", errors);

  return {
    ok: Object.keys(errors).length === 0,
    errors,
    value: { yandexName, geniusName, geniusUrl: geniusUrl ?? rawUrl },
  };
}

export function validateSongInput(input) {
  const yandexTitle = cleanField(input?.yandexTitle);
  const yandexArtist = cleanField(input?.yandexArtist);
  const geniusTitle = cleanField(input?.geniusTitle);
  const geniusArtist = cleanField(input?.geniusArtist);
  const rawUrl = cleanField(input?.geniusUrl);
  const errors = {};

  validateRequiredText(yandexTitle, "yandexTitle", errors);
  validateRequiredText(yandexArtist, "yandexArtist", errors);
  validateRequiredText(geniusTitle, "geniusTitle", errors);
  validateRequiredText(geniusArtist, "geniusArtist", errors);
  const geniusUrl = validateGeniusUrl(rawUrl, "geniusUrl", errors);

  return {
    ok: Object.keys(errors).length === 0,
    errors,
    value: {
      yandexTitle,
      yandexArtist,
      geniusTitle,
      geniusArtist,
      geniusUrl: geniusUrl ?? rawUrl,
    },
  };
}

function validatedArtist(input) {
  const result = validateArtistInput(input);
  if (!result.ok) throw new MappingValidationError(result.errors);
  return result.value;
}

function validatedSong(input) {
  const result = validateSongInput(input);
  if (!result.ok) throw new MappingValidationError(result.errors);
  return result.value;
}

export function parseBuiltinArtists(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  const entries = [];

  for (const [rawKey, value] of Object.entries(raw)) {
    const yandexName = cleanField(rawKey);
    const key = normalizeArtistKey(rawKey);
    const geniusName = cleanField(value?.geniusName);
    const geniusUrl = safeGeniusUrl(cleanField(value?.geniusUrl));
    if (!key || !geniusName || !geniusUrl) continue;

    entries.push({
      id: `builtin:artist:${key}`,
      source: "builtin",
      key,
      yandexName,
      geniusName,
      geniusUrl,
    });
  }

  return entries;
}

export function parseBuiltinSongs(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  const entries = [];

  for (const [rawKey, value] of Object.entries(raw)) {
    const separator = rawKey.indexOf("|");
    if (separator <= 0) continue;

    const yandexArtist = cleanField(rawKey.slice(0, separator));
    const yandexTitle = cleanField(rawKey.slice(separator + 1));
    const key = normalizeSongLookupKey(yandexArtist, yandexTitle);
    if (!yandexArtist || !yandexTitle || !key) continue;

    const geniusTitle = cleanField(value?.geniusTitle);
    const geniusArtist = cleanField(value?.geniusArtist);
    const geniusUrl = safeGeniusUrl(cleanField(value?.geniusUrl));
    if (!geniusTitle || !geniusArtist || !geniusUrl) continue;

    entries.push({
      id: `builtin:song:${key}`,
      source: "builtin",
      key,
      yandexTitle,
      yandexArtist,
      geniusTitle,
      geniusArtist,
      geniusUrl,
    });
  }

  return entries;
}

export async function loadBuiltinMappings(options) {
  const useCache = options === undefined;
  if (useCache && builtinCache) return builtinCache;

  const fetchImpl = options?.fetchImpl ?? globalThis.fetch;
  const getUrl = options?.getUrl ?? ((path) => chrome.runtime.getURL(path));

  async function loadJson(path) {
    try {
      const response = await fetchImpl(getUrl(path), { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.json();
    } catch (error) {
      console.warn(`[YMLyrics] Could not load built-in data: ${path}`, error);
      return {};
    }
  }

  const promise = Promise.all([
    loadJson(BUILTIN_PATHS.artists),
    loadJson(BUILTIN_PATHS.songs),
  ]).then(([artists, songs]) => ({
    artists: parseBuiltinArtists(artists),
    songs: parseBuiltinSongs(songs),
  }));

  if (useCache) builtinCache = promise;
  return promise;
}

export async function readUserData(storage = chrome.storage.local) {
  const data = await storage.get([STORAGE_KEYS.artists, STORAGE_KEYS.songs]);
  return {
    artists: Array.isArray(data[STORAGE_KEYS.artists]) ? data[STORAGE_KEYS.artists] : [],
    songs: Array.isArray(data[STORAGE_KEYS.songs]) ? data[STORAGE_KEYS.songs] : [],
  };
}

/**
 * Creates the initial user-data keys only when they are missing. Existing
 * records are never rewritten, so both extension updates and browser restarts
 * keep the user's mappings intact.
 */
export async function initializeUserStorage(storage = chrome.storage.local) {
  const data = await storage.get([
    STORAGE_KEYS.schema,
    STORAGE_KEYS.artists,
    STORAGE_KEYS.songs,
  ]);
  const updates = {};

  if (data[STORAGE_KEYS.schema] === undefined) updates[STORAGE_KEYS.schema] = SCHEMA_VERSION;
  if (data[STORAGE_KEYS.artists] === undefined) updates[STORAGE_KEYS.artists] = [];
  if (data[STORAGE_KEYS.songs] === undefined) updates[STORAGE_KEYS.songs] = [];

  if (Object.keys(updates).length) await storage.set(updates);
}

function newId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `id-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function nowIso() {
  return new Date().toISOString();
}

function duplicateError() {
  return new MappingValidationError({ form: "duplicate" });
}

function notFoundError() {
  return new MappingValidationError({ form: "notFound" });
}

export async function addUserArtist(input, storage = chrome.storage.local) {
  const value = validatedArtist(input);
  const current = (await readUserData(storage)).artists;
  const key = normalizeArtistKey(value.yandexName);
  if (current.some((record) => normalizeArtistKey(record.yandexName) === key)) {
    throw duplicateError();
  }

  const now = nowIso();
  const record = { id: newId(), ...value, createdAt: now, updatedAt: now };
  await storage.set({ [STORAGE_KEYS.artists]: [...current, record] });
  return record;
}

export async function updateUserArtist(id, input, storage = chrome.storage.local) {
  const value = validatedArtist(input);
  const current = (await readUserData(storage)).artists;
  const index = current.findIndex((record) => record.id === id);
  if (index === -1) throw notFoundError();

  const key = normalizeArtistKey(value.yandexName);
  if (
    current.some(
      (record, recordIndex) =>
        recordIndex !== index && normalizeArtistKey(record.yandexName) === key,
    )
  ) {
    throw duplicateError();
  }

  const updated = {
    ...current[index],
    ...value,
    id: current[index].id,
    createdAt: current[index].createdAt ?? current[index].updatedAt ?? nowIso(),
    updatedAt: nowIso(),
  };
  const next = current.map((record, recordIndex) => (recordIndex === index ? updated : record));
  await storage.set({ [STORAGE_KEYS.artists]: next });
  return updated;
}

export async function deleteUserArtist(id, storage = chrome.storage.local) {
  const current = (await readUserData(storage)).artists;
  if (!current.some((record) => record.id === id)) throw notFoundError();
  await storage.set({
    [STORAGE_KEYS.artists]: current.filter((record) => record.id !== id),
  });
}

export async function addUserSong(input, storage = chrome.storage.local) {
  const value = validatedSong(input);
  const current = (await readUserData(storage)).songs;
  const key = normalizeSongLookupKey(value.yandexArtist, value.yandexTitle);
  if (
    current.some(
      (record) => normalizeSongLookupKey(record.yandexArtist, record.yandexTitle) === key,
    )
  ) {
    throw duplicateError();
  }

  const now = nowIso();
  const record = { id: newId(), ...value, createdAt: now, updatedAt: now };
  await storage.set({ [STORAGE_KEYS.songs]: [...current, record] });
  return record;
}

export async function updateUserSong(id, input, storage = chrome.storage.local) {
  const value = validatedSong(input);
  const current = (await readUserData(storage)).songs;
  const index = current.findIndex((record) => record.id === id);
  if (index === -1) throw notFoundError();

  const key = normalizeSongLookupKey(value.yandexArtist, value.yandexTitle);
  if (
    current.some(
      (record, recordIndex) =>
        recordIndex !== index &&
        normalizeSongLookupKey(record.yandexArtist, record.yandexTitle) === key,
    )
  ) {
    throw duplicateError();
  }

  const updated = {
    ...current[index],
    ...value,
    id: current[index].id,
    createdAt: current[index].createdAt ?? current[index].updatedAt ?? nowIso(),
    updatedAt: nowIso(),
  };
  const next = current.map((record, recordIndex) => (recordIndex === index ? updated : record));
  await storage.set({ [STORAGE_KEYS.songs]: next });
  return updated;
}

export async function deleteUserSong(id, storage = chrome.storage.local) {
  const current = (await readUserData(storage)).songs;
  if (!current.some((record) => record.id === id)) throw notFoundError();
  await storage.set({
    [STORAGE_KEYS.songs]: current.filter((record) => record.id !== id),
  });
}

export function buildArtistIndex(userArtists = [], builtinArtists = []) {
  const index = new Map();

  for (const entry of builtinArtists) {
    const key = normalizeArtistKey(entry?.key ?? entry?.yandexName);
    const geniusName = cleanField(entry?.geniusName);
    const geniusUrl = safeGeniusUrl(cleanField(entry?.geniusUrl));
    if (!key || !geniusName || !geniusUrl) continue;

    index.set(key, {
      ...entry,
      id: entry.id ?? `builtin:artist:${key}`,
      source: "builtin",
      key,
      yandexName: cleanField(entry.yandexName ?? entry.key),
      geniusName,
      geniusUrl,
    });
  }

  for (const record of userArtists) {
    if (!record || typeof record !== "object") continue;
    const key = normalizeArtistKey(record.yandexName);
    const geniusName = cleanField(record.geniusName);
    const geniusUrl = safeGeniusUrl(cleanField(record.geniusUrl));
    if (!key || !record.id || !geniusName || !geniusUrl) continue;

    index.set(key, {
      ...record,
      source: "user",
      key,
      yandexName: cleanField(record.yandexName),
      geniusName,
      geniusUrl,
    });
  }

  return index;
}

export function buildSongIndex(userSongs = [], builtinSongs = []) {
  const index = new Map();

  for (const entry of builtinSongs) {
    if (!entry || typeof entry !== "object") continue;
    const key = entry.key
      ? normalizeSongRecordKey(entry.key)
      : normalizeSongLookupKey(entry.yandexArtist, entry.yandexTitle);
    const separator = key.indexOf("|");
    const rawKey =
      typeof entry.key === "string"
        ? entry.key
        : `${entry.yandexArtist ?? ""}|${entry.yandexTitle ?? ""}`;
    const rawSeparator = rawKey.indexOf("|");
    const geniusTitle = cleanField(entry.geniusTitle);
    const geniusArtist = cleanField(entry.geniusArtist);
    const geniusUrl = safeGeniusUrl(cleanField(entry.geniusUrl));
    if (separator <= 0 || separator === key.length - 1 || !geniusTitle || !geniusArtist || !geniusUrl) {
      continue;
    }

    index.set(key, {
      ...entry,
      id: entry.id ?? `builtin:song:${key}`,
      source: "builtin",
      key,
      yandexArtist: cleanField(
        entry.yandexArtist ?? (rawSeparator >= 0 ? rawKey.slice(0, rawSeparator) : ""),
      ),
      yandexTitle: cleanField(
        entry.yandexTitle ?? (rawSeparator >= 0 ? rawKey.slice(rawSeparator + 1) : ""),
      ),
      geniusTitle,
      geniusArtist,
      geniusUrl,
    });
  }

  for (const record of userSongs) {
    if (!record || typeof record !== "object") continue;
    const key = normalizeSongLookupKey(record.yandexArtist, record.yandexTitle);
    const geniusTitle = cleanField(record.geniusTitle);
    const geniusArtist = cleanField(record.geniusArtist);
    const geniusUrl = safeGeniusUrl(cleanField(record.geniusUrl));
    if (
      !record.id ||
      key.startsWith("|") ||
      key.endsWith("|") ||
      !geniusTitle ||
      !geniusArtist ||
      !geniusUrl
    ) {
      continue;
    }

    index.set(key, {
      ...record,
      source: "user",
      key,
      yandexTitle: cleanField(record.yandexTitle),
      yandexArtist: cleanField(record.yandexArtist),
      geniusTitle,
      geniusArtist,
      geniusUrl,
    });
  }

  return index;
}

function sortEffective(entries, compareNames) {
  return entries.sort((left, right) => {
    if (left.source !== right.source) return left.source === "user" ? -1 : 1;
    return compareNames(left, right);
  });
}

export function buildEffectiveArtists(userArtists = [], builtinArtists = []) {
  return sortEffective(
    Array.from(buildArtistIndex(userArtists, builtinArtists).values()),
    (left, right) =>
      left.yandexName.localeCompare(right.yandexName, "ru", { sensitivity: "base" }),
  );
}

export function buildEffectiveSongs(userSongs = [], builtinSongs = []) {
  return sortEffective(Array.from(buildSongIndex(userSongs, builtinSongs).values()), (left, right) => {
    const byTitle = left.yandexTitle.localeCompare(right.yandexTitle, "ru", {
      sensitivity: "base",
    });
    return byTitle !== 0
      ? byTitle
      : left.yandexArtist.localeCompare(right.yandexArtist, "ru", { sensitivity: "base" });
  });
}

export function findSongMapping(yandexArtist, yandexTitle, songIndex) {
  return songIndex.get(normalizeSongLookupKey(yandexArtist, yandexTitle)) ?? null;
}

export function findArtistMapping(yandexArtist, artistIndex) {
  return artistIndex.get(normalizeArtistKey(yandexArtist)) ?? null;
}

/**
 * A full artist-string mapping wins. If a collaboration has no mapping for
 * the whole string, each explicitly separated artist is checked individually
 * and mapped names are substituted before the regular Genius search.
 */
export function applyArtistMappings(artistName, artistIndex) {
  const original = cleanField(artistName);
  if (!original || !artistIndex?.size) {
    return { artist: original, changed: false, applied: [] };
  }

  const direct = artistIndex.get(normalizeArtistKey(original));
  if (direct) {
    return {
      artist: direct.geniusName,
      changed: direct.geniusName !== original,
      applied: [{ from: original, to: direct.geniusName }],
    };
  }

  const parts = original
    .split(ARTIST_SPLIT)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length <= 1) return { artist: original, changed: false, applied: [] };

  const applied = [];
  const mappedParts = parts.map((part) => {
    const mapping = artistIndex.get(normalizeArtistKey(part));
    if (!mapping) return part;
    applied.push({ from: part, to: mapping.geniusName });
    return mapping.geniusName;
  });

  return applied.length
    ? { artist: mappedParts.join(", "), changed: true, applied }
    : { artist: original, changed: false, applied: [] };
}

export async function resolveTrackWithMappings(
  track,
  {
    artistIndex = new Map(),
    songIndex = new Map(),
    resolveTrack = resolveGeniusUrl,
  } = {},
) {
  const clean = sanitizeTrack(track);
  const songMapping = findSongMapping(clean.artist, clean.title, songIndex);
  if (songMapping && safeGeniusUrl(songMapping.geniusUrl)) {
    return {
      url: songMapping.geniusUrl,
      exact: true,
      reason: "song-mapping",
      source: songMapping.source,
    };
  }

  const mappedArtist = applyArtistMappings(clean.artist, artistIndex);
  const result = await resolveTrack({
    title: clean.title,
    artist: mappedArtist.artist,
  });

  return {
    ...result,
    source: mappedArtist.applied.length ? "artist-mapping" : "algorithm",
    appliedArtistMappings: mappedArtist.applied,
  };
}

export async function resolveArtistWithMappings(
  artistName,
  {
    artistIndex = new Map(),
    resolveArtist = resolveGeniusArtistUrl,
  } = {},
) {
  const clean = sanitizeArtistName(artistName);
  const mapping = findArtistMapping(clean, artistIndex);
  if (mapping && safeGeniusUrl(mapping.geniusUrl)) {
    return {
      url: mapping.geniusUrl,
      exact: true,
      reason: "artist-mapping",
      source: mapping.source,
    };
  }

  const result = await resolveArtist(clean);
  return { ...result, source: "algorithm" };
}
