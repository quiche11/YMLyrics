import {
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseBuiltinArtists,
  parseBuiltinSongs,
} from "../extension/src/mapping.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const extensionDir = join(root, "extension");
const manifestPath = join(extensionDir, "manifest.json");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const problems = [];

function requireTrue(condition, message) {
  if (!condition) problems.push(message);
}

requireTrue(manifest.manifest_version === 3, "manifest_version must be 3");
requireTrue(/^\d+\.\d+\.\d+$/.test(manifest.version), "manifest version must be semver");
requireTrue(manifest.version === pkg.version, "package.json and manifest versions differ");
requireTrue(manifest.default_locale === "en", "default_locale must be en");
requireTrue(manifest.background?.type === "module", "background service worker must be an ES module");

const expectedPermissions = ["storage", "unlimitedStorage"];
const actualPermissions = [...(manifest.permissions ?? [])].sort();
requireTrue(
  JSON.stringify(actualPermissions) === JSON.stringify([...expectedPermissions].sort()),
  "permissions must be exactly storage and unlimitedStorage",
);
requireTrue(
  JSON.stringify(manifest.host_permissions) === JSON.stringify(["https://genius.com/*"]),
  "host permissions should be limited to https://genius.com/*",
);
requireTrue(manifest.action?.default_popup === "popup/popup.html", "action.default_popup must point to popup/popup.html");
requireTrue(
  manifest.content_scripts?.length === 1,
  "exactly one content script entry expected",
);

const contentScript = manifest.content_scripts?.[0];
requireTrue(contentScript?.all_frames === false, "content script must not run in every iframe");
requireTrue(contentScript?.run_at === "document_idle", "content script should run at document_idle");
requireTrue(contentScript?.matches?.includes("https://music.yandex.ru/*"), "Yandex Music .ru is missing");
requireTrue(contentScript?.matches?.includes("https://music.yandex.com/*"), "Yandex Music .com is missing");
requireTrue(
  contentScript?.matches?.every((pattern) => pattern.startsWith("https://music.yandex.")),
  "content script matches must stay on Yandex Music",
);

const referencedFiles = new Set([
  manifest.background?.service_worker,
  ...Object.values(manifest.icons ?? {}),
  ...Object.values(manifest.action?.default_icon ?? {}),
  ...(contentScript?.js ?? []),
  ...(contentScript?.css ?? []),
  manifest.action?.default_popup,
  "popup/popup.css",
  "popup/popup.js",
  "src/mapping.js",
  "src/genius-page.js",
  "data/artists.json",
  "data/songs.json",
]);
for (const file of referencedFiles) {
  requireTrue(file && existsSync(join(extensionDir, file)), `missing extension file: ${file}`);
}

const locales = ["en", "ru"];
const localeMessages = {};
for (const locale of locales) {
  const path = join(extensionDir, "_locales", locale, "messages.json");
  requireTrue(existsSync(path), `missing locale: ${locale}`);
  if (existsSync(path)) localeMessages[locale] = JSON.parse(readFileSync(path, "utf8"));
}

const messageKeys = Object.keys(localeMessages.en ?? {}).sort();
requireTrue(
  JSON.stringify(messageKeys) === JSON.stringify(Object.keys(localeMessages.ru ?? {}).sort()),
  "en and ru locale keys differ",
);
for (const key of messageKeys) {
  requireTrue(
    typeof localeMessages.en[key]?.message === "string" && localeMessages.en[key].message.length > 0,
    `empty or malformed en message: ${key}`,
  );
  requireTrue(
    typeof localeMessages.ru[key]?.message === "string" && localeMessages.ru[key].message.length > 0,
    `empty or malformed ru message: ${key}`,
  );
}
for (const key of ["extensionName", "extensionDescription", "actionTitle", "popupTitle"]) {
  requireTrue(messageKeys.includes(key), `manifest/popup message key missing: ${key}`);
}

const popupHtmlPath = join(extensionDir, "popup", "popup.html");
const popupJsPath = join(extensionDir, "popup", "popup.js");
const popupHtml = readFileSync(popupHtmlPath, "utf8");
const popupJs = readFileSync(popupJsPath, "utf8");
const popupKeys = new Set();
for (const match of popupHtml.matchAll(/\bdata-i18n(?:-placeholder|-aria-label|-title)?="([^"]+)"/g)) {
  popupKeys.add(match[1]);
}
for (const match of popupJs.matchAll(/\bt\(\s*["']([^"']+)["']\s*\)/g)) {
  popupKeys.add(match[1]);
}
for (const key of popupKeys) {
  requireTrue(messageKeys.includes(key), `popup localization key missing: ${key}`);
}
requireTrue(
  !/<script(?![^>]*\bsrc=)[^>]*>/i.test(popupHtml),
  "popup.html must not contain inline scripts",
);
requireTrue(
  !/\son[a-z]+\s*=/i.test(popupHtml),
  "popup.html must not contain inline event handlers",
);

const builtinCounts = {};
for (const [kind, parser] of [
  ["artists", parseBuiltinArtists],
  ["songs", parseBuiltinSongs],
]) {
  const path = join(extensionDir, "data", `${kind}.json`);
  try {
    const raw = JSON.parse(readFileSync(path, "utf8"));
    requireTrue(raw && typeof raw === "object" && !Array.isArray(raw), `data/${kind}.json must be an object`);
    const parsed = parser(raw);
    requireTrue(
      parsed.length === Object.keys(raw).length,
      `data/${kind}.json contains invalid or skipped entries`,
    );
    builtinCounts[kind] = parsed.length;
  } catch (error) {
    problems.push(`data/${kind}.json is not valid JSON: ${error.message}`);
  }
}

function pngDimensions(buffer) {
  const signature = "89504e470d0a1a0a";
  if (buffer.subarray(0, 8).toString("hex") !== signature) return null;
  if (buffer.subarray(12, 16).toString("ascii") !== "IHDR") return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

for (const size of [16, 32, 48, 128]) {
  const relativePath = manifest.icons?.[String(size)];
  requireTrue(relativePath, `manifest icon ${size} is missing`);
  if (!relativePath) continue;
  const path = join(extensionDir, relativePath);
  if (!existsSync(path)) continue;
  const dimensions = pngDimensions(readFileSync(path));
  requireTrue(
    dimensions?.width === size && dimensions?.height === size,
    `icon${size}.png must be a ${size}x${size} PNG`,
  );
}

function walk(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = join(directory, entry.name);
    return entry.isDirectory() ? walk(fullPath) : [fullPath];
  });
}

for (const file of walk(extensionDir)) {
  const relativePath = relative(extensionDir, file);
  requireTrue(statSync(file).isFile(), `${relativePath} is not a regular file`);
  if (file.endsWith(".js")) {
    const code = readFileSync(file, "utf8");
    requireTrue(!code.includes("eval("), `${relativePath} contains eval()`);
    requireTrue(!code.includes("new Function("), `${relativePath} contains new Function()`);
    const insecureUrls = [...code.matchAll(/http:\/\/(?!www\.w3\.org\/)[^\s"'<>]+/g)];
    requireTrue(insecureUrls.length === 0, `${relativePath} contains an insecure HTTP URL`);
  }
}

if (problems.length) {
  console.error("Project check failed:");
  for (const problem of problems) console.error(` - ${problem}`);
  process.exitCode = 1;
} else {
  console.log(
    `Project check passed: manifest ${manifest.version}, ${messageKeys.length} localized messages, popup + ${builtinCounts.artists} built-in artists + ${builtinCounts.songs} built-in songs, ${referencedFiles.size} referenced files, 4 PNG icons.`,
  );
}
