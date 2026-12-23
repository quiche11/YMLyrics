import test from "node:test";
import assert from "node:assert/strict";
import {
  MappingValidationError,
  STORAGE_KEYS,
  addUserArtist,
  addUserSong,
  applyArtistMappings,
  buildArtistIndex,
  buildEffectiveArtists,
  buildEffectiveSongs,
  buildSongIndex,
  deleteUserArtist,
  deleteUserSong,
  findArtistMapping,
  findSongMapping,
  initializeUserStorage,
  loadBuiltinMappings,
  normalizeArtistKey,
  normalizeLookupText,
  normalizeSongLookupKey,
  parseBuiltinArtists,
  parseBuiltinSongs,
  readUserData,
  resolveArtistWithMappings,
  resolveTrackWithMappings,
  updateUserArtist,
  updateUserSong,
  validateArtistInput,
  validateSongInput,
} from "../extension/src/mapping.js";

function createStorage(initial = {}) {
  let data = structuredClone(initial);
  return {
    async get(keys) {
      const requested = Array.isArray(keys) ? keys : [keys];
      const result = {};
      for (const key of requested) {
        if (Object.hasOwn(data, key)) result[key] = structuredClone(data[key]);
      }
      return result;
    },
    async set(values) {
      for (const [key, value] of Object.entries(values)) {
        data[key] = structuredClone(value);
      }
    },
    dump() {
      return structuredClone(data);
    },
  };
}

const validArtist = {
  yandexName: "рёбра.mp3",
  geniusName: "Mp3-rebramp3",
  geniusUrl: "https://genius.com/artists/Mp3-rebramp3",
};

const validSong = {
  yandexTitle: "Название песни",
  yandexArtist: "рёбра.mp3",
  geniusTitle: "Alternative Song Title",
  geniusArtist: "Mp3-rebramp3",
  geniusUrl: "https://genius.com/Mp3-rebramp3-alternative-song-title-lyrics",
};

test("normalizes case, extra spaces, ё/е, quotes and dash variants without dropping versions", () => {
  assert.equal(normalizeLookupText("  РЁБРА.MP3  "), "ребра.mp3");
  assert.equal(normalizeLookupText("Кино   —   Группа   крови"), "кино - группа крови");
  assert.equal(normalizeLookupText("Кино - Группа крови"), normalizeLookupText("Кино   —   Группа   крови"));
  assert.equal(normalizeLookupText("Don’t Stop"), normalizeLookupText("Don't Stop"));
  assert.equal(normalizeArtistKey("  RÉBBA  "), "rébba");
  assert.equal(normalizeSongLookupKey("  Кино ", " Группа   Крови "), "кино|группа крови");
  assert.notEqual(
    normalizeSongLookupKey("Кино", "Группа крови"),
    normalizeSongLookupKey("Кино", "Группа крови (Live)"),
  );
  assert.notEqual(
    normalizeSongLookupKey("Кино", "Группа крови"),
    normalizeSongLookupKey("Кино", "Группа крови (Acoustic)"),
  );
});

test("validates artist input and only accepts HTTPS Genius domains", () => {
  assert.equal(validateArtistInput(validArtist).ok, true);

  const empty = validateArtistInput({});
  assert.equal(empty.ok, false);
  assert.deepEqual(empty.errors, {
    yandexName: "required",
    geniusName: "required",
    geniusUrl: "required",
  });

  for (const badUrl of [
    "http://genius.com/artists/Someone",
    "https://genius.com.evil.example/artists/Someone",
    "https://evilgenius.com/artists/Someone",
    "javascript:alert(1)",
    "not a url",
  ]) {
    const result = validateArtistInput({ ...validArtist, geniusUrl: badUrl });
    assert.equal(result.ok, false, badUrl);
    assert.equal(result.errors.geniusUrl, "invalidUrl", badUrl);
  }

  assert.equal(
    validateArtistInput({ ...validArtist, yandexName: "x".repeat(301) }).errors.yandexName,
    "tooLong",
  );
  const raw = validateArtistInput({ ...validArtist, yandexName: "  рёбра.mp3  " });
  assert.equal(raw.value.yandexName, "рёбра.mp3");
});

