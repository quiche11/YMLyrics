import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { launchChrome } from "../tests/support/cdp.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const sourcePath = join(root, "docs", "genius-wordmark.svg");
const source = readFileSync(sourcePath, "utf8");
const glyphPaths = [
  ...source.matchAll(/<path\b[^>]*\bd="([^"]+)"[^>]*\/>/gs),
]
  .slice(0, 3)
  .map((match) => match[1]);

if (glyphPaths.length !== 3) {
  throw new Error("Expected the stylized Genius G as the first three paths");
}

const iconSvg = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">',
  '  <rect x="0.75" y="0.75" width="126.5" height="126.5" rx="28" fill="#ffffff" stroke="#d4d4d4" stroke-width="1.5"/>',
  '  <g fill="#0b0b0c" transform="translate(20.6 23.7) scale(2.303)">',
  ...glyphPaths.map((path) => `    <path d="${path}"/>`),
  "  </g>",
  "</svg>",
  "",
].join("\n");

const docsDir = join(root, "docs");
const iconsDir = join(root, "extension", "icons");
mkdirSync(docsDir, { recursive: true });
mkdirSync(iconsDir, { recursive: true });
writeFileSync(join(docsDir, "icon.svg"), iconSvg, "utf8");

const html = [
  "<!doctype html>",
  '<html><head><meta charset="utf-8">',
  "<style>",
  "html, body { width: 100%; height: 100%; margin: 0; overflow: hidden; background: transparent; }",
  "svg { display: block; width: 100vw; height: 100vh; }",
  "</style></head><body>",
  iconSvg,
  "</body></html>",
].join("\n");

const browser = await launchChrome({ headless: true });
try {
  const page = await browser.newPage();
  await page.navigate(
    `data:text/html;charset=utf-8,${encodeURIComponent(html)}`,
    { settle: 300 },
  );
  await page.send("Emulation.setDefaultBackgroundColorOverride", {
    color: { r: 0, g: 0, b: 0, a: 0 },
  });

  for (const size of [16, 32, 48, 128]) {
    await page.send("Emulation.setDeviceMetricsOverride", {
      width: size,
      height: size,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await sleep(150);
    const { data } = await page.send("Page.captureScreenshot", {
      format: "png",
      fromSurface: true,
      omitBackground: true,
      clip: { x: 0, y: 0, width: size, height: size, scale: 1 },
    });
    const outputPath = join(iconsDir, `icon${size}.png`);
    writeFileSync(outputPath, Buffer.from(data, "base64"));
    console.log(`Rendered ${outputPath}`);
  }
} finally {
  await browser.close();
}
