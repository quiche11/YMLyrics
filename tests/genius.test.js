import test from "node:test";
import assert from "node:assert/strict";
import {
  GENIUS_API_URL,
  GENIUS_RESULTS_PER_PAGE,
  buildArtistSearchUrl,
  buildGeniusArtistApiUrl,
  buildGeniusApiUrl,
  buildSearchQuery,
  buildSearchUrl,
  collectArtistCandidates,
  collectSongCandidates,
  findExactArtist,
  findExactMatch,
  normalizeForCompare,
  resolveGeniusArtistUrl,
  resolveGeniusUrl,
  safeGeniusUrl,
  sanitizeArtistName,
  sanitizeTrack,
} from "../extension/src/genius.js";

function song(id, title, artist, overrides = {}) {
  const url =
    overrides.url ??
    `https://genius.com/${encodeURIComponent(artist)}-${encodeURIComponent(title)}-lyrics`;
  return {
    _type: "song",
    id,
    title,
    title_with_featured: overrides.title_with_featured ?? title,
    artist_names: overrides.artist_names ?? artist,
    primary_artist: overrides.primary_artist ?? { name: artist },
    primary_artist_names: overrides.primary_artist_names ?? artist,
    url,
    ...overrides,
  };
}

function hit(result) {
  return { type: result._type, result };
}

function payloadWith(...sections) {
  return { response: { sections } };
}

function topHit(...results) {
  return { type: "top_hit", hits: results.map(hit) };
}

function songSection(...songs) {
  return { type: "song", hits: songs.map(hit) };
}

function artist(id, name, overrides = {}) {
  return {
    _type: "artist",
    id,
    name,
    url: overrides.url ?? `https://genius.com/artists/${encodeURIComponent(name)}`,
    ...overrides,
  };
}

function artistSection(...artists) {
  return { type: "artist", hits: artists.map(hit) };
}

function jsonResponse(payload, ok = true, status = 200) {
  return {
    ok,
    status,
    json: async () => payload,
  };
}

const creepPayload = payloadWith(
  topHit(
    {
      _type: "album",
      id: 166151,
      title: "Creep EP",
      name: "Creep EP",
      url: "https://genius.com/albums/Radiohead/Creep-ep",
    },
    song(109096, "Creep", "Radiohead", {
      url: "https://genius.com/Radiohead-creep-lyrics",
    }),
  ),
  songSection(
    song(109096, "Creep", "Radiohead", {
      url: "https://genius.com/Radiohead-creep-lyrics",
    }),
    song(8480964, "Creep (Acoustic)", "Radiohead"),
    song(8563326, "Creep", "Genius Deutsche Übersetzungen"),
  ),
  { type: "lyric", hits: [hit(song(1, "Creep", "Radiohead"))] },
);

const artist1337Payload = payloadWith(
  topHit(
    artist(501, "1337"),
    { _type: "user", id: 9001, name: "1337ex", url: "https://genius.com/1337ex" },
    song(109096, "Creep", "Radiohead"),
  ),
  artistSection(
    artist(501, "1337"),
    artist(502, "1337HORD13Z"),
    artist(503, "1337likes"),
    artist(501, "1337"),
  ),
  { type: "user", hits: [hit(artist(9002, "1337TOX"))] },
);

test("normalizes only presentation differences", () => {
  assert.equal(normalizeForCompare("  DON’T  Stop!! "), "dont stop");
  assert.equal(normalizeForCompare("Beyoncé"), "beyonce");
  assert.equal(normalizeForCompare("Song (ft. Guest)"), "song feat guest");
  assert.equal(normalizeForCompare("Song (Featuring Guest)"), "song feat guest");
  assert.equal(normalizeForCompare("Simon & Garfunkel"), "simon and garfunkel");
  assert.equal(normalizeForCompare("AC/DC"), "ac dc");
  assert.notEqual(normalizeForCompare("Song (Acoustic)"), normalizeForCompare("Song"));
  assert.notEqual(normalizeForCompare("Song (Remix)"), normalizeForCompare("Song"));
  assert.equal(normalizeForCompare(null), "");
});

test("picks the exact Radiohead song from the top hit and song sections", () => {
  const match = findExactMatch({ title: "Creep", artist: "Radiohead" }, creepPayload);
  assert.equal(match.id, 109096);
  assert.equal(match.url, "https://genius.com/Radiohead-creep-lyrics");
});

test("ignores lyric-text hits and albums, and skips covers with another artist", () => {
  const payload = payloadWith(
    topHit({
      _type: "album",
      id: 8,
      name: "Creep",
      primary_artist_names: "Radiohead",
      url: "https://genius.com/albums/Radiohead/Creep",
    }),
    {
      type: "lyric",
      hits: [hit(song(1, "Creep", "Radiohead"))],
    },
    songSection(
      song(2, "Creep", "Lena Hall"),
      song(3, "Creep", "Radiohead", {
        url: "https://genius.com/Radiohead-creep-acoustic-lyrics",
        title: "Creep (Acoustic)",
        title_with_featured: "Creep (Acoustic)",
      }),
    ),
  );

  assert.equal(findExactMatch({ title: "Creep", artist: "Radiohead" }, payload), null);
});