test("validates all song fields and trims stored names", () => {
  const result = validateSongInput({
    ...validSong,
    yandexTitle: "  Название   песни  ",
    geniusArtist: "  Mp3-rebramp3  ",
  });
  assert.equal(result.ok, true);
  assert.equal(result.value.yandexTitle, "Название песни");
  assert.equal(result.value.geniusArtist, "Mp3-rebramp3");

  const empty = validateSongInput({});
  assert.deepEqual(empty.errors, {
    yandexTitle: "required",
    yandexArtist: "required",
    geniusTitle: "required",
    geniusArtist: "required",
    geniusUrl: "required",
  });

  const badUrl = validateSongInput({ ...validSong, geniusUrl: "http://genius.com/x" });
  assert.equal(badUrl.errors.geniusUrl, "invalidUrl");
});

test("parses valid built-in artists and songs and skips malformed entries", () => {
  const artists = parseBuiltinArtists({
    "рёбра.mp3": validArtist,
    "  Кино  ": { geniusName: "КИНО (KINO)", geniusUrl: "https://genius.com/artists/Kino" },
    "Unsafe": { geniusName: "Bad", geniusUrl: "http://genius.com/artists/Bad" },
    "NoName": { geniusUrl: "https://genius.com/artists/NoName" },
  });
  assert.deepEqual(
    artists.map((entry) => [entry.key, entry.yandexName, entry.geniusName]),
    [
      ["ребра.mp3", "рёбра.mp3", "Mp3-rebramp3"],
      ["кино", "Кино", "КИНО (KINO)"],
    ],
  );
  assert.equal(artists[0].source, "builtin");
  assert.equal(artists[0].id, "builtin:artist:ребра.mp3");

  const songs = parseBuiltinSongs({
    "Кино|Группа крови": {
      geniusTitle: "Группа крови (Blood Type)",
      geniusArtist: "КИНО (KINO)",
      geniusUrl: "https://genius.com/Kino-blood-type-lyrics",
    },
    "без разделителя": validSong,
    "Кино|Битая ссылка": { ...validSong, geniusUrl: "https://evil.example/song" },
    "Кино|Без исполнителя": { ...validSong, geniusArtist: "" },
  });
  assert.equal(songs.length, 1);
  assert.equal(songs[0].key, "кино|группа крови");
  assert.equal(songs[0].yandexTitle, "Группа крови");
  assert.equal(songs[0].source, "builtin");
  assert.equal(songs[0].geniusUrl, "https://genius.com/Kino-blood-type-lyrics");

  assert.deepEqual(parseBuiltinArtists(null), []);
  assert.deepEqual(parseBuiltinArtists([]), []);
  assert.deepEqual(parseBuiltinSongs("nope"), []);
});

test("loads built-in mappings through an injected fetch implementation", async () => {
  const requested = [];
  const builtin = await loadBuiltinMappings({
    getUrl: (path) => `chrome-extension://test/${path}`,
    fetchImpl: async (url) => {
      requested.push(url);
      return {
        ok: true,
        json: async () =>
          url.endsWith("artists.json") ? { "рёбра.mp3": validArtist } : { "Кино|Группа крови": {
            geniusTitle: "Группа крови (Blood Type)",
            geniusArtist: "КИНО (KINO)",
            geniusUrl: "https://genius.com/Kino-blood-type-lyrics",
          } },
      };
    },
  });

  assert.deepEqual(requested, [
    "chrome-extension://test/data/artists.json",
    "chrome-extension://test/data/songs.json",
  ]);
  assert.equal(builtin.artists.length, 1);
  assert.equal(builtin.songs.length, 1);
});

test("initializes missing storage keys without overwriting existing user data", async () => {
  const empty = createStorage();
  await initializeUserStorage(empty);
  assert.equal(empty.dump()[STORAGE_KEYS.schema], 1);
  assert.deepEqual(empty.dump()[STORAGE_KEYS.artists], []);
  assert.deepEqual(empty.dump()[STORAGE_KEYS.songs], []);

  const storedArtist = { id: "a1", ...validArtist, createdAt: "t", updatedAt: "t" };
  const existing = createStorage({
    [STORAGE_KEYS.schema]: 1,
    [STORAGE_KEYS.artists]: [storedArtist],
  });
  await initializeUserStorage(existing);
  assert.deepEqual(existing.dump()[STORAGE_KEYS.artists], [storedArtist]);
  assert.deepEqual(existing.dump()[STORAGE_KEYS.songs], []);
});

