import assert from "node:assert/strict";
import { createServer } from "node:http";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { launchChrome } from "../support/cdp.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const fixturesDir = join(root, "tests", "fixtures");
const tempDir = mkdtempSync(join(tmpdir(), "ymlyrics-popup-e2e-"));
const testExtensionDir = join(tempDir, "extension");
const profileDir = join(tempDir, "profile");

const CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
};

const artistKey = "ymlyrics_user_artists_v1";
const songKey = "ymlyrics_user_songs_v1";

function songResponse({ title, artist, url }) {
  return {
    meta: { status: 200 },
    response: {
      sections: [
        {
          type: "top_hit",
          hits: [
            {
              type: "song",
              result: {
                _type: "song",
                id: 9001,
                title,
                title_with_featured: title,
                artist_names: artist,
                primary_artist: { name: artist },
                primary_artist_names: artist,
                url,
              },
            },
          ],
        },
      ],
    },
  };
}

const exactByQuery = new Map([
  [
    "Mapped Genius Updated Обычная песня",
    songResponse({
      title: "Обычная песня",
      artist: "Mapped Genius Updated",
      url: "https://genius.com/Mapped-genius-updated-obychnaya-pesnya-lyrics",
    }),
  ],
  [
    "Mp3-rebramp3 Встроенная песня",
    songResponse({
      title: "Встроенная песня",
      artist: "Mp3-rebramp3",
      url: "https://genius.com/Mp3-rebramp3-vstroennaya-pesnya-lyrics",
    }),
  ],
]);

const metadataPages = new Map([
  [
    "Mock-artist-mock-song-lyrics",
    {
      title: "Mock Song (Original)",
      artists: ["Mock Artist", "Guest"],
      url: "https://genius.com/Mock-artist-mock-song-lyrics",
    },
  ],
  [
    "Mock-artist-real-title-lyrics",
    {
      title: "Real Genius Title",
      artists: ["Real Genius Artist", "Featured Artist"],
      url: "https://genius.com/Mock-artist-real-title-lyrics",
    },
  ],
]);

function mockGeniusPage(metadata) {
  const ld = {
    "@context": "http://schema.org",
    "@type": "MusicRecording",
    name: metadata.title,
    url: metadata.url,
    byArtist: metadata.artists.map((name) => ({ "@type": "MusicGroup", name })),
  };
  return `<!doctype html><html><head><title>Genius</title><script type="application/ld+json">${JSON.stringify(ld)}</script></head><body></body></html>`;
}

const apiRequests = [];

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");

  if (url.pathname === "/api/search/multi") {
    const rawQuery = url.search.match(/[?&]q=([^&]*)/)?.[1] ?? "";
    const q = url.searchParams.get("q") ?? "";
    const perPage = Number(url.searchParams.get("per_page"));
    apiRequests.push({ q, perPage, rawQuery });

    if (!Number.isInteger(perPage) || perPage < 1 || perPage > 5) {
      res.writeHead(422, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ meta: { status: 422, message: "Invalid per_page param" } }));
      return;
    }

    const exact = exactByQuery.get(q);
    res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
    res.end(
      JSON.stringify(
        exact ?? { meta: { status: 200 }, response: { sections: [] } },
      ),
    );
    return;
  }

  if (url.pathname.startsWith("/mock-genius/")) {
    const slug = decodeURIComponent(url.pathname.slice("/mock-genius/".length)).replace(/\/+$/u, "");
    const metadata = metadataPages.get(slug);
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(
      metadata
        ? mockGeniusPage(metadata)
        : "<!doctype html><html><head><title>Genius</title></head><body>No metadata here</body></html>",
    );
    return;
  }

  if (url.pathname.startsWith("/mock/")) {
    const name = decodeURIComponent(url.pathname.slice("/mock/".length));
    const filePath = resolve(fixturesDir, name);
    const allowed = dirname(filePath) === resolve(fixturesDir);
    const contentType = CONTENT_TYPES[extname(filePath)];

    if (!allowed || !contentType) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }

    try {
      const file = readFileSync(filePath);
      res.writeHead(200, { "content-type": contentType });
      res.end(file);
    } catch {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("Not found");
    }
    return;
  }

  res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
  res.end("Not found");
});