test("uses title_with_featured for a featured artist and accepts feat./ft./featuring", () => {
  const candidate = song(10, "Song", "Artist A", {
    title_with_featured: "Song (Ft. Artist B)",
    artist_names: "Artist A & Artist B",
  });
  const payload = payloadWith(songSection(candidate));

  for (const title of ["Song (feat. Artist B)", "Song (ft. Artist B)", "Song (Featuring Artist B)"]) {
    assert.equal(
      findExactMatch({ title, artist: "Artist A, Artist B" }, payload)?.id,
      10,
      title,
    );
  }
});

test("matches collaborative tracks when Yandex lists more artists than Genius", () => {
  const candidate = song(12, "Collaboration", "Artist A");
  const payload = payloadWith(songSection(candidate));

  assert.equal(
    findExactMatch({ title: "Collaboration", artist: "Artist A, Artist B" }, payload)?.id,
    12,
  );
  assert.equal(
    findExactMatch({ title: "Collaboration", artist: "Artist A feat. Artist B" }, payload)?.id,
    12,
  );
  assert.equal(
    findExactMatch({ title: "Collaboration", artist: "Artist B, Artist A" }, payload)?.id,
    12,
  );
});

test("requires the primary artist and keeps names with commas intact", () => {
  const candidate = song(20, "See You Again", "Tyler, The Creator");
  const payload = payloadWith(songSection(candidate));

  assert.equal(
    findExactMatch({ title: "See You Again", artist: "Tyler, The Creator" }, payload)?.id,
    20,
  );
  assert.equal(
    findExactMatch({ title: "See You Again", artist: "Wiz Khalifa" }, payload),
    null,
  );
});

test("does not treat a substring of an artist name as a match", () => {
  const payload = payloadWith(songSection(song(30, "Song", "ABBA")));

  assert.equal(findExactMatch({ title: "Song", artist: "A" }, payload), null);
  assert.equal(findExactMatch({ title: "Song", artist: "ABB" }, payload), null);
});

test("a version suffix in the Yandex title must also be present on Genius", () => {
  const acoustic = song(41, "Creep (Acoustic)", "Radiohead");
  const original = song(40, "Creep", "Radiohead");
  const payload = payloadWith(songSection(original, acoustic));

  assert.equal(
    findExactMatch({ title: "Creep (Acoustic)", artist: "Radiohead" }, payload)?.id,
    41,
  );
  assert.equal(
    findExactMatch({ title: "Creep (Live)", artist: "Radiohead" }, payload),
    null,
  );
});

test("deduplicates identical results and rejects non-Genius or insecure URLs", () => {
  const valid = song(50, "Song", "Artist", {
    url: "https://genius.com/Artist-song-lyrics",
  });
  const invalidUrls = [
    "http://genius.com/insecure-lyrics",
    "https://genius.com.evil.example/Artist-song-lyrics",
    "https://evilgenius.com/Artist-song-lyrics",
    "https://user:pass@genius.com/Artist-song-lyrics",
    "javascript:alert(1)",
  ];
  const unsafeSongs = invalidUrls.map((url, index) =>
    song(51 + index, "Song", "Artist", { url }),
  );
  const payload = payloadWith(topHit(valid), songSection(valid, ...unsafeSongs));

  const candidates = collectSongCandidates(payload);
  assert.deepEqual(
    candidates.map((item) => item.id),
    [50],
  );
  assert.equal(findExactMatch({ title: "Song", artist: "Artist" }, payload)?.id, 50);
  assert.equal(safeGeniusUrl("https://www.genius.com/ok"), "https://www.genius.com/ok");
  assert.equal(safeGeniusUrl("ftp://genius.com/file"), null);
});

test("falls back to search when there is no artist or no exact result", () => {
  const withoutArtist = findExactMatch({ title: "Creep", artist: "" }, creepPayload);
  const otherTitle = findExactMatch({ title: "Creep (Live)", artist: "Radiohead" }, creepPayload);
  const otherArtist = findExactMatch({ title: "Creep", artist: "Lena Hall" }, creepPayload);

  assert.equal(withoutArtist, null);
  assert.equal(otherTitle, null);
  assert.equal(otherArtist, null);
});