test("adds, edits and deletes artists, rejecting duplicate normalized keys", async () => {
  const storage = createStorage();
  const created = await addUserArtist(validArtist, storage);
  assert.ok(created.id);
  assert.ok(created.createdAt);
  assert.equal(created.updatedAt, created.createdAt);
  assert.deepEqual((await readUserData(storage)).artists, [created]);

  await assert.rejects(
    addUserArtist({ ...validArtist, yandexName: "  РЁБРА.mp3  " }, storage),
    (error) => error instanceof MappingValidationError && error.errors.form === "duplicate",
  );

  const updated = await updateUserArtist(
    created.id,
    { ...validArtist, yandexName: "  Рёбра   new ", geniusName: "New Genius" },
    storage,
  );
  assert.equal(updated.id, created.id);
  assert.equal(updated.createdAt, created.createdAt);
  assert.equal(updated.yandexName, "Рёбра new");
  assert.equal(updated.geniusName, "New Genius");
  assert.equal((await readUserData(storage)).artists.length, 1);

  const second = await addUserArtist({ ...validArtist, yandexName: "Другой артист" }, storage);
  await assert.rejects(
    updateUserArtist(second.id, { ...validArtist, yandexName: "рёбра new" }, storage),
    (error) => error instanceof MappingValidationError && error.errors.form === "duplicate",
  );

  await deleteUserArtist(created.id, storage);
  assert.deepEqual((await readUserData(storage)).artists.map((item) => item.id), [second.id]);
  await assert.rejects(
    deleteUserArtist("missing", storage),
    (error) => error instanceof MappingValidationError && error.errors.form === "notFound",
  );
});

test("keeps song mappings independent by artist and title and supports editing/deleting", async () => {
  const storage = createStorage();
  const first = await addUserSong(validSong, storage);
  await assert.rejects(
    addUserSong({ ...validSong, yandexArtist: "  РЁБРА.MP3 ", yandexTitle: "название   песни" }, storage),
    (error) => error instanceof MappingValidationError && error.errors.form === "duplicate",
  );

  const sameTitleOtherArtist = await addUserSong(
    { ...validSong, yandexArtist: "Другой исполнитель" },
    storage,
  );
  assert.notEqual(sameTitleOtherArtist.id, first.id);

  const sameArtistOtherVersion = await addUserSong(
    { ...validSong, yandexTitle: "Название песни (Live)" },
    storage,
  );
  assert.notEqual(sameArtistOtherVersion.id, first.id);
  assert.equal((await readUserData(storage)).songs.length, 3);

  const updated = await updateUserSong(
    first.id,
    { ...validSong, geniusTitle: "Corrected Genius Title", geniusArtist: "Corrected Artist" },
    storage,
  );
  assert.equal(updated.geniusTitle, "Corrected Genius Title");
  assert.equal(updated.geniusArtist, "Corrected Artist");
  assert.equal(updated.id, first.id);

  await deleteUserSong(sameTitleOtherArtist.id, storage);
  const ids = (await readUserData(storage)).songs.map((item) => item.id);
  assert.deepEqual(ids, [first.id, sameArtistOtherVersion.id]);
  assert.equal((await readUserData(storage)).artists.length, 0);
});

test("simulates a browser restart and extension update without losing user records", async () => {
  const shared = {};
  const beforeRestart = createStorage(shared);
  const artist = await addUserArtist(validArtist, beforeRestart);
  const song = await addUserSong(validSong, beforeRestart);
  Object.assign(shared, beforeRestart.dump());

  const afterRestart = createStorage(shared);
  await initializeUserStorage(afterRestart);
  assert.deepEqual((await readUserData(afterRestart)).artists, [artist]);
  assert.deepEqual((await readUserData(afterRestart)).songs, [song]);

  // Built-in data may change with an extension update; user keys stay untouched.
  const updatedBuiltins = parseBuiltinArtists({
    "рёбра.mp3": validArtist,
    "Новый артист": { geniusName: "New", geniusUrl: "https://genius.com/artists/New" },
  });
  assert.equal(updatedBuiltins.length, 2);
  assert.deepEqual((await readUserData(afterRestart)).artists, [artist]);
  assert.deepEqual((await readUserData(afterRestart)).songs, [song]);
});