async function waitUntil(fn, { timeout = 8000, interval = 80, label = "condition" } = {}) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(interval);
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ""}`);
}

function buildTestExtension(port) {
  cpSync(join(root, "extension"), testExtensionDir, { recursive: true });

  const manifestPath = join(testExtensionDir, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.host_permissions.push("http://127.0.0.1/*");
  manifest.content_scripts[0].matches.push("http://127.0.0.1/*");
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  const geniusPath = join(testExtensionDir, "src", "genius.js");
  const geniusSource = readFileSync(geniusPath, "utf8");
  const endpointLine = "export const GENIUS_API_URL = `${GENIUS_ORIGIN}${GENIUS_API_PATH}`;";
  assert.ok(geniusSource.includes(endpointLine), "API endpoint anchor not found");
  writeFileSync(
    geniusPath,
    geniusSource.replace(
      endpointLine,
      `export const GENIUS_API_URL = "http://127.0.0.1:${port}/api/search/multi";`,
    ),
    "utf8",
  );

  const pagePath = join(testExtensionDir, "src", "genius-page.js");
  const pageSource = readFileSync(pagePath, "utf8");
  const fetchAnchor = "{ fetchImpl = globalThis.fetch, timeoutMs = REQUEST_TIMEOUT_MS } = {},";
  assert.ok(pageSource.includes(fetchAnchor), "Genius page fetch anchor not found");
  writeFileSync(
    pagePath,
    pageSource.replace(
      fetchAnchor,
      `{ fetchImpl = (input, init) => globalThis.fetch(String(input).replace("https://genius.com/", "http://127.0.0.1:${port}/mock-genius/"), init), timeoutMs = REQUEST_TIMEOUT_MS } = {},`,
    ),
    "utf8",
  );
}

async function launchBrowser() {
  return launchChrome({
    headless: true,
    width: 1600,
    height: 1000,
    profileDir,
    extensions: [testExtensionDir],
    extraArgs: ["--lang=ru-RU"],
  });
}

async function attachServiceWorker(browser) {
  const target = await browser.waitForTarget(
    (item) => item.type === "service_worker" && item.url.endsWith("/src/background.js"),
    { timeout: 12_000 },
  );
  const sw = await browser.attachTo(target, { enablePage: false });
  return { target, sw, extensionId: new URL(target.url).hostname };
}

async function openPopup(browser, extensionId) {
  const page = await browser.newPage();
  await page.send("Emulation.setDeviceMetricsOverride", {
    width: 400,
    height: 600,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await page.navigate(`chrome-extension://${extensionId}/popup/popup.html`, { settle: 500 });
  await waitForPopupReady(page);
  return page;
}

async function waitForPopupReady(page) {
  await page.waitFor(
    `(() => {
      const count = document.getElementById("artists-count");
      return Boolean(count) && count.textContent.trim() !== "…" && Boolean(document.querySelector("#artists-list .mapping-card"));
    })()`,
    { timeout: 8000 },
  );
}

async function message(page, key) {
  return page.evaluate(`chrome.i18n.getMessage(${JSON.stringify(key)})`);
}

async function fill(page, selector, value) {
  await page.evaluate(`(() => {
    const input = document.querySelector(${JSON.stringify(selector)});
    if (!input) throw new Error("Input not found: ${selector}");
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  })()`);
}

async function click(page, selector) {
  await page.evaluate(`(() => {
    const node = document.querySelector(${JSON.stringify(selector)});
    if (!node) throw new Error("Element not found: ${selector}");
    node.click();
    return true;
  })()`);
}

async function waitToast(page, key, type = "success") {
  const expected = await message(page, key);
  await page.waitFor(
    `(() => {
      const toast = document.getElementById("toast");
      return toast && !toast.hidden && toast.textContent === ${JSON.stringify(expected)} && toast.dataset.type === ${JSON.stringify(type)};
    })()`,
    { timeout: 6000 },
  );
}

async function cards(page, listId) {
  return JSON.parse(
    await page.evaluate(`JSON.stringify([...document.querySelectorAll("#${listId} .mapping-card")].map((card) => ({
      id: card.dataset.id,
      source: card.dataset.source,
      title: card.querySelector(".card-title")?.textContent ?? "",
      badge: card.querySelector(".badge")?.textContent ?? "",
      subtitle: card.querySelector(".card-subtitle")?.textContent ?? "",
      meta: card.querySelector(".card-meta")?.textContent ?? "",
      actions: Object.fromEntries([...card.querySelectorAll("[data-action]")].map((node) => [node.dataset.action, node.tagName === "A" ? { href: node.getAttribute("href"), target: node.getAttribute("target"), rel: node.getAttribute("rel") } : true]))
    })))`),
  );
}

async function clickCardAction(page, listId, id, action) {
  await page.evaluate(`(() => {
    const card = [...document.querySelectorAll("#${listId} .mapping-card")].find((item) => item.dataset.id === ${JSON.stringify(id)});
    const button = card?.querySelector(${JSON.stringify(`[data-action="${action}"]`)});
    if (!button) throw new Error("Card action not found: ${action}");
    button.click();
    return true;
  })()`);
}

async function storageSnapshot(page) {
  return JSON.parse(
    await page.evaluate(
      `chrome.storage.local.get(${JSON.stringify([artistKey, songKey])}).then((data) => JSON.stringify({ artists: data[${JSON.stringify(artistKey)}] ?? [], songs: data[${JSON.stringify(songKey)}] ?? [] }))`,
    ),
  );
}

async function setMetadata(page, title, artist) {
  await page.evaluate(
    `(() => {
      navigator.mediaSession.metadata = new MediaMetadata(${JSON.stringify({ title, artist })});
      return true;
    })()`,
  );
}

async function waitForButtonState(page, state) {
  await page.waitFor(
    `document.querySelector("#ymlyrics-button")?.dataset.state === ${JSON.stringify(state)}`,
    { timeout: 6000 },
  );
}

const TAB_QUERY = `chrome.tabs.query({ url: "https://genius.com/*" }).then((tabs) => JSON.stringify(tabs.map((tab) => ({ id: tab.id, url: tab.url, pendingUrl: tab.pendingUrl || null }))))`;

async function geniusTabs(sw) {
  return JSON.parse(await sw.evaluate(TAB_QUERY));
}