test("sanitizes fields, builds artist+title query, and encodes URLs safely", () => {
  const track = sanitizeTrack({
    title: "  Группа   крови\n",
    artist: " Кино\t ",
    extra: "ignored",
  });
  assert.deepEqual(track, { title: "Группа крови", artist: "Кино" });
  assert.equal(buildSearchQuery(track), "Кино Группа крови");

  const search = new URL(buildSearchUrl(track));
  assert.equal(search.origin + search.pathname, "https://genius.com/search");
  assert.equal(search.searchParams.get("q"), "Кино Группа крови");

  const api = new URL(buildGeniusApiUrl(track));
  const expectedApi = new URL(GENIUS_API_URL);
  assert.equal(api.origin + api.pathname, expectedApi.origin + expectedApi.pathname);
  assert.equal(api.searchParams.get("q"), "Кино Группа крови");
  assert.equal(api.searchParams.get("per_page"), "5");
  assert.ok(api.search.includes("%20"), "API query must encode spaces as %20");

  const long = sanitizeTrack({ title: "x".repeat(500), artist: "a".repeat(500) });
  assert.equal(Array.from(long.title).length, 180);
  assert.equal(Array.from(long.artist).length, 180);
  assert.equal(Array.from(buildSearchQuery(long)).length, 240);
});

test("requests at most five results because Genius rejects larger per_page values with HTTP 422", () => {
  const url = buildGeniusApiUrl({ title: "Creep", artist: "Radiohead" });

  assert.equal(
    url,
    "https://genius.com/api/search/multi?per_page=5&q=Radiohead%20Creep",
  );
  assert.equal(GENIUS_RESULTS_PER_PAGE, 5);
  const perPage = Number(new URL(url).searchParams.get("per_page"));
  assert.ok(perPage >= 1 && perPage <= 5);
});

test("resolveGeniusUrl returns a direct song URL on an exact API result", async () => {
  let calledWith;
  const result = await resolveGeniusUrl(
    { title: "Creep", artist: "Radiohead" },
    {
      fetchImpl: async (url, init) => {
        calledWith = { url, init };
        return jsonResponse(creepPayload);
      },
    },
  );

  assert.deepEqual(result, {
    url: "https://genius.com/Radiohead-creep-lyrics",
    exact: true,
    reason: "exact",
  });
  assert.equal(calledWith.url, buildGeniusApiUrl({ title: "Creep", artist: "Radiohead" }));
  assert.equal(calledWith.init.method, "GET");
  assert.equal(calledWith.init.credentials, "include");
  assert.equal(calledWith.init.cache, "no-store");
  assert.equal(calledWith.init.headers.Accept, "application/json");
});

test("resolveGeniusUrl falls back to search for a non-exact result", async () => {
  const result = await resolveGeniusUrl(
    { title: "Creep (Live)", artist: "Radiohead" },
    { fetchImpl: async () => jsonResponse(creepPayload) },
  );

  assert.equal(result.exact, false);
  assert.equal(result.reason, "no-exact-match");
  assert.equal(
    result.url,
    "https://genius.com/search?q=Radiohead+Creep+%28Live%29",
  );
});

test("resolveGeniusUrl never fails the click on HTTP, JSON or network errors", async () => {
  const track = { title: "Creep", artist: "Radiohead" };
  const expectedFallback = buildSearchUrl(track);

  const forbidden = await resolveGeniusUrl(track, {
    fetchImpl: async () => jsonResponse({}, false, 403),
  });
  assert.deepEqual(forbidden, {
    url: expectedFallback,
    exact: false,
    reason: "http-error",
  });

  const brokenJson = await resolveGeniusUrl(track, {
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError("Unexpected token <");
      },
    }),
  });
  assert.equal(brokenJson.exact, false);
  assert.equal(brokenJson.reason, "network-error");
  assert.equal(brokenJson.url, expectedFallback);

  const offline = await resolveGeniusUrl(track, {
    fetchImpl: async () => {
      throw new TypeError("Failed to fetch");
    },
  });
  assert.equal(offline.exact, false);
  assert.equal(offline.reason, "network-error");
  assert.equal(offline.url, expectedFallback);
});

test("resolveGeniusUrl aborts a hanging request and falls back", async () => {
  const track = { title: "Creep", artist: "Radiohead" };
  const started = Date.now();
  const result = await resolveGeniusUrl(track, {
    timeoutMs: 25,
    fetchImpl: (_url, { signal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => {
          reject(new DOMException("The operation was aborted", "AbortError"));
        });
      }),
  });

  assert.equal(result.exact, false);
  assert.equal(result.reason, "network-error");
  assert.equal(result.url, buildSearchUrl(track));
  assert.ok(Date.now() - started < 1000);
});

test("resolveGeniusUrl does not call the API without both title and artist", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return jsonResponse(creepPayload);
  };

  const noTitle = await resolveGeniusUrl({ title: "  ", artist: "Radiohead" }, { fetchImpl });
  const noArtist = await resolveGeniusUrl({ title: "Creep", artist: "" }, { fetchImpl });

  assert.equal(calls, 0);
  assert.equal(noTitle.reason, "missing-title");
  assert.equal(noArtist.reason, "missing-artist");
  assert.equal(noArtist.url, "https://genius.com/search?q=Creep");
});

