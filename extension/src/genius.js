export const GENIUS_ORIGIN = "https://genius.com";
export const GENIUS_API_PATH = "/api/search/multi";
export const GENIUS_API_URL = `${GENIUS_ORIGIN}${GENIUS_API_PATH}`;
export const GENIUS_RESULTS_PER_PAGE = 5;

const MAX_QUERY_LENGTH = 240;
const MAX_FIELD_LENGTH = 180;
const REQUEST_TIMEOUT_MS = 6500;
const SEARCH_SECTIONS = new Set(["top_hit", "song"]);
const ARTIST_BOUNDARY =
  /\s*(?:,|;|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\bx\b|×)\s*/iu;

function clip(value, maxLength) {
  return Array.from(value).slice(0, maxLength).join("");
}

function cleanSpaces(value) {
  return String(value ?? "")
    .replace(/\s+/gu, " ")
    .trim();
}

/**
 * Normalization is deliberately limited to presentation differences: case,
 * diacritics, punctuation, whitespace and the spelling of "feat.".
 * Remix, live, acoustic and other version suffixes remain significant.
 */
export function normalizeForCompare(value) {
  if (typeof value !== "string") return "";

  return value
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/&/gu, " and ")
    .replace(/['’`´ʼ]/gu, "")
    .replace(/\b(?:feat|ft|featuring)\b\.?/giu, " feat ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function splitArtistList(artist) {
  return String(artist ?? "")
    .replace(/&/gu, " and ")
    .replace(/['’`´ʼ]/gu, "")
    .split(ARTIST_BOUNDARY)
    .map(normalizeForCompare)
    .filter(Boolean);
}

function artistMatches(trackArtist, song) {
  const trackFull = normalizeForCompare(trackArtist);
  if (!trackFull) return false;

  const candidateNames = [
    song.artist_names,
    song.primary_artist_names,
    song.primary_artist?.name,
    ...(Array.isArray(song.primary_artists)
      ? song.primary_artists.map((artist) => artist?.name)
      : []),
  ].filter((name) => typeof name === "string" && name.trim());

  const candidateFullNames = candidateNames.map(normalizeForCompare);
  if (candidateFullNames.includes(trackFull)) return true;

  const primaryFull = normalizeForCompare(song.primary_artist?.name);
  const trackParts = splitArtistList(trackArtist);
  const candidateArtistText = cleanSpaces(song.artist_names);
  const candidateParts = splitArtistList(candidateArtistText);

  if (!primaryFull && !candidateParts.length) return false;

  // Yandex lists collaborators as separate artists; Genius has one primary
  // artist plus featured artists. Compare the explicit artist lists without
  // using loose substring matching (so "A" never matches "ABBA").
  if (trackParts.length > 1 && primaryFull && trackParts.includes(primaryFull)) {
    return true;
  }

  if (candidateParts.length > 1) {
    if (trackParts.length > 1 && candidateParts.every((part) => trackParts.includes(part))) {
      return true;
    }
    if (candidateParts.includes(trackFull)) return true;
  }

  if (trackParts.length > 1 && candidateParts.length === 1) {
    return trackParts.includes(candidateParts[0]);
  }

  return false;
}

function isSongHit(sectionType, hit) {
  return (
    SEARCH_SECTIONS.has(sectionType) &&
    hit?.type === "song" &&
    hit?.result &&
    hit.result._type === "song"
  );
}

export function collectSongCandidates(payload) {
  const sections = payload?.response?.sections;
  if (!Array.isArray(sections)) return [];

  const candidates = [];
  const seen = new Set();

  for (const section of sections) {
    if (!section || !SEARCH_SECTIONS.has(section.type) || !Array.isArray(section.hits)) {
      continue;
    }

    for (const hit of section.hits) {
      if (!isSongHit(section.type, hit)) continue;

      const song = hit.result;
      if (typeof song.title !== "string" || !song.title.trim()) continue;

      const id = song.id ?? song.url;
      if (id != null) {
        if (seen.has(id)) continue;
        seen.add(id);
      }

      if (safeGeniusUrl(song.url)) candidates.push(song);
    }
  }

  return candidates;
}

export function safeGeniusUrl(value) {
  if (typeof value !== "string") return null;

  try {
    const url = new URL(value);
    const isGenius =
      url.hostname === "genius.com" || url.hostname.endsWith(".genius.com");
    if (url.protocol !== "https:" || !isGenius) return null;
    if (url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

export function findExactMatch(track, payload) {
  if (!track?.title || !track?.artist) return null;

  const wantedTitles = new Set(
    [track.title].map(normalizeForCompare).filter(Boolean),
  );
  if (!wantedTitles.size) return null;

  for (const song of collectSongCandidates(payload)) {
    const candidateTitles = [song.title, song.title_with_featured]
      .map(normalizeForCompare)
      .filter(Boolean);

    if (!candidateTitles.some((title) => wantedTitles.has(title))) continue;
    if (!artistMatches(track.artist, song)) continue;

    const url = safeGeniusUrl(song.url);
    if (url) return { ...song, url };
  }

  return null;
}

export function sanitizeTrack(input) {
  return {
    title: clip(cleanSpaces(input?.title), MAX_FIELD_LENGTH),
    artist: clip(cleanSpaces(input?.artist), MAX_FIELD_LENGTH),
  };
}

export function buildSearchQuery(track) {
  const clean = sanitizeTrack(track);
  const query = [clean.artist, clean.title].filter(Boolean).join(" ");
  return clip(cleanSpaces(query), MAX_QUERY_LENGTH);
}

export function buildSearchUrl(track) {
  const query = buildSearchQuery(track);
  const url = new URL("/search", GENIUS_ORIGIN);
  if (query) url.searchParams.set("q", query);
  return url.href;
}

export function buildGeniusApiUrl(track) {
  // Genius' internal multi-search accepts per_page only from 1 to 5. Larger
  // values return HTTP 422 ("Invalid per_page param"), so ask for the maximum.
  const query = encodeURIComponent(buildSearchQuery(track));
  return `${GENIUS_API_URL}?per_page=${GENIUS_RESULTS_PER_PAGE}&q=${query}`;
}

/**
 * Search Genius for an exact title + artist match. Any uncertainty, network
 * error or non-2xx response resolves to the regular Genius search page.
 */
export async function resolveGeniusUrl(
  track,
  { fetchImpl = globalThis.fetch, timeoutMs = REQUEST_TIMEOUT_MS } = {},
) {
  const clean = sanitizeTrack(track);
  const fallback = buildSearchUrl(clean);

  if (!clean.title) {
    return { url: fallback, exact: false, reason: "missing-title" };
  }
  if (!clean.artist) {
    return { url: fallback, exact: false, reason: "missing-artist" };
  }
  if (typeof fetchImpl !== "function") {
    return { url: fallback, exact: false, reason: "network-error" };
  }

  let timer;
  try {
    const controller = new AbortController();
    timer = setTimeout(() => controller.abort(), timeoutMs);
    const response = await fetchImpl(buildGeniusApiUrl(clean), {
      method: "GET",
      headers: { Accept: "application/json" },
      credentials: "include",
      cache: "no-store",
      signal: controller.signal,
    });

    if (!response.ok) {
      return { url: fallback, exact: false, reason: "http-error" };
    }

    const payload = await response.json();
    const match = findExactMatch(clean, payload);
    if (match) {
      return { url: match.url, exact: true, reason: "exact" };
    }
    return { url: fallback, exact: false, reason: "no-exact-match" };
  } catch {
    return { url: fallback, exact: false, reason: "network-error" };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