test("user mappings override built-ins; effective lists show user entries first", () => {
  const builtinArtists = parseBuiltinArtists({
    "рёбра.mp3": validArtist,
    "Кино": { geniusName: "КИНО (KINO)", geniusUrl: "https://genius.com/artists/Kino" },
  });
  const userArtists = [
    { id: "u1", ...validArtist, yandexName: "Рёбра.MP3", geniusName: "My Genius", geniusUrl: "https://genius.com/artists/My-genius", createdAt: "t", updatedAt: "t" },
    { id: "u2", ...validArtist, yandexName: "Яблоко", geniusName: "Yabloko", geniusUrl: "https://genius.com/artists/Yabloko", createdAt: "t", updatedAt: "t" },
  ];
  const artistIndex = buildArtistIndex(userArtists, builtinArtists);
  assert.equal(artistIndex.size, 3);
  assert.equal(findArtistMapping("  РЁБРА.mp3 ", artistIndex).geniusName, "My Genius");
  assert.equal(findArtistMapping("РЕБРА.MP3", artistIndex).source, "user");
  assert.equal(findArtistMapping("Кино", artistIndex).source, "builtin");
  assert.equal(findArtistMapping("неизвестный", artistIndex), null);

  const effective = buildEffectiveArtists(userArtists, builtinArtists);
  assert.deepEqual(effective.map((entry) => entry.source), ["user", "user", "builtin"]);
  assert.ok(effective.findIndex((entry) => entry.yandexName === "Яблоко") >= 0);
  assert.equal(effective.some((entry) => entry.source === "builtin" && entry.key === "ребра.mp3"), false);
});

test("song mappings override built-ins and use artist+title keys to avoid title collisions", () => {
  const builtinSongs = parseBuiltinSongs({
    "Кино|Группа крови": {
      geniusTitle: "Группа крови (Blood Type)",
      geniusArtist: "КИНО (KINO)",
      geniusUrl: "https://genius.com/Kino-blood-type-lyrics",
    },
  });
  const userSongs = [
    { id: "s1", ...validSong, yandexTitle: "Группа крови", yandexArtist: "Кино", geniusTitle: "My version", geniusArtist: "My artist", geniusUrl: "https://genius.com/custom-blood-type-lyrics", createdAt: "t", updatedAt: "t" },
    { id: "s2", ...validSong, yandexTitle: "Группа крови", yandexArtist: "Другая группа", geniusUrl: "https://genius.com/other-band-lyrics", createdAt: "t", updatedAt: "t" },
  ];

  const songIndex = buildSongIndex(userSongs, builtinSongs);
  assert.equal(songIndex.size, 2);
  assert.equal(findSongMapping("  КИНО ", "группа   крови", songIndex).geniusUrl, "https://genius.com/custom-blood-type-lyrics");
  assert.equal(findSongMapping("кино", "группа крови", songIndex).source, "user");
  assert.equal(findSongMapping("другая группа", "группа крови", songIndex).geniusUrl, "https://genius.com/other-band-lyrics");
  assert.equal(findSongMapping("кино", "группа крови (live)", songIndex), null);

  const effective = buildEffectiveSongs(userSongs, builtinSongs);
  assert.equal(effective.length, 2);
  assert.equal(effective.filter((entry) => entry.yandexTitle === "Группа крови").length, 2);
  assert.equal(effective.some((entry) => entry.source === "builtin"), false);
});

test("substitutes mapped artists for full artist strings and collaborations", () => {
  const index = buildArtistIndex(
    [
      { id: "u1", ...validArtist, yandexName: "рёбра.mp3", geniusName: "Mp3-rebramp3", geniusUrl: "https://genius.com/artists/Mp3-rebramp3" },
      { id: "u2", ...validArtist, yandexName: "Locura", geniusName: "Locura Genius", geniusUrl: "https://genius.com/artists/Locura" },
      { id: "u3", ...validArtist, yandexName: "A & B", geniusName: "A and B Genius", geniusUrl: "https://genius.com/artists/A-and-B" },
    ],
    [],
  );

  assert.deepEqual(applyArtistMappings("  РЁБРА.mps ", index), {
    artist: "РЁБРА.mps",
    changed: false,
    applied: [],
  });
  assert.equal(applyArtistMappings("рёбра.mp3", index).artist, "Mp3-rebramp3");
  assert.equal(applyArtistMappings("A & B", index).artist, "A and B Genius");

  const oneMapped = applyArtistMappings("рёбра.mp3, Locura", index);
  assert.equal(oneMapped.artist, "Mp3-rebramp3, Locura Genius");
  assert.equal(oneMapped.changed, true);
  assert.equal(oneMapped.applied.length, 2);

  const partial = applyArtistMappings("рёбра.mp3 feat. Unknown", index);
  assert.equal(partial.artist, "Mp3-rebramp3, Unknown");
  assert.deepEqual(partial.applied, [{ from: "рёбра.mp3", to: "Mp3-rebramp3" }]);
});

