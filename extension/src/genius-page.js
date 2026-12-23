import { safeGeniusUrl } from "./genius.js";

const JSON_LD_PATTERN =
  /<script\b[^>]*\btype\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
const REQUEST_TIMEOUT_MS = 8000;

function cleanName(value) {
  return String(value ?? "")
    .replace(/\s+/gu, " ")
    .trim();
}

function hasMusicRecordingType(value) {
  const types = Array.isArray(value?.["@type"]) ? value["@type"] : [value?.["@type"]];
  return types.includes("MusicRecording");
}

function flattenJsonLd(value, output = []) {
  if (Array.isArray(value)) {
    for (const item of value) flattenJsonLd(item, output);
  } else if (value && typeof value === "object") {
    output.push(value);
    if (value["@graph"]) flattenJsonLd(value["@graph"], output);
  }
  return output;
}

function canonicalParts(value) {
  const href = safeGeniusUrl(value);
  if (!href) return null;

  try {
    const url = new URL(href);
    return {
      href,
      host: url.hostname.toLowerCase().replace(/^www\./u, ""),
      path: decodeURIComponent(url.pathname).replace(/\/+$/u, "").toLowerCase(),
    };
  } catch {
    return null;
  }
}

function artistNamesFromJsonLd(byArtist) {
  const source = Array.isArray(byArtist) ? byArtist : [byArtist];
  const names = [];

  for (const item of source) {
    const name = cleanName(typeof item === "string" ? item : item?.name);
    if (name && !names.includes(name)) names.push(name);
  }

  return names;
}

/**
 * Extracts song metadata only from unambiguous schema.org MusicRecording
 * data whose canonical URL matches the requested Genius page. If the page is
 * not a song page or the data is missing, returns null instead of guessing
 * from the URL slug.
 */
export function extractGeniusSongMetadata(html, requestedUrl) {
  const expected = canonicalParts(cleanName(requestedUrl));
  if (!expected || typeof html !== "string") return null;

  for (const match of html.matchAll(JSON_LD_PATTERN)) {
    let parsed;
    try {
      parsed = JSON.parse(match[1].trim());
    } catch {
      continue;
    }

    for (const item of flattenJsonLd(parsed)) {
      if (!hasMusicRecordingType(item)) continue;

      const title = cleanName(item.name);
      const artists = artistNamesFromJsonLd(item.byArtist);
      const canonical = canonicalParts(typeof item.url === "string" ? item.url : "");
      if (!title || !artists.length || !canonical) continue;
      if (canonical.host !== expected.host || canonical.path !== expected.path) continue;

      return {
        title,
        artist: artists.join(", "),
        geniusUrl: canonical.href,
      };
    }
  }

  return null;
}

/**
 * Fetches a Genius page and extracts MusicRecording metadata. Any HTTP,
 * network, timeout or parsing problem is reported as { ok: false } so the
 * popup can leave the manual fields available.
 */
export async function fetchGeniusSongMetadata(
  rawUrl,
  { fetchImpl = globalThis.fetch, timeoutMs = REQUEST_TIMEOUT_MS } = {},
) {
  const url = safeGeniusUrl(cleanName(rawUrl));
  if (!url) return { ok: false, error: "invalid-url" };
  if (typeof fetchImpl !== "function") return { ok: false, error: "network-error" };

  let timer;
  try {
    const controller = new AbortController();
    timer = setTimeout(() => controller.abort(), timeoutMs);
    const response = await fetchImpl(url, {
      method: "GET",
      headers: { Accept: "text/html,application/xhtml+xml" },
      credentials: "include",
      cache: "no-store",
      redirect: "follow",
      signal: controller.signal,
    });

    if (!response.ok) {
      return { ok: false, error: "http-error", status: response.status };
    }

    const html = await response.text();
    const metadata = extractGeniusSongMetadata(html, url);
    if (!metadata) return { ok: false, error: "metadata-not-found" };
    return { ok: true, metadata };
  } catch (error) {
    return {
      ok: false,
      error: error?.name === "AbortError" ? "timeout" : "network-error",
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
