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
import { launchChrome } from "../tests/support/cdp.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const fixturesDir = join(root, "tests", "fixtures");
const tempDir = mkdtempSync(join(tmpdir(), "ymlyrics-preview-"));
const testExtensionDir = join(tempDir, "extension");
const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

const server = createServer((req, res) => {
  const pathname = new URL(req.url, "http://127.0.0.1").pathname;
  const name = pathname.startsWith("/mock/") ? pathname.slice("/mock/".length) : "";
  const filePath = resolve(fixturesDir, name);
  const type = contentTypes[extname(filePath)];

  if (dirname(filePath) !== resolve(fixturesDir) || !type) {
    res.writeHead(404).end("Not found");
    return;
  }

  try {
    res.writeHead(200, { "content-type": type }).end(readFileSync(filePath));
  } catch {
    res.writeHead(404).end("Not found");
  }
});

let browser;

try {
  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const origin = `http://127.0.0.1:${server.address().port}`;

  cpSync(join(root, "extension"), testExtensionDir, { recursive: true });
  const manifestPath = join(testExtensionDir, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.content_scripts[0].matches.push("http://127.0.0.1/*");
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  browser = await launchChrome({
    headless: true,
    width: 1600,
    height: 176,
    extensions: [testExtensionDir],
    extraArgs: ["--allow-file-access-from-files"],
  });
  const page = await browser.newPage();
  await page.send("Emulation.setDeviceMetricsOverride", {
    width: 1600,
    height: 176,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await page.navigate(`${origin}/mock/classic.html?demo=1`, { settle: 900 });
  await page.waitFor(
    'document.querySelector("#ymlyrics-button")?.dataset.state === "ready"',
    { timeout: 6000 },
  );
  await page.evaluate(`(() => {
    document.querySelector("main").style.display = "none";
    document.body.style.background = "#0c0c10";
    return true;
  })()`);
  await sleep(250);
  await page.screenshot(join(root, "docs", "preview.png"));
  console.log(`Rendered ${join(root, "docs", "preview.png")}`);
} finally {
  if (browser) await browser.close();
  await new Promise((resolveClose) => server.close(resolveClose));
  server.closeAllConnections?.();
  rmSync(tempDir, { recursive: true, force: true });
}