test("track lookup priority is specific song mapping → artist mapping → regular algorithm", async () => {
  const calls = [];
  const resolveTrack = async (track) => {
    calls.push(track);
    return { url: `https://genius.com/search?q=${encodeURIComponent(`${track.artist} ${track.title}`)}`, exact: false, reason: "no-exact-match" };
  };

  const userSong = { id: "s1", ...validSong, createdAt: "t", updatedAt: "t" };
  const builtinSong = parseBuiltinSongs({
    "Кино|Группа крови": {
      geniusTitle: "Группа крови (Blood Type)",
      geniusArtist: "КИНО (KINO)",
      geniusUrl: "https://genius.com/Kino-blood-type-lyrics",
    },
  })[0];
  const builtinArtist = parseBuiltinArtists({ "Кино": { geniusName: "КИНО (KINO)", geniusUrl: "https://genius.com/artists/Kino" } })[0];
  const userArtist = { id: "a1", ...validArtist, createdAt: "t", updatedAt: "t" };

  const songIndex = buildSongIndex([userSong], [builtinSong]);
  const artistIndex = buildArtistIndex([userArtist], [builtinArtist]);

  const direct = await resolveTrackWithMappings(
    { title: "название песни", artist: "РЁБРА.MP3" },
    { songIndex, artistIndex, resolveTrack },
  );
  assert.deepEqual(direct, {
    url: validSong.geniusUrl,
    exact: true,
    reason: "song-mapping",
    source: "user",
  });
  assert.equal(calls.length, 0);

  const builtinSongWinsOverUserArtist = await resolveTrackWithMappings(
    { title: "Группа крови", artist: "Кино" },
    { songIndex, artistIndex, resolveTrack },
  );
  assert.equal(builtinSongWinsOverUserArtist.url, "https://genius.com/Kino-blood-type-lyrics");
  assert.equal(builtinSongWinsOverUserArtist.source, "builtin");
  assert.equal(calls.length, 0);

  const artistMapped = await resolveTrackWithMappings(
    { title: "Some Song", artist: "рёбра.mp3" },
    { songIndex, artistIndex, resolveTrack },
  );
  assert.equal(calls.at(-1).artist, "Mp3-rebramp3");
  assert.equal(calls.at(-1).title, "Some Song");
  assert.equal(artistMapped.source, "artist-mapping");
  assert.equal(artistMapped.exact, false);

  const collabMapped = await resolveTrackWithMappings(
    { title: "Joint Track", artist: "рёбра.mp3, Неизвестный" },
    { songIndex, artistIndex, resolveTrack },
  );
  assert.equal(calls.at(-1).artist, "Mp3-rebramp3, Неизвестный");
  assert.equal(collabMapped.source, "artist-mapping");
  assert.equal(collabMapped.appliedArtistMappings.length, 1);
  assert.equal(collabMapped.url, `https://genius.com/search?q=${encodeURIComponent("Mp3-rebramp3, Неизвестный Joint Track")}`);

  const fallback = await resolveTrackWithMappings(
    { title: "Unmapped", artist: "Unknown Artist" },
    { songIndex, artistIndex, resolveTrack },
  );
  assert.equal(calls.at(-1).artist, "Unknown Artist");
  assert.equal(fallback.source, "algorithm");
  assert.equal(fallback.exact, false);
});

test("artist lookup uses saved URL first and falls back to the old resolver", async () => {
  const calls = [];
  const resolveArtist = async (name) => {
    calls.push(name);
    return { url: "https://genius.com/search?q=fallback", exact: false, reason: "no-exact-match" };
  };
  const builtin = parseBuiltinArtists({
    "рёбра.mp3": validArtist,
    "Кино": { geniusName: "КИНО (KINO)", geniusUrl: "https://genius.com/artists/Kino" },
  });
  const user = [
    { id: "a1", ...validArtist, yandexName: "РЁБРА.mp3", geniusName: "My Saved Name", geniusUrl: "https://genius.com/artists/My-saved-name", createdAt: "t", updatedAt: "t" },
  ];
  const artistIndex = buildArtistIndex(user, builtin);

  const saved = await resolveArtistWithMappings("рёбра.mp3", { artistIndex, resolveArtist });
  assert.deepEqual(saved, {
    url: "https://genius.com/artists/My-saved-name",
    exact: true,
    reason: "artist-mapping",
    source: "user",
  });
  assert.equal(calls.length, 0);

  const builtinArtist = await resolveArtistWithMappings("кино", { artistIndex, resolveArtist });
  assert.equal(builtinArtist.url, "https://genius.com/artists/Kino");
  assert.equal(builtinArtist.source, "builtin");
  assert.equal(calls.length, 0);

  const fallback = await resolveArtistWithMappings("Unknown", { artistIndex, resolveArtist });
  assert.equal(calls.at(-1), "Unknown");
  assert.equal(fallback.source, "algorithm");
  assert.equal(fallback.exact, false);
});
