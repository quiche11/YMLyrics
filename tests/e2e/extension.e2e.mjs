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
const tempDir = mkdtempSync(join(tmpdir(), "ymlyrics-e2e-"));
const testExtensionDir = join(tempDir, "extension");

const CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
};

const exactSong = {
  _type: "song",
  id: 109096,
  title: "Creep",
  title_with_featured: "Creep",
  artist_names: "Radiohead",
  primary_artist: { name: "Radiohead" },
  primary_artist_names: "Radiohead",
  url: "https://genius.com/Radiohead-creep-lyrics",
};

const exactPayload = {
  meta: { status: 200 },
  response: {
    sections: [
      {
        type: "top_hit",
        hits: [
          {
            type: "album",
            result: {
              _type: "album",
              id: 166151,
              name: "Creep EP",
              url: "https://genius.com/albums/Radiohead/Creep-ep",
            },
          },
          { type: "song", result: exactSong },
        ],
      },
      { type: "song", hits: [{ type: "song", result: exactSong }] },
      { type: "lyric", hits: [] },
    ],
  },
};

let apiMode = "exact";
let apiDelayMs = 0;
const apiRequests = [];

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");

  if (url.pathname === "/api/search/multi") {
    const rawQuery = url.search.match(/[?&]q=([^&]*)/)?.[1] ?? "";
    apiRequests.push({
      method: req.method,
      path: url.pathname,
      q: url.searchParams.get("q"),
      rawQuery,
      perPage: url.searchParams.get("per_page"),
      userAgent: req.headers["user-agent"] ?? "",
    });

    if (apiDelayMs) await sleep(apiDelayMs);

    // Genius' real internal multi-search accepts per_page only from 1 to 5.
    // Mirror that validation so this regression is caught by the E2E suite.
    const perPage = Number(url.searchParams.get("per_page"));
    if (!Number.isInteger(perPage) || perPage < 1 || perPage > 5) {
      res.writeHead(422, { "content-type": "application/json; charset=utf-8" });
      res.end(
        JSON.stringify({
          meta: {
            status: 422,
            message: `Invalid per_page param.  Must be between 1 and 5.  You supplied: ${perPage}`,
          },
        }),
      );
      return;
    }

    if (apiMode === "error") {
      res.writeHead(503, { "content-type": "text/plain; charset=utf-8" });
      res.end("Service unavailable");
      return;
    }

    const body =
      apiMode === "empty"
        ? { meta: { status: 200 }, response: { sections: [] } }
        : exactPayload;
    res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(body));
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

async function waitUntil(fn, { timeout = 6000, interval = 80, label = "condition" } = {}) {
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
  throw new Error(
    `Timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ""}`,
  );
}