async function expectNewGeniusTab(sw, before) {
  const beforeIds = new Set(before.map((tab) => tab.id));
  return waitUntil(
    async () => (await geniusTabs(sw)).find((tab) => !beforeIds.has(tab.id)),
    { timeout: 8000, label: "a new Genius tab" },
  );
}

async function closeTab(sw, tabId) {
  await sw.evaluate(`chrome.tabs.remove(${tabId}).then(() => true)`);
  await waitUntil(
    async () => (await geniusTabs(sw)).every((tab) => tab.id !== tabId),
    { timeout: 3000, label: "Genius tab to close" },
  );
}

let passed = 0;
function check(condition, messageText) {
  assert.ok(condition, messageText);
  passed += 1;
  console.log(`  ✓ ${messageText}`);
}

function checkEqual(actual, expected, messageText) {
  assert.deepEqual(actual, expected, messageText);
  passed += 1;
  console.log(`  ✓ ${messageText}`);
}

let browser;

try {
  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;
  buildTestExtension(port);

  browser = await launchBrowser();
  let { sw, extensionId } = await attachServiceWorker(browser);
  let popup = await openPopup(browser, extensionId);

  console.log("\nPopup — initial state and tabs");
  let artistCards = await cards(popup, "artists-list");
  let songCards = await cards(popup, "songs-list");
  checkEqual(artistCards.length, 2, "built-in artists are loaded into the popup");
  checkEqual(songCards.length, 1, "built-in songs are loaded into the popup");
  check(
    artistCards.some((card) => card.title === "рёбра.mp3" && card.source === "builtin" && card.subtitle.includes("Mp3-rebramp3")),
    "built-in рёбра.mp3 → Mp3-rebramp3 is displayed",
  );
  check(
    artistCards.every((card) => !card.actions.delete),
    "built-in entries are protected from direct deletion",
  );
  checkEqual(await popup.evaluate('document.getElementById("artists-count").textContent'), "2", "artists tab shows the effective record count");
  checkEqual(await popup.evaluate('document.getElementById("songs-count").textContent'), "1", "songs tab shows the built-in song count");
  checkEqual(
    await popup.evaluate('document.getElementById("tab-artists").getAttribute("aria-selected")'),
    "true",
    "artists tab is initially selected",
  );
  await click(popup, "#tab-songs");
  await waitUntil(async () => (await popup.evaluate('document.querySelector(".tab.is-active")?.dataset.tab')) === "songs", { label: "songs tab" });
  checkEqual(await popup.evaluate('document.getElementById("panel-songs").hidden'), false, "songs tab shows its panel");
  checkEqual(await popup.evaluate('document.getElementById("panel-artists").hidden'), true, "artists panel is hidden on songs tab");
  check(
    songCards[0].actions.open.href === "https://genius.com/Kino-blood-type-lyrics" &&
      songCards[0].actions.open.target === "_blank" &&
      songCards[0].actions.open.rel.includes("noopener"),
    "song card has a safe quick-open link to Genius",
  );
  await click(popup, "#tab-artists");
  await waitUntil(async () => (await popup.evaluate('document.querySelector(".tab.is-active")?.dataset.tab')) === "artists", { label: "artists tab" });

  console.log("\nPopup — artist CRUD, validation and search");
  await click(popup, "#open-artist-form");
  await popup.waitFor('document.getElementById("artist-form").hidden === false && document.getElementById("open-artist-form").hidden === true', { timeout: 3000 });
  checkEqual(await popup.evaluate('document.getElementById("artist-form-title").textContent'), await message(popup, "newArtistTitle"), "artist form opens with the new-artist title");
  await click(popup, "#artist-submit");
  await popup.waitFor('document.getElementById("artist-yandex-error").hidden === false', { timeout: 3000 });
  checkEqual(await popup.evaluate('document.getElementById("artist-yandex-error").textContent'), await message(popup, "errorRequired"), "required artist fields show clear validation errors");
  checkEqual(await popup.evaluate('document.getElementById("artist-url-error").textContent'), await message(popup, "errorRequired"), "artist URL is validated as required");

  await fill(popup, "#artist-yandex", "  Тестовый   Артист  ");
  await fill(popup, "#artist-genius", "Mapped Genius");
  await fill(popup, "#artist-url", "https://genius.com/artists/Mapped-genius");
  await click(popup, "#artist-submit");
  await waitToast(popup, "toastArtistAdded");
  await popup.waitFor('document.getElementById("artist-form").hidden === true && document.getElementById("open-artist-form").hidden === false', { timeout: 3000 });
  artistCards = await cards(popup, "artists-list");
  let userArtistCard = artistCards.find((card) => card.source === "user");
  check(Boolean(userArtistCard), "new user artist appears in the list automatically");
  checkEqual(artistCards[0].source, "user", "user entries are shown before built-in entries");
  checkEqual(userArtistCard.title, "Тестовый Артист", "artist names are stored trimmed and with collapsed spaces");
  checkEqual(userArtistCard.badge, await message(popup, "badgeUser"), "user artist has the personal badge");
  checkEqual(userArtistCard.subtitle, "→ Mapped Genius", "artist card shows the Genius name");
  checkEqual(
    JSON.stringify(Object.keys(userArtistCard.actions).sort()),
    JSON.stringify(["delete", "edit", "open", "view"]),
    "user artist exposes view, open, edit and delete actions",
  );
  let stored = await storageSnapshot(popup);
  checkEqual(stored.artists.length, 1, "artist is persisted in chrome.storage.local immediately");
  checkEqual(stored.artists[0].yandexName, "Тестовый Артист", "stored artist name is clean");
  checkEqual(stored.artists[0].geniusUrl, "https://genius.com/artists/Mapped-genius", "stored artist URL is canonical");
  const createdArtist = stored.artists[0];

  await click(popup, "#open-artist-form");
  await fill(popup, "#artist-yandex", "  ТЕСТОВЫЙ   АРТИСТ  ");
  await fill(popup, "#artist-genius", "Другой вариант");
  await fill(popup, "#artist-url", "https://genius.com/artists/Other");
  await click(popup, "#artist-submit");
  await popup.waitFor('document.getElementById("artist-form-error").hidden === false', { timeout: 3000 });
  checkEqual(await popup.evaluate('document.getElementById("artist-form-error").textContent'), await message(popup, "errorDuplicate"), "duplicate artist is rejected with a clear message, ignoring case and spaces");
  checkEqual((await storageSnapshot(popup)).artists.length, 1, "duplicate artist is not written to storage");
  await click(popup, "#artist-cancel");
  await popup.waitFor('document.getElementById("artist-form").hidden === true', { timeout: 3000 });

  await fill(popup, "#search-artists", "  ТЕСТОВЫЙ ");
  await waitUntil(async () => (await cards(popup, "artists-list")).length === 1, { label: "artist search result" });
  checkEqual((await cards(popup, "artists-list"))[0].source, "user", "search finds artists regardless of case and extra spaces");
  checkEqual(await popup.evaluate('document.getElementById("clear-artists").hidden'), false, "clear-search button appears for a non-empty query");
  await fill(popup, "#search-artists", "нет такого артиста");
  await popup.waitFor('document.getElementById("artists-empty").hidden === false', { timeout: 3000 });
  checkEqual(await popup.evaluate('document.getElementById("artists-empty-title").textContent'), await message(popup, "noSearchTitle"), "empty search result shows a friendly message");
  await click(popup, "#clear-artists");
  await waitUntil(async () => (await cards(popup, "artists-list")).length === 3, { label: "cleared artist search" });
  checkEqual(await popup.evaluate('document.getElementById("search-artists").value'), "", "clear button resets the search input");

  await clickCardAction(popup, "artists-list", userArtistCard.id, "view");
  await popup.waitFor('document.getElementById("details-dialog").open === true', { timeout: 3000 });
  const detailsText = await popup.evaluate('document.getElementById("details-list").innerText');
  check(detailsText.includes("Тестовый Артист") && detailsText.includes("Mapped Genius") && detailsText.includes("https://genius.com/artists/Mapped-genius"), "view dialog shows all artist fields and URL");
  check(detailsText.includes(await message(popup, "sourceUser")), "view dialog shows the user source");
  checkEqual(await popup.evaluate('document.getElementById("details-open").href'), "https://genius.com/artists/Mapped-genius", "view dialog offers a quick Genius link");
  await click(popup, "#details-ok");
  await popup.waitFor('document.getElementById("details-dialog").open === false', { timeout: 3000 });

  await clickCardAction(popup, "artists-list", userArtistCard.id, "edit");
  await popup.waitFor('document.getElementById("artist-form").hidden === false', { timeout: 3000 });
  checkEqual(await popup.evaluate('document.getElementById("artist-form-title").textContent'), await message(popup, "editArtistTitle"), "edit mode uses the edit title");
  checkEqual(await popup.evaluate('document.getElementById("artist-yandex").value'), "Тестовый Артист", "edit form is prefilled with the Yandex artist");
  checkEqual(await popup.evaluate('document.getElementById("artist-genius").value'), "Mapped Genius", "edit form is prefilled with the Genius artist");
  checkEqual(await popup.evaluate('document.querySelector("#artist-submit span").textContent'), await message(popup, "saveChanges"), "edit button says Save changes");
  await fill(popup, "#artist-genius", "Mapped Genius Updated");
  await click(popup, "#artist-submit");
  await waitToast(popup, "toastArtistUpdated");
  artistCards = await cards(popup, "artists-list");
  checkEqual(artistCards[0].subtitle, "→ Mapped Genius Updated", "edited artist is updated in the list");
  stored = await storageSnapshot(popup);
  checkEqual(stored.artists[0].geniusName, "Mapped Genius Updated", "edited artist is persisted");
  checkEqual(stored.artists[0].id, createdArtist.id, "editing keeps the artist record id");
  checkEqual(stored.artists[0].createdAt, createdArtist.createdAt, "editing keeps the creation timestamp");

  await click(popup, "#open-artist-form");
  await fill(popup, "#artist-yandex", "Удаляемый Артист");
  await fill(popup, "#artist-genius", "Temp Genius");
  await fill(popup, "#artist-url", "https://genius.com/artists/Temp");
  await click(popup, "#artist-submit");
  await waitToast(popup, "toastArtistAdded");
  let tempArtist = (await cards(popup, "artists-list")).find((card) => card.title === "Удаляемый Артист");
  await clickCardAction(popup, "artists-list", tempArtist.id, "delete");
  await popup.waitFor('document.getElementById("confirm-dialog").open === true', { timeout: 3000 });
  await click(popup, "#confirm-cancel");
  await popup.waitFor('document.getElementById("confirm-dialog").open === false', { timeout: 3000 });
  check((await cards(popup, "artists-list")).some((card) => card.id === tempArtist.id), "cancel keeps the artist after delete confirmation is cancelled");
  await clickCardAction(popup, "artists-list", tempArtist.id, "delete");
  await popup.waitFor('document.getElementById("confirm-dialog").open === true', { timeout: 3000 });
  await click(popup, "#confirm-delete");
  await waitToast(popup, "toastDeleted");
  await waitUntil(async () => !(await cards(popup, "artists-list")).some((card) => card.id === tempArtist.id), { label: "artist deletion" });
  checkEqual((await storageSnapshot(popup)).artists.length, 1, "confirmed deletion removes only the user artist from storage");

  console.log("\nPopup — songs, Genius-link autofill and manual fallback");
  await click(popup, "#tab-songs");
  await waitUntil(async () => (await popup.evaluate('document.querySelector(".tab.is-active")?.dataset.tab')) === "songs", { label: "songs tab" });
  await click(popup, "#open-song-form");
  await popup.waitFor('document.getElementById("song-form").hidden === false', { timeout: 3000 });
  checkEqual(await popup.evaluate('document.getElementById("song-form-title").textContent'), await message(popup, "newSongTitle"), "song form opens with the new-song title");
  checkEqual(await popup.evaluate('document.getElementById("song-autofill-status").dataset.state'), "idle", "Genius-link autofill starts in idle state");
  await fill(popup, "#song-url", "https://genius.com/Mock-artist-mock-song-lyrics");
  await popup.waitFor(
    `document.getElementById("song-autofill-status").dataset.state === "success" && document.getElementById("song-genius-title").value === "Mock Song (Original)" && document.getElementById("song-genius-artist").value === "Mock Artist, Guest"`,
    { timeout: 8000 },
  );
  checkEqual(await popup.evaluate('document.getElementById("song-autofill-text").textContent'), await message(popup, "autoFillSuccess"), "successful autofill explains where the metadata came from");
  checkEqual(await popup.evaluate('document.getElementById("song-genius-title").dataset.auto'), "true", "autofilled song title is marked as automatic");
  await fill(popup, "#song-genius-title", "Mock Song (Edited)");
  checkEqual(await popup.evaluate('document.getElementById("song-genius-title").dataset.auto'), "false", "manual correction marks the Genius title as user-edited");
  await fill(popup, "#song-yandex-title", "Особая песня");
  await fill(popup, "#song-yandex-artist", "Тестовый Артист");
  await click(popup, "#song-submit");
  await waitToast(popup, "toastSongAdded");
  await popup.waitFor('document.getElementById("song-form").hidden === true && document.getElementById("open-song-form").hidden === false', { timeout: 3000 });
  songCards = await cards(popup, "songs-list");
  const userSongCard = songCards.find((card) => card.source === "user");
  check(Boolean(userSongCard), "new user song appears in the list automatically");
  checkEqual(songCards[0].source, "user", "user songs are shown before built-in songs");
  checkEqual(userSongCard.title, "Особая песня", "song card shows the Yandex title");
  checkEqual(userSongCard.subtitle, "Тестовый Артист → Mock Artist, Guest", "song card shows both artist names");
  checkEqual(userSongCard.meta, "Genius: Mock Song (Edited)", "manually corrected Genius title is saved and displayed");
  checkEqual(userSongCard.actions.open.href, "https://genius.com/Mock-artist-mock-song-lyrics", "song card quick-open points to the stored Genius URL");
  check(
    JSON.stringify(Object.keys(userSongCard.actions).sort()) === JSON.stringify(["delete", "edit", "open", "view"]),
    "user song exposes view, open, edit and delete actions",
  );
  stored = await storageSnapshot(popup);
  checkEqual(stored.songs.length, 1, "song is persisted immediately in chrome.storage.local");
  checkEqual(stored.songs[0].yandexTitle, "Особая песня", "stored song keeps the original Yandex title");
  checkEqual(stored.songs[0].yandexArtist, "Тестовый Артист", "stored song keeps the original Yandex artist");
  checkEqual(stored.songs[0].geniusTitle, "Mock Song (Edited)", "stored song keeps the edited Genius title");
  checkEqual(stored.songs[0].geniusArtist, "Mock Artist, Guest", "stored song keeps the autofilled Genius artist");
  checkEqual(stored.songs[0].geniusUrl, "https://genius.com/Mock-artist-mock-song-lyrics", "stored song keeps the validated Genius URL");
  const createdSong = stored.songs[0];

  await click(popup, "#open-song-form");
  await fill(popup, "#song-url", "https://genius.com/Mock-artist-mock-song-lyrics");
  await popup.waitFor('document.getElementById("song-autofill-status").dataset.state === "success"', { timeout: 8000 });
  await fill(popup, "#song-yandex-title", "  ОСОБАЯ   ПЕСНЯ ");
  await fill(popup, "#song-yandex-artist", "тестовый артист");
  await click(popup, "#song-submit");
  await popup.waitFor('document.getElementById("song-form-error").hidden === false', { timeout: 3000 });
  checkEqual(await popup.evaluate('document.getElementById("song-form-error").textContent'), await message(popup, "errorDuplicate"), "duplicate song mapping is rejected regardless of case and spaces");
  checkEqual((await storageSnapshot(popup)).songs.length, 1, "duplicate song is not written to storage");
  await click(popup, "#song-cancel");
  await popup.waitFor('document.getElementById("song-form").hidden === true', { timeout: 3000 });

  await fill(popup, "#search-songs", "mock artist");
  await waitUntil(async () => (await cards(popup, "songs-list")).length === 1, { label: "song search result" });
  checkEqual((await cards(popup, "songs-list"))[0].source, "user", "song search also matches Genius artist names");
  await fill(popup, "#search-songs", "песня которой нет");
  await popup.waitFor('document.getElementById("songs-empty").hidden === false', { timeout: 3000 });
  checkEqual(await popup.evaluate('document.getElementById("songs-empty-title").textContent'), await message(popup, "noSearchTitle"), "empty song search shows a friendly message");
  await click(popup, "#clear-songs");
  await waitUntil(async () => (await cards(popup, "songs-list")).length === 2, { label: "cleared song search" });

  await clickCardAction(popup, "songs-list", userSongCard.id, "view");
  await popup.waitFor('document.getElementById("details-dialog").open === true', { timeout: 3000 });
  const songDetails = await popup.evaluate('document.getElementById("details-list").innerText');
  check(
    songDetails.includes("Особая песня") &&
      songDetails.includes("Тестовый Артист") &&
      songDetails.includes("Mock Song (Edited)") &&
      songDetails.includes("Mock Artist, Guest") &&
      songDetails.includes("https://genius.com/Mock-artist-mock-song-lyrics"),
    "song view dialog shows both Yandex fields, both Genius fields and the URL",
  );
  await click(popup, "#details-close");
  await popup.waitFor('document.getElementById("details-dialog").open === false', { timeout: 3000 });

  await clickCardAction(popup, "songs-list", userSongCard.id, "edit");
  await popup.waitFor('document.getElementById("song-form").hidden === false', { timeout: 3000 });
  checkEqual(await popup.evaluate('document.getElementById("song-form-title").textContent'), await message(popup, "editSongTitle"), "song edit mode uses the edit title");
  checkEqual(await popup.evaluate('document.getElementById("song-autofill-status").hidden'), true, "autofill status stays hidden while editing an existing URL");
  checkEqual(await popup.evaluate('document.getElementById("song-yandex-title").value'), "Особая песня", "song edit form is prefilled with the Yandex title");
  await fill(popup, "#song-url", "https://genius.com/Mock-artist-real-title-lyrics");
  await popup.waitFor(
    `document.getElementById("song-autofill-status").dataset.state === "success" && document.getElementById("song-genius-title").value === "Real Genius Title" && document.getElementById("song-genius-artist").value === "Real Genius Artist, Featured Artist"`,
    { timeout: 8000 },
  );
  checkEqual(await popup.evaluate('document.getElementById("song-yandex-title").value'), "Особая песня", "changing the Genius link keeps the Yandex fields untouched");
  await click(popup, "#song-submit");
  await waitToast(popup, "toastSongUpdated");
  stored = await storageSnapshot(popup);
  checkEqual(stored.songs[0].geniusTitle, "Real Genius Title", "editing the link updates the stored Genius title");
  checkEqual(stored.songs[0].geniusArtist, "Real Genius Artist, Featured Artist", "editing the link updates the stored Genius artist");
  checkEqual(stored.songs[0].geniusUrl, "https://genius.com/Mock-artist-real-title-lyrics", "editing the link updates the stored direct URL");
  checkEqual(stored.songs[0].id, createdSong.id, "editing keeps the song record id");
  checkEqual(stored.songs[0].createdAt, createdSong.createdAt, "editing keeps the song creation timestamp");

  await click(popup, "#open-song-form");
  await fill(popup, "#song-url", "https://genius.com/Mock-artist-no-metadata-lyrics");
  await popup.waitFor('document.getElementById("song-autofill-status").dataset.state === "failed"', { timeout: 8000 });
  checkEqual(await popup.evaluate('document.getElementById("song-autofill-text").textContent'), await message(popup, "autoFillFailed"), "failed autofill explains that manual input is needed");
  checkEqual(await popup.evaluate('document.getElementById("song-genius-title").value'), "", "failed autofill clears stale automatic values");
  await fill(popup, "#song-genius-title", "Manual Title");
  await fill(popup, "#song-genius-artist", "Manual Artist");
  await fill(popup, "#song-yandex-title", "Ручная песня");
  await fill(popup, "#song-yandex-artist", "Ручной Артист");
  await click(popup, "#song-submit");
  await waitToast(popup, "toastSongAdded");
  songCards = await cards(popup, "songs-list");
  const manualSongCard = songCards.find((card) => card.title === "Ручная песня");
  check(Boolean(manualSongCard), "song can be saved with manually entered Genius metadata");
  checkEqual(manualSongCard.subtitle, "Ручной Артист → Manual Artist", "manual Genius artist is shown on the card");
  await clickCardAction(popup, "songs-list", manualSongCard.id, "delete");
  await popup.waitFor('document.getElementById("confirm-dialog").open === true', { timeout: 3000 });
  await click(popup, "#confirm-delete");
  await waitToast(popup, "toastDeleted");
  check((await storageSnapshot(popup)).songs.length === 1, "confirmed song deletion removes only the selected song");

  console.log("\nPopup — database drives real Genius lookups");
  const playerPage = await browser.newPage();
  await playerPage.navigate(`${origin}/mock/classic.html`, { settle: 600 });
  await playerPage.waitFor('Boolean(document.querySelector("#ymlyrics-button"))', { timeout: 5000 });

  await setMetadata(playerPage, "Особая песня", "Тестовый Артист");
  await waitForButtonState(playerPage, "ready");
  apiRequests.length = 0;
  let beforeTabs = await geniusTabs(sw);
  await playerPage.evaluate('document.querySelector("#ymlyrics-button").click()');
  let openedTab = await expectNewGeniusTab(sw, beforeTabs);
  let openedUrl = new URL(openedTab.pendingUrl || openedTab.url);
  checkEqual(openedUrl.origin + openedUrl.pathname, "https://genius.com/Mock-artist-real-title-lyrics", "specific user song mapping opens the saved Genius URL directly");
  checkEqual(apiRequests.length, 0, "specific song mapping skips the Genius search API completely");
  await closeTab(sw, openedTab.id);
  await waitForButtonState(playerPage, "ready");

  apiRequests.length = 0;
  await setMetadata(playerPage, "Обычная песня", "  ТЕСТОВЫЙ   АРТИСТ ");
  beforeTabs = await geniusTabs(sw);
  await playerPage.evaluate('document.querySelector("#ymlyrics-button").click()');
  openedTab = await expectNewGeniusTab(sw, beforeTabs);
  openedUrl = new URL(openedTab.pendingUrl || openedTab.url);
  checkEqual(openedUrl.origin + openedUrl.pathname, "https://genius.com/Mapped-genius-updated-obychnaya-pesnya-lyrics", "artist mapping supplies the saved Genius name to the regular exact-match search");
  checkEqual(apiRequests.length, 1, "unmapped song with mapped artist uses the regular Genius API lookup");
  checkEqual(apiRequests[0].q, "Mapped Genius Updated Обычная песня", "Genius API receives the mapped artist name and original song title");
  await closeTab(sw, openedTab.id);
  await waitForButtonState(playerPage, "ready");

  apiRequests.length = 0;
  await setMetadata(playerPage, "Встроенная песня", "рёбра.mp3");
  beforeTabs = await geniusTabs(sw);
  await playerPage.evaluate('document.querySelector("#ymlyrics-button").click()');
  openedTab = await expectNewGeniusTab(sw, beforeTabs);
  openedUrl = new URL(openedTab.pendingUrl || openedTab.url);
  checkEqual(openedUrl.origin + openedUrl.pathname, "https://genius.com/Mp3-rebramp3-vstroennaya-pesnya-lyrics", "built-in рёбра.mp3 mapping resolves through Mp3-rebramp3");
  checkEqual(apiRequests[0].q, "Mp3-rebramp3 Встроенная песня", "built-in artist name is used in the Genius query");
  await closeTab(sw, openedTab.id);

  const artistPage = await browser.newPage();
  await artistPage.navigate(`${origin}/mock/artist.html`, { settle: 600 });
  await artistPage.waitFor('Boolean(document.querySelector("#ymlyrics-artist-button"))', { timeout: 5000 });
  await artistPage.evaluate('document.getElementById("artist-name").textContent = "  ТЕСТОВЫЙ   АРТИСТ "; true');
  apiRequests.length = 0;
  beforeTabs = await geniusTabs(sw);
  await artistPage.evaluate('document.querySelector("#ymlyrics-artist-button").click()');
  openedTab = await expectNewGeniusTab(sw, beforeTabs);
  openedUrl = new URL(openedTab.pendingUrl || openedTab.url);
  checkEqual(openedUrl.origin + openedUrl.pathname, "https://genius.com/artists/Mapped-genius", "saved artist URL is used directly by the artist-page G button");
  checkEqual(apiRequests.length, 0, "saved artist mapping skips Genius artist search");
  await closeTab(sw, openedTab.id);

  console.log("\nPersistence — browser restart");
  const beforeRestartArtists = (await storageSnapshot(popup)).artists;
  const beforeRestartSongs = (await storageSnapshot(popup)).songs;
  await sleep(500);
  await browser.close();
  browser = await launchBrowser();
  ({ sw, extensionId } = await attachServiceWorker(browser));
  popup = await openPopup(browser, extensionId);
  artistCards = await cards(popup, "artists-list");
  songCards = await cards(popup, "songs-list");
  check(
    artistCards.some((card) => card.source === "user" && card.title === "Тестовый Артист" && card.subtitle.includes("Mapped Genius Updated")),
    "user artist survives a full browser restart",
  );
  check(
    songCards.some((card) => card.source === "user" && card.title === "Особая песня" && card.meta.includes("Real Genius Title")),
    "user song survives a full browser restart",
  );
  stored = await storageSnapshot(popup);
  checkEqual(stored.artists, beforeRestartArtists, "stored artist records are unchanged after restart");
  checkEqual(stored.songs, beforeRestartSongs, "stored song records are unchanged after restart");

  console.log("\nPersistence — extension update");
  const builtinArtistsPath = join(testExtensionDir, "data", "artists.json");
  const builtinSongsPath = join(testExtensionDir, "data", "songs.json");
  const builtinArtists = JSON.parse(readFileSync(builtinArtistsPath, "utf8"));
  const builtinSongs = JSON.parse(readFileSync(builtinSongsPath, "utf8"));
  builtinArtists["Обновлённый артист"] = {
    geniusName: "Updated Builtin Artist",
    geniusUrl: "https://genius.com/artists/Updated-builtin-artist",
  };
  builtinSongs["Обновлённый артист|Новая встроенная песня"] = {
    geniusTitle: "New Built-in Song",
    geniusArtist: "Updated Builtin Artist",
    geniusUrl: "https://genius.com/Updated-builtin-artist-new-built-in-song-lyrics",
  };
  writeFileSync(builtinArtistsPath, `${JSON.stringify(builtinArtists, null, 2)}\n`, "utf8");
  writeFileSync(builtinSongsPath, `${JSON.stringify(builtinSongs, null, 2)}\n`, "utf8");

  // Simulate delivering an updated extension build: bundled JSON changes on
  // disk while the browser profile (and therefore chrome.storage.local) stays.
  await sleep(400);
  await browser.close();
  browser = await launchBrowser();
  ({ sw, extensionId } = await attachServiceWorker(browser));
  const updatedPopup = await openPopup(browser, extensionId);
  const updatedArtists = await cards(updatedPopup, "artists-list");
  const updatedSongs = await cards(updatedPopup, "songs-list");
  check(
    updatedArtists.some((card) => card.source === "builtin" && card.title === "Обновлённый артист"),
    "updated bundled artist database is loaded after the extension update",
  );
  check(
    updatedSongs.some((card) => card.source === "builtin" && card.title === "Новая встроенная песня"),
    "updated bundled song database is loaded after the extension update",
  );
  check(
    updatedArtists.some((card) => card.source === "user" && card.title === "Тестовый Артист" && card.subtitle.includes("Mapped Genius Updated")),
    "user artist data survives an extension update",
  );
  check(
    updatedSongs.some((card) => card.source === "user" && card.title === "Особая песня" && card.meta.includes("Real Genius Title")),
    "user song data survives an extension update",
  );
  const afterUpdateStorage = await storageSnapshot(updatedPopup);
  checkEqual(afterUpdateStorage.artists, beforeRestartArtists, "update does not overwrite stored artists");
  checkEqual(afterUpdateStorage.songs, beforeRestartSongs, "update does not overwrite stored songs");

  console.log("\nDeleting a mapping changes lookup behavior");
  await click(updatedPopup, "#tab-songs");
  await waitUntil(async () => (await updatedPopup.evaluate('document.querySelector(".tab.is-active")?.dataset.tab')) === "songs", { label: "songs tab after update" });
  const userSongAfterUpdate = (await cards(updatedPopup, "songs-list")).find((card) => card.source === "user" && card.title === "Особая песня");
  await clickCardAction(updatedPopup, "songs-list", userSongAfterUpdate.id, "delete");
  await updatedPopup.waitFor('document.getElementById("confirm-dialog").open === true', { timeout: 3000 });
  await click(updatedPopup, "#confirm-delete");
  await waitToast(updatedPopup, "toastDeleted");
  await waitUntil(async () => !(await cards(updatedPopup, "songs-list")).some((card) => card.source === "user"), { label: "user song removal" });

  const freshPlayer = await browser.newPage();
  await freshPlayer.navigate(`${origin}/mock/classic.html`, { settle: 600 });
  await freshPlayer.waitFor('Boolean(document.querySelector("#ymlyrics-button"))', { timeout: 5000 });
  apiRequests.length = 0;
  await setMetadata(freshPlayer, "Особая песня", "Тестовый Артист");
  await waitForButtonState(freshPlayer, "ready");
  beforeTabs = await geniusTabs(sw);
  await freshPlayer.evaluate('document.querySelector("#ymlyrics-button").click()');
  openedTab = await expectNewGeniusTab(sw, beforeTabs);
  openedUrl = new URL(openedTab.pendingUrl || openedTab.url);
  checkEqual(openedUrl.origin + openedUrl.pathname, "https://genius.com/search", "after deleting the song mapping the old direct URL is no longer used");
  checkEqual(openedUrl.searchParams.get("q"), "Mapped Genius Updated Особая песня", "after deletion the saved artist mapping still supplies the Genius artist name");
  checkEqual(apiRequests.at(-1)?.q, "Mapped Genius Updated Особая песня", "API is queried again for the song after its specific mapping is deleted");
  await closeTab(sw, openedTab.id);

  console.log(`\nPopup E2E passed: ${passed} checks.`);
} finally {
  if (browser) await browser.close();
  await new Promise((resolveClose) => server.close(resolveClose));
  server.closeAllConnections?.();
  rmSync(tempDir, { recursive: true, force: true });
}
