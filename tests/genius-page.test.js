import test from "node:test";
import assert from "node:assert/strict";
import {
  extractGeniusSongMetadata,
  fetchGeniusSongMetadata,
} from "../extension/src/genius-page.js";

function pageWithJsonLd(value) {
  return `<!doctype html><html><head><script type="application/ld+json">${JSON.stringify(value)}</script></head><body></body></html>`;
}

const creepRecording = {
  "@context": "http://schema.org",
  "@type": "MusicRecording",
  name: "Creep",
  url: "https://genius.com/Radiohead-creep-lyrics",
  byArtist: [{ "@type": "MusicGroup", name: "Radiohead" }],
};

test("extracts title, artist and canonical URL from MusicRecording JSON-LD", () => {
  const html = pageWithJsonLd(creepRecording);
  assert.deepEqual(
    extractGeniusSongMetadata(html, "https://genius.com/Radiohead-creep-lyrics"),
    {
      title: "Creep",
      artist: "Radiohead",
      geniusUrl: "https://genius.com/Radiohead-creep-lyrics",
    },
  );
});

test("joins multiple credited artists and preserves Unicode names", () => {
  const recording = {
    "@type": ["MusicRecording"],
    name: "  Группа   крови (Blood Type) ",
    url: "https://genius.com/Kino-blood-type-lyrics",
    byArtist: [
      { "@type": "MusicGroup", name: "КИНО (KINO)" },
      { "@type": "Person", name: "Виктор Цой" },
      { "@type": "Person", name: "КИНО (KINO)" },
    ],
  };
  const metadata = extractGeniusSongMetadata(
    pageWithJsonLd(recording),
    "https://genius.com/Kino-blood-type-lyrics",
  );
  assert.equal(metadata.title, "Группа крови (Blood Type)");
  assert.equal(metadata.artist, "КИНО (KINO), Виктор Цой");
});

test("finds MusicRecording inside @graph, arrays and ignores malformed JSON-LD blocks", () => {
  const html = `
    <script type="application/ld+json">{ not json }</script>
    <script type="application/ld+json">{"@type":"WebPage","name":"Creep"}</script>
    <script type='application/ld+json'>${JSON.stringify({
      "@graph": [{ "@type": "WebPage", name: "Radiohead" }, { "@type": "MusicRecording", name: "Creep", url: "https://genius.com/Radiohead-creep-lyrics", byArtist: { name: "Radiohead" } }],
    })}</script>
  `;
  const metadata = extractGeniusSongMetadata(html, "https://genius.com/Radiohead-creep-lyrics");
  assert.equal(metadata.title, "Creep");
  assert.equal(metadata.artist, "Radiohead");
});

test("accepts www/trailing slash variants but requires the canonical URL to match the requested page", () => {
  const html = pageWithJsonLd(creepRecording);
  assert.equal(
    extractGeniusSongMetadata(html, "https://www.genius.com/Radiohead-creep-lyrics/?utm_source=test")?.geniusUrl,
    "https://genius.com/Radiohead-creep-lyrics",
  );
  assert.equal(
    extractGeniusSongMetadata(html, "https://genius.com/Radiohead-creep-acoustic-lyrics"),
    null,
  );
  assert.equal(
    extractGeniusSongMetadata(html, "https://genius.com.evil.example/Radiohead-creep-lyrics"),
    null,
  );
});

test("returns null instead of guessing when the page is not an unambiguous song page", () => {
  assert.equal(extractGeniusSongMetadata("", "https://genius.com/Radiohead-creep-lyrics"), null);
  assert.equal(
    extractGeniusSongMetadata(
      pageWithJsonLd({ "@type": "MusicGroup", name: "Radiohead", url: "https://genius.com/artists/Radiohead" }),
      "https://genius.com/artists/Radiohead",
    ),
    null,
  );
  assert.equal(
    extractGeniusSongMetadata(
      pageWithJsonLd({ ...creepRecording, byArtist: [] }),
      "https://genius.com/Radiohead-creep-lyrics",
    ),
    null,
  );
  assert.equal(
    extractGeniusSongMetadata(pageWithJsonLd({ ...creepRecording, name: "   " }), "https://genius.com/Radiohead-creep-lyrics"),
    null,
  );
  assert.equal(
    extractGeniusSongMetadata(pageWithJsonLd({ ...creepRecording, url: "https://evil.example/Radiohead-creep-lyrics" }), "https://genius.com/Radiohead-creep-lyrics"),
    null,
  );
  assert.equal(
    extractGeniusSongMetadata(pageWithJsonLd({ ...creepRecording, url: "http://genius.com/Radiohead-creep-lyrics" }), "https://genius.com/Radiohead-creep-lyrics"),
    null,
  );
});

test("fetchGeniusSongMetadata fetches a validated URL and returns extracted metadata", async () => {
  const html = pageWithJsonLd(creepRecording);
  let request;
  const result = await fetchGeniusSongMetadata(" https://genius.com/Radiohead-creep-lyrics ", {
    fetchImpl: async (url, init) => {
      request = { url, init };
      return { ok: true, status: 200, text: async () => html };
    },
  });

  assert.deepEqual(result, {
    ok: true,
    metadata: {
      title: "Creep",
      artist: "Radiohead",
      geniusUrl: "https://genius.com/Radiohead-creep-lyrics",
    },
  });
  assert.equal(request.url, "https://genius.com/Radiohead-creep-lyrics");
  assert.equal(request.init.method, "GET");
  assert.equal(request.init.credentials, "include");
  assert.equal(request.init.cache, "no-store");
  assert.equal(request.init.headers.Accept.includes("text/html"), true);
  assert.ok(request.init.signal);
});

test("fetchGeniusSongMetadata handles invalid URLs, HTTP errors, missing metadata and network errors", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return { ok: true, status: 200, text: async () => pageWithJsonLd(creepRecording) };
  };

  assert.deepEqual(await fetchGeniusSongMetadata("http://genius.com/Radiohead-creep-lyrics", { fetchImpl }), {
    ok: false,
    error: "invalid-url",
  });
  assert.deepEqual(await fetchGeniusSongMetadata("https://genius.com.evil.example/song", { fetchImpl }), {
    ok: false,
    error: "invalid-url",
  });
  assert.equal(calls, 0);

  assert.deepEqual(
    await fetchGeniusSongMetadata("https://genius.com/Radiohead-creep-lyrics", {
      fetchImpl: async () => ({ ok: false, status: 403, text: async () => "challenge" }),
    }),
    { ok: false, error: "http-error", status: 403 },
  );

  assert.deepEqual(
    await fetchGeniusSongMetadata("https://genius.com/Radiohead-creep-lyrics", {
      fetchImpl: async () => ({ ok: true, status: 200, text: async () => "<html>no metadata</html>" }),
    }),
    { ok: false, error: "metadata-not-found" },
  );

  assert.deepEqual(
    await fetchGeniusSongMetadata("https://genius.com/Radiohead-creep-lyrics", {
      fetchImpl: async () => {
        throw new TypeError("offline");
      },
    }),
    { ok: false, error: "network-error" },
  );
});

test("fetchGeniusSongMetadata aborts a hanging request and reports a timeout", async () => {
  const started = Date.now();
  const result = await fetchGeniusSongMetadata("https://genius.com/Radiohead-creep-lyrics", {
    timeoutMs: 25,
    fetchImpl: (_url, { signal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => {
          reject(new DOMException("The operation was aborted", "AbortError"));
        });
      }),
  });

  assert.deepEqual(result, { ok: false, error: "timeout" });
  assert.ok(Date.now() - started < 1000);
});