function buildTestExtension(port) {
  cpSync(join(root, "extension"), testExtensionDir, { recursive: true });

  const manifestPath = join(testExtensionDir, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.host_permissions.push("http://127.0.0.1/*");
  manifest.content_scripts[0].matches.push("http://127.0.0.1/*");
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  // Only the API endpoint is redirected to the local fixture server. Search and
  // song URLs stay on genius.com, exactly as in the production extension.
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
}

const BUTTON_INFO = `JSON.stringify((() => {
  const b = document.querySelector("#ymlyrics-button");
  if (!b) return null;
  const parent = b.parentElement;
  const previous = b.previousElementSibling;
  const br = b.getBoundingClientRect();
  const pr = parent.getBoundingClientRect();
  const vr = previous?.getBoundingClientRect();
  const padRight = parseFloat(getComputedStyle(parent).paddingRight) || 0;
  return {
    state: b.dataset.state,
    layout: b.dataset.layout,
    disabled: b.disabled,
    label: b.getAttribute("aria-label"),
    title: b.title,
    ariaBusy: b.getAttribute("aria-busy"),
    parentId: parent.id,
    parentClass: parent.className,
    previousId: previous?.id || null,
    afterVolume: Boolean(previous?.matches('[class*="ChangeVolume_root"]')),
    isLastChild: parent.lastElementChild === b,
    volumeButtonExists: Boolean(previous?.querySelector("button")),
    rightAligned: Math.abs(pr.right - padRight - br.right) <= 1.5,
    volumeGap: vr ? Math.round(br.left - vr.right) : null,
    volumeLeftOfButton: vr ? vr.right <= br.left : null,
    rect: [br.x, br.y, br.width, br.height].map((value) => Math.round(value))
  };
})())`;

const VIBE_INFO = `JSON.stringify((() => {
  const b = document.querySelector("#ymlyrics-button");
  if (!b) return null;
  const root = document.querySelector("#vibe-root");
  const progress = document.querySelector("#vibe-progress");
  const viewport = document.querySelector("#vibe-viewport");
  const menu = document.querySelector("#vibe-menu");
  const br = b.getBoundingClientRect();
  const pr = progress.getBoundingClientRect();
  const vr = viewport.getBoundingClientRect();
  const mr = menu.getBoundingClientRect();
  return {
    state: b.dataset.state,
    layout: b.dataset.layout,
    parentId: b.parentElement.id,
    isLastChild: root.lastElementChild === b,
    position: getComputedStyle(b).position,
    buttonLeft: br.left,
    buttonRight: br.right,
    progressRight: pr.right,
    menuRight: mr.right,
    viewportLeft: vr.left,
    viewportRight: vr.right,
    toRightOfProgress: br.left >= pr.right,
    insideViewport: br.left >= vr.left && br.right <= vr.right,
    width: br.width,
    height: br.height,
    viewportWidth: innerWidth
  };
})())`;

async function buttonInfo(page) {
  return JSON.parse(await page.evaluate(BUTTON_INFO));
}

async function vibeInfo(page) {
  return JSON.parse(await page.evaluate(VIBE_INFO));
}

async function waitForButtonState(page, state) {
  const expected = JSON.stringify(state);
  await page.waitFor(
    `(() => { const b = document.querySelector("#ymlyrics-button"); return Boolean(b) && b.dataset.state === ${expected}; })()`,
    { timeout: 6000 },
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

async function geniusTabs(serviceWorker) {
  const raw = await serviceWorker.evaluate(
    `chrome.tabs.query({ url: "https://genius.com/*" }).then((tabs) => JSON.stringify(tabs.map((tab) => ({ id: tab.id, url: tab.url }))))`,
  );
  return JSON.parse(raw);
}

async function expectNewGeniusTab(serviceWorker, before) {
  const beforeIds = new Set(before.map((tab) => tab.id));
  const tab = await waitUntil(
    async () => (await geniusTabs(serviceWorker)).find((item) => !beforeIds.has(item.id)),
    { timeout: 8000, label: "a new Genius tab" },
  );

  const raw = await serviceWorker.evaluate(
    `chrome.tabs.get(${tab.id}).then((tab) => JSON.stringify({ id: tab.id, url: tab.url, pendingUrl: tab.pendingUrl || null }))`,
  );
  const details = JSON.parse(raw);
  return { ...tab, ...details, url: details.pendingUrl || details.url || tab.url };
}

async function closeTab(serviceWorker, tabId) {
  await serviceWorker.evaluate(`chrome.tabs.remove(${tabId}).then(() => true)`);
  await waitUntil(
    async () => (await geniusTabs(serviceWorker)).every((tab) => tab.id !== tabId),
    { timeout: 3000, label: "Genius tab to close" },
  );
}

let passed = 0;
function check(condition, message) {
  assert.ok(condition, message);
  passed += 1;
  console.log(`  ✓ ${message}`);
}

function checkEqual(actual, expected, message) {
  assert.deepEqual(actual, expected, message);
  passed += 1;
  console.log(`  ✓ ${message}`);
}

let browser;

try {
  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;
  buildTestExtension(port);

  browser = await launchChrome({
    headless: true,
    width: 1600,
    height: 900,
    extensions: [testExtensionDir],
  });

  console.log("\nClassic desktop player");
  let serviceWorker;
  let serviceWorkerTarget;
  try {
    serviceWorkerTarget = await browser.waitForTarget(
      (item) => item.type === "service_worker" && item.url.endsWith("/src/background.js"),
      { timeout: 10_000 },
    );
    serviceWorker = await browser.attachTo(serviceWorkerTarget, { enablePage: false });
  } catch {
    throw new Error(
      "The test extension did not load. Use a Chromium/Chrome for Testing binary via CHROME_PATH: branded Chrome ignores --load-extension.",
    );
  }
  console.log(`  extension id: ${new URL(serviceWorkerTarget.url).hostname}`);

  const page = await browser.newPage();
  await page.navigate(`${origin}/mock/classic.html`, { settle: 600 });
  await page.waitFor('Boolean(document.querySelector("#ymlyrics-button"))');

  const initial = await buttonInfo(page);
  checkEqual(initial.layout, "classic", "classic layout is detected");
  checkEqual(initial.state, "unavailable", "button starts disabled while there is no track");
  checkEqual(initial.disabled, true, "disabled attribute is set without a track");
  check(initial.label.length > 0 && initial.title === initial.label, "tooltip and accessible label are populated");
  checkEqual(initial.parentId, "classic-meta", "button is inserted into the player's right-hand controls");
  checkEqual(initial.previousId, "classic-volume", "button is inserted immediately after the volume control");
  checkEqual(initial.afterVolume, true, "the original volume wrapper is the previous sibling");
  checkEqual(initial.isLastChild, true, "the Genius button is the rightmost control");
  checkEqual(initial.volumeButtonExists, true, "the original mute button is still present");
  checkEqual(initial.volumeLeftOfButton, true, "the volume control is shifted to the left of Genius");
  checkEqual(initial.volumeGap, 16, "the button follows the player's 16px gap");
  checkEqual(initial.rightAligned, true, "the button aligns to the player's right padding");
  checkEqual(initial.rect[2], 64, "classic button width is 64px");
  checkEqual(initial.rect[3], 32, "classic button height matches the other controls");
  checkEqual(initial.ariaBusy, "false", "button is not marked busy before a lookup");

  const beforeIdleClick = await geniusTabs(serviceWorker);
  await page.evaluate('document.querySelector("#ymlyrics-button").click()');
  await sleep(300);
  checkEqual((await geniusTabs(serviceWorker)).length, beforeIdleClick.length, "clicking the disabled button opens no tab");

  await setMetadata(page, "Creep", "Radiohead");
  await waitForButtonState(page, "ready");
  const ready = await buttonInfo(page);
  checkEqual(ready.disabled, false, "button becomes enabled when a track is available");
  check(/Genius/.test(ready.label), "ready tooltip mentions Genius");

  apiMode = "exact";
  apiDelayMs = 800;
  const beforeExact = await geniusTabs(serviceWorker);
  apiRequests.length = 0;
  await page.evaluate('document.querySelector("#ymlyrics-button").click()');
  const loading = await buttonInfo(page);
  checkEqual(loading.state, "loading", "button shows a loading state while Genius is queried");
  checkEqual(loading.disabled, true, "button is locked while loading");
  checkEqual(loading.ariaBusy, "true", "aria-busy is exposed while loading");
  check(/Genius/.test(loading.label), "loading tooltip mentions Genius");

  const exactTab = await expectNewGeniusTab(serviceWorker, beforeExact);
  const exactUrl = new URL(exactTab.url);
  // Cloudflare may append a challenge token to the URL after the tab opens.
  checkEqual(exactUrl.origin + exactUrl.pathname, "https://genius.com/Radiohead-creep-lyrics", "an exact match opens the song page directly");
  await waitForButtonState(page, "ready");
  checkEqual((await buttonInfo(page)).disabled, false, "button unlocks again after opening a tab");
  checkEqual(apiRequests.at(-1).q, "Radiohead Creep", "Genius API is queried with artist and title");
  checkEqual(apiRequests.at(-1).perPage, "5", "the API requests the maximum allowed five search hints");
  checkEqual(apiRequests.at(-1).method, "GET", "search request uses GET");
  check(/Chrome/.test(apiRequests.at(-1).userAgent), "request comes from the browser network stack");
  await closeTab(serviceWorker, exactTab.id);
  apiDelayMs = 0;

  apiMode = "empty";
  await setMetadata(page, "No Lyrics Here", "Test Artist");
  const beforeNoMatch = await geniusTabs(serviceWorker);
  apiRequests.length = 0;
  await page.evaluate('document.querySelector("#ymlyrics-button").click()');
  const noMatchTab = await expectNewGeniusTab(serviceWorker, beforeNoMatch);
  const noMatchUrl = new URL(noMatchTab.url);
  checkEqual(noMatchUrl.origin + noMatchUrl.pathname, "https://genius.com/search", "no exact result opens the Genius search page");
  checkEqual(noMatchUrl.searchParams.get("q"), "Test Artist No Lyrics Here", "fallback query is artist + title");
  checkEqual(apiRequests.at(-1).q, "Test Artist No Lyrics Here", "fallback follows the same query sent to the API");
  await closeTab(serviceWorker, noMatchTab.id);
  await waitForButtonState(page, "ready");

  apiMode = "error";
  await setMetadata(page, "Error Song", "Error Artist");
  const beforeError = await geniusTabs(serviceWorker);
  apiRequests.length = 0;
  await page.evaluate('document.querySelector("#ymlyrics-button").click()');
  const errorTab = await expectNewGeniusTab(serviceWorker, beforeError);
  const errorUrl = new URL(errorTab.url);
  checkEqual(errorUrl.origin + errorUrl.pathname, "https://genius.com/search", "HTTP error still opens a useful search page");
  checkEqual(errorUrl.searchParams.get("q"), "Error Artist Error Song", "HTTP error fallback keeps artist + title");
  checkEqual(apiRequests.at(-1).q, "Error Artist Error Song", "the failing request was attempted for the new track");
  await closeTab(serviceWorker, errorTab.id);
  await waitForButtonState(page, "ready");

  apiMode = "empty";
  await page.evaluate(`(() => {
    navigator.mediaSession.metadata = null;
    document.getElementById("track-title").textContent = "Группа крови";
    document.getElementById("track-artist").textContent = "Кино";
    return true;
  })()`);
  await sleep(1200);
  const domState = await buttonInfo(page);
  checkEqual(domState.state, "ready", "player DOM is used when Media Session metadata is absent");
  const beforeDom = await geniusTabs(serviceWorker);
  apiRequests.length = 0;
  await page.evaluate('document.querySelector("#ymlyrics-button").click()');
  const domTab = await expectNewGeniusTab(serviceWorker, beforeDom);
  const domUrl = new URL(domTab.url);
  checkEqual(domUrl.origin + domUrl.pathname, "https://genius.com/search", "DOM fallback opens Genius search");
  checkEqual(domUrl.searchParams.get("q"), "Кино Группа крови", "Cyrillic artist + title survive URL encoding");
  checkEqual(apiRequests.at(-1).q, "Кино Группа крови", "Cyrillic query is sent to Genius correctly");
  await closeTab(serviceWorker, domTab.id);

  await page.evaluate(`(() => {
    navigator.mediaSession.metadata = null;
    document.getElementById("track-title").textContent = "";
    document.getElementById("track-artist").textContent = "";
    return true;
  })()`);
  await waitForButtonState(page, "unavailable");
  checkEqual((await buttonInfo(page)).disabled, true, "button becomes disabled again when the track disappears");

  console.log("\nVibe player");
  const vibePage = await browser.newPage();
  await vibePage.navigate(`${origin}/mock/vibe.html`, { settle: 600 });
  await vibePage.waitFor('Boolean(document.querySelector("#ymlyrics-button"))');
  const initialVibe = await vibeInfo(vibePage);
  checkEqual(initialVibe.layout, "vibe", "Vibe layout is detected");
  checkEqual(initialVibe.parentId, "vibe-root", "Vibe button is attached to the compact player root");
  checkEqual(initialVibe.isLastChild, true, "Vibe button is the last element of the player");
  checkEqual(initialVibe.position, "absolute", "Vibe button is positioned outside the player's flow");
  checkEqual(initialVibe.toRightOfProgress, true, "Vibe button is to the right of the player content");
  checkEqual(initialVibe.insideViewport, true, "Vibe button stays inside the player viewport");
  checkEqual(initialVibe.width, 48, "Vibe button is 48px wide");
  checkEqual(initialVibe.height, 48, "Vibe button is 48px tall");
  check(initialVibe.viewportWidth >= 1000, "Vibe test runs at desktop width");

  await setMetadata(vibePage, "Creep", "Radiohead");
  await waitForButtonState(vibePage, "ready");
  apiMode = "exact";
  const beforeVibeClick = await geniusTabs(serviceWorker);
  await vibePage.evaluate('document.querySelector("#ymlyrics-button").click()');
  const vibeTab = await expectNewGeniusTab(serviceWorker, beforeVibeClick);
  const vibeUrl = new URL(vibeTab.url);
  checkEqual(vibeUrl.origin + vibeUrl.pathname, "https://genius.com/Radiohead-creep-lyrics", "Vibe button opens the exact Genius song too");
  await closeTab(serviceWorker, vibeTab.id);

  await vibePage.send("Emulation.setDeviceMetricsOverride", {
    width: 900,
    height: 700,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await waitUntil(
    async () => !(await vibePage.evaluate('Boolean(document.querySelector("#ymlyrics-button"))')),
    { timeout: 3000, label: "Vibe button to hide at narrow width" },
  );
  passed += 1;
  console.log("  ✓ Vibe button is removed below the compact-layout breakpoint");
  await vibePage.send("Emulation.clearDeviceMetricsOverride");
  await vibePage.waitFor('Boolean(document.querySelector("#ymlyrics-button"))', { timeout: 3000 });
  passed += 1;
  console.log("  ✓ Vibe button returns after restoring desktop width");

  console.log("\nOther pages");
  await vibePage.navigate(`${origin}/mock/empty.html`, { settle: 400 });
  await sleep(250);
  checkEqual(await vibePage.evaluate('Boolean(document.querySelector("#ymlyrics-button"))'), false, "no button is injected on a page without a player");

  console.log(`\nE2E passed: ${passed} checks.`);
} finally {
  if (browser) await browser.close();
  await new Promise((resolveClose) => server.close(resolveClose));
  server.closeAllConnections?.();
  rmSync(tempDir, { recursive: true, force: true });
}
