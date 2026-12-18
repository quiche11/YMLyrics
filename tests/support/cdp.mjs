import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import net from "node:net";

const DEFAULT_CHROME_PATHS = {
  win32: [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  ],
  darwin: ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"],
  linux: ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"],
};

export function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    ...(DEFAULT_CHROME_PATHS[process.platform] ?? []),
  ].filter(Boolean);
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) {
    throw new Error("Chrome not found. Set CHROME_PATH to a Chromium-based browser executable.");
  }
  return found;
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function poll(fn, { timeout = 15_000, interval = 100, label = "condition" } = {}) {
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

class CdpConnection {
  #nextId = 1;
  #pending = new Map();
  #listeners = new Map();

  constructor(webSocketUrl) {
    this.webSocketUrl = webSocketUrl;
  }

  async open() {
    this.socket = new WebSocket(this.webSocketUrl);
    await new Promise((resolve, reject) => {
      const onOpen = () => {
        cleanup();
        resolve();
      };
      const onError = (event) => {
        cleanup();
        reject(new Error(`CDP connection failed: ${event.message ?? "WebSocket error"}`));
      };
      const cleanup = () => {
        this.socket.removeEventListener("open", onOpen);
        this.socket.removeEventListener("error", onError);
      };
      this.socket.addEventListener("open", onOpen, { once: true });
      this.socket.addEventListener("error", onError, { once: true });
    });

    this.socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.id) {
        const pending = this.#pending.get(message.id);
        if (!pending) return;
        this.#pending.delete(message.id);
        if (message.error) {
          pending.reject(new Error(`${pending.method}: ${message.error.message}`));
        } else {
          pending.resolve(message.result);
        }
        return;
      }
      for (const listener of this.#listeners.get(message.method) ?? []) {
        listener(message.params);
      }
    });
    return this;
  }

  send(method, params = {}) {
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject, method });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method, listener) {
    const listeners = this.#listeners.get(method) ?? [];
    listeners.push(listener);
    this.#listeners.set(method, listeners);
    return () => {
      const remaining = (this.#listeners.get(method) ?? []).filter((item) => item !== listener);
      this.#listeners.set(method, remaining);
    };
  }

  waitForEvent(method, { predicate = () => true, timeout = 15_000 } = {}) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error(`Timed out waiting for CDP event ${method}`));
      }, timeout);
      const off = this.on(method, (params) => {
        if (!predicate(params)) return;
        clearTimeout(timer);
        off();
        resolve(params);
      });
    });
  }

  async evaluate(expression, { awaitPromise = true, returnByValue = true } = {}) {
    const result = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise,
      returnByValue,
      userGesture: true,
    });
    if (result.exceptionDetails) {
      const detail =
        result.exceptionDetails.exception?.description ?? result.exceptionDetails.text;
      throw new Error(`Evaluation failed: ${detail}`);
    }
    return result.result.value;
  }

  async waitFor(expression, options = {}) {
    return poll(
      async () => (await this.evaluate(expression)) || false,
      { label: expression.slice(0, 100), ...options },
    );
  }

  async navigate(url, { settle = 1500 } = {}) {
    const loaded = this.waitForEvent("Page.loadEventFired", { timeout: 30_000 }).catch(() => null);
    await this.send("Page.navigate", { url });
    await loaded;
    await sleep(settle);
  }

  async screenshot(path, { fullPage = false } = {}) {
    const { data } = await this.send("Page.captureScreenshot", {
      format: "png",
      fromSurface: true,
      captureBeyondViewport: fullPage,
    });
    const { writeFileSync } = await import("node:fs");
    writeFileSync(path, Buffer.from(data, "base64"));
  }

  close() {
    for (const { reject, method } of this.#pending.values()) {
      reject(new Error(`Connection closed while waiting for ${method}`));
    }
    this.#pending.clear();
    this.socket?.close();
  }
}

export async function launchChrome({
  headless = true,
  width = 1920,
  height = 1080,
  extensions = [],
  extraArgs = [],
  profileDir,
  startUrl = "about:blank",
} = {}) {
  const chromePath = findChrome();
  const port = await getFreePort();
  const ownsProfile = !profileDir;
  const resolvedProfile = profileDir ?? mkdtempSync(join(tmpdir(), "ymlyrics-chrome-"));
  const extensionPaths = extensions.map((item) => item.replaceAll("\\", "/"));
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${resolvedProfile}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-sync",
    "--disable-gpu",
    "--hide-scrollbars",
    "--force-device-scale-factor=1",
    `--window-size=${width},${height}`,
    ...(headless ? ["--headless=new"] : []),
    ...(extensionPaths.length
      ? [
          `--disable-extensions-except=${extensionPaths.join(",")}`,
          `--load-extension=${extensionPaths.join(",")}`,
        ]
      : []),
    ...extraArgs,
    startUrl,
  ];

  const child = spawn(chromePath, args, { stdio: "ignore", windowsHide: true });
  let exited = false;
  child.once("exit", () => {
    exited = true;
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  await poll(
    async () => {
      if (exited) throw new Error("Chrome exited before opening its debugging port");
      const response = await fetch(`${baseUrl}/json/version`);
      return response.ok;
    },
    { label: "Chrome DevTools endpoint", timeout: 20_000 },
  );

  async function listTargets() {
    return (await fetch(`${baseUrl}/json/list`)).json();
  }

  async function attachTo(target, { enablePage = true, enableRuntime = true } = {}) {
    const connection = new CdpConnection(target.webSocketDebuggerUrl);
    await connection.open();
    if (enablePage) await connection.send("Page.enable");
    if (enableRuntime) await connection.send("Runtime.enable");
    return connection;
  }

  async function newPage(url = "about:blank") {
    const response = await fetch(`${baseUrl}/json/new?${encodeURIComponent(url)}`, {
      method: "PUT",
    });
    if (!response.ok) throw new Error(`Cannot create Chrome tab: ${response.status}`);
    return attachTo(await response.json());
  }

  async function firstPage() {
    const target = await poll(
      async () => (await listTargets()).find((item) => item.type === "page"),
      { label: "a Chrome page target" },
    );
    return attachTo(target);
  }

  async function waitForTarget(predicate, options = {}) {
    return poll(
      async () => (await listTargets()).find(predicate),
      { label: "Chrome target", ...options },
    );
  }

  async function close() {
    try {
      if (process.platform === "win32" && child.pid) {
        spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true,
        });
      } else {
        child.kill("SIGTERM");
      }
    } catch {
      // The browser may already be gone.
    }
    await sleep(400);
    if (ownsProfile) {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        try {
          rmSync(resolvedProfile, { recursive: true, force: true });
          break;
        } catch {
          await sleep(300);
        }
      }
    }
  }

  return {
    baseUrl,
    port,
    profileDir: resolvedProfile,
    process: child,
    listTargets,
    attachTo,
    newPage,
    firstPage,
    waitForTarget,
    close,
  };
}