test("collects only artist hits, deduplicates them, and finds an exact artist", () => {
  const candidates = collectArtistCandidates(artist1337Payload);
  assert.deepEqual(
    candidates.map((item) => item.id),
    [501, 502, 503],
  );

  const match = findExactArtist("  1337  ", artist1337Payload);
  assert.equal(match.id, 501);
  assert.equal(match.url, "https://genius.com/artists/1337");
  assert.equal(findExactArtist("1337HORD13Z", artist1337Payload)?.id, 502);
  assert.equal(findExactArtist("133", artist1337Payload), null);
  assert.equal(findExactArtist("1337ex", artist1337Payload), null);
});

test("artist matching normalizes case, punctuation and diacritics", () => {
  const payload = payloadWith(artistSection(artist(60, "Beyonce"), artist(61, "Rock and Roll")));

  assert.equal(findExactArtist("BEYONCÉ", payload)?.id, 60);
  assert.equal(findExactArtist("Rock & Roll", payload)?.id, 61);
  assert.equal(findExactArtist("Beyoncé (Live)", payload), null);
});

test("artist matching skips candidates with unsafe URLs", () => {
  const payload = payloadWith(
    artistSection(
      artist(70, "Artist", { url: "http://genius.com/artists/Artist" }),
      artist(71, "Artist", { url: "https://genius.com.evil.example/artists/Artist" }),
    ),
  );
  assert.deepEqual(collectArtistCandidates(payload), []);
  assert.equal(findExactArtist("Artist", payload), null);
});

test("builds artist search and API URLs with the shared five-result limit", () => {
  assert.equal(sanitizeArtistName("  Кино  "), "Кино");
  assert.equal(sanitizeArtistName(null), "");

  const search = new URL(buildArtistSearchUrl("Кино"));
  assert.equal(search.origin + search.pathname, "https://genius.com/search");
  assert.equal(search.searchParams.get("q"), "Кино");

  const api = new URL(buildGeniusArtistApiUrl("Tyler The Creator"));
  assert.equal(api.origin + api.pathname, "https://genius.com/api/search/multi");
  assert.equal(api.searchParams.get("q"), "Tyler The Creator");
  assert.equal(api.searchParams.get("per_page"), "5");
  assert.ok(api.search.includes("Tyler%20The%20Creator"));
});

test("resolveGeniusArtistUrl returns a direct artist page on an exact result", async () => {
  let calledWith;
  const result = await resolveGeniusArtistUrl("1337", {
    fetchImpl: async (url, init) => {
      calledWith = { url, init };
      return jsonResponse(artist1337Payload);
    },
  });

  assert.deepEqual(result, {
    url: "https://genius.com/artists/1337",
    exact: true,
    reason: "exact",
  });
  assert.equal(calledWith.url, buildGeniusArtistApiUrl("1337"));
  assert.equal(calledWith.init.method, "GET");
  assert.equal(calledWith.init.credentials, "include");
  assert.equal(calledWith.init.cache, "no-store");
  assert.equal(calledWith.init.headers.Accept, "application/json");
});

test("resolveGeniusArtistUrl falls back to artist search for missing or non-exact artists", async () => {
  const expected = "https://genius.com/search?q=Unknown+Artist+404";
  const noMatch = await resolveGeniusArtistUrl("Unknown Artist 404", {
    fetchImpl: async () => jsonResponse(artist1337Payload),
  });
  assert.deepEqual(noMatch, {
    url: expected,
    exact: false,
    reason: "no-exact-match",
  });

  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return jsonResponse(artist1337Payload);
  };
  const empty = await resolveGeniusArtistUrl("   ", { fetchImpl });
  assert.equal(empty.exact, false);
  assert.equal(empty.reason, "missing-artist");
  assert.equal(empty.url, "https://genius.com/search");
  assert.equal(calls, 0);
});

test("resolveGeniusArtistUrl falls back on HTTP, JSON and network errors", async () => {
  const name = "1337";
  const expected = buildArtistSearchUrl(name);

  const forbidden = await resolveGeniusArtistUrl(name, {
    fetchImpl: async () => jsonResponse({}, false, 403),
  });
  assert.deepEqual(forbidden, {
    url: expected,
    exact: false,
    reason: "http-error",
  });

  const offline = await resolveGeniusArtistUrl(name, {
    fetchImpl: async () => {
      throw new TypeError("Failed to fetch");
    },
  });
  assert.equal(offline.exact, false);
  assert.equal(offline.reason, "network-error");
  assert.equal(offline.url, expected);
});
