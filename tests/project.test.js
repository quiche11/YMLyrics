import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const extensionDir = join(root, "extension");
const manifest = JSON.parse(readFileSync(join(extensionDir, "manifest.json"), "utf8"));
const packageJson = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

test("manifest is a minimal Manifest V3 extension with versions in sync", () => {
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.name, "__MSG_extensionName__");
  assert.equal(manifest.description, "__MSG_extensionDescription__");
  assert.equal(manifest.version, packageJson.version);
  assert.equal(manifest.default_locale, "en");
  assert.equal(manifest.background.type, "module");
  assert.deepEqual([...manifest.permissions].sort(), ["storage", "unlimitedStorage"]);
  assert.deepEqual(manifest.host_permissions, ["https://genius.com/*"]);
  assert.equal(manifest.action.default_popup, "popup/popup.html");
});

test("popup, database, and built-in data files exist and built-in JSON is valid", () => {
  const files = [
    "popup/popup.html",
    "popup/popup.css",
    "popup/popup.js",
    "src/mapping.js",
    "src/genius-page.js",
    "data/artists.json",
    "data/songs.json",
  ];
  for (const file of files) {
    assert.ok(existsSync(join(extensionDir, file)), file);
  }

  const artists = JSON.parse(readFileSync(join(extensionDir, "data/artists.json"), "utf8"));
  const songs = JSON.parse(readFileSync(join(extensionDir, "data/songs.json"), "utf8"));
  assert.ok(artists["рёбра.mp3"]);
  assert.equal(artists["рёбра.mp3"].geniusName, "Mp3-rebramp3");
  assert.equal(artists["рёбра.mp3"].geniusUrl, "https://genius.com/artists/Mp3-rebramp3");
  assert.ok(songs["Кино|Группа крови"]);
  assert.equal(songs["Кино|Группа крови"].geniusUrl, "https://genius.com/Kino-blood-type-lyrics");
});

test("content scripts only match Yandex Music domains and use the least access", () => {
  assert.equal(manifest.content_scripts.length, 1);
  const { matches, js, css, all_frames, run_at } = manifest.content_scripts[0];
  assert.equal(all_frames, false);
  assert.equal(run_at, "document_idle");
  assert.ok(matches.every((pattern) => pattern.startsWith("https://music.yandex.")));
  assert.ok(matches.includes("https://music.yandex.ru/*"));
  assert.ok(matches.includes("https://music.yandex.com/*"));
  assert.deepEqual(js, ["src/content.js"]);
  assert.deepEqual(css, ["src/content.css"]);
});

test("all files referenced by the manifest exist", () => {
  const files = [
    manifest.background.service_worker,
    ...Object.values(manifest.icons),
    ...Object.values(manifest.action.default_icon),
    ...manifest.content_scripts[0].js,
    ...manifest.content_scripts[0].css,
    manifest.action.default_popup,
    "popup/popup.css",
    "popup/popup.js",
    "data/artists.json",
    "data/songs.json",
  ];
  for (const file of files) {
    assert.ok(existsSync(join(extensionDir, file)), file);
  }
});

test("English and Russian locales cover the same keys and all are non-empty", () => {
  const load = (locale) =>
    JSON.parse(readFileSync(join(extensionDir, "_locales", locale, "messages.json"), "utf8"));
  const en = load("en");
  const ru = load("ru");
  assert.deepEqual(Object.keys(en).sort(), Object.keys(ru).sort());
  for (const key of ["extensionName", "extensionDescription", "actionTitle", "buttonTooltip"]) {
    assert.ok(en[key].message.length > 0, `en.${key}`);
    assert.ok(ru[key].message.length > 0, `ru.${key}`);
  }
});

test("documentation files needed for a public repository are present", () => {
  for (const file of [
    "README.md",
    "LICENSE",
    "CHANGELOG.md",
    "PRIVACY.md",
    ".gitignore",
    ".gitattributes",
    ".editorconfig",
    ".github/workflows/ci.yml",
    "docs/preview.png",
    "docs/preview-artist.png",
    "docs/preview-track.png",
    "docs/icon.svg",
    "docs/genius-wordmark.svg",
  ]) {
    assert.ok(existsSync(join(root, file)), file);
  }
});
