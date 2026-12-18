(() => {
  "use strict";

  const BUTTON_ID = "ymlyrics-button";
  const LOOKUP_MESSAGE = "ymlyrics:lookup";
  const TRIGGER_MESSAGE = "ymlyrics:trigger";
  const MAX_FIELD_LENGTH = 180;
  const VIBE_MIN_WIDTH = 1000;
  const POLL_INTERVAL_MS = 900;
  const ERROR_VISIBLE_MS = 4000;

  function getMessage(key, fallback) {
    try {
      return chrome.i18n.getMessage(key) || fallback;
    } catch {
      return fallback;
    }
  }

  const TEXT = Object.freeze({
    tooltip: getMessage("buttonTooltip", "Find lyrics for this song on Genius"),
    loading: getMessage("buttonTooltipLoading", "Searching Genius for lyrics…"),
    unavailable: getMessage("buttonTooltipUnavailable", "Select a track to find its lyrics"),
    error: getMessage("buttonTooltipError", "Couldn’t open Genius. Try again."),
  });

  let button = null;
  let lookingUp = false;
  let errorVisible = false;
  let errorTimer = 0;
  let scheduled = false;
  let track = { title: "", artist: "" };
  let trackKey = "";

  function cleanText(value) {
    return String(value ?? "")
      .replace(/\s+/gu, " ")
      .trim();
  }

  function clip(value) {
    return Array.from(value).slice(0, MAX_FIELD_LENGTH).join("");
  }

  function isVisible(element) {
    if (!(element instanceof Element) || !element.isConnected) return false;

    const style = getComputedStyle(element);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      style.visibility === "collapse"
    ) {
      return false;
    }

    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function findPlacement() {
    const volumes = [
      ...document.querySelectorAll('[class*="ChangeVolume_root"]'),
    ].filter(isVisible);

    for (const volume of volumes) {
      const vibeRoot = volume.closest('[class*="VibePlayerBar_root"]');

      if (vibeRoot) {
        if (
          window.innerWidth >= VIBE_MIN_WIDTH &&
          vibeRoot !== volume &&
          isVisible(vibeRoot)
        ) {
          return { kind: "vibe", container: vibeRoot, anchor: null };
        }
        continue;
      }

      const container = volume.parentElement;
      if (!container || !isVisible(container)) continue;
      if (!getComputedStyle(container).display.includes("flex")) continue;

      const hasSiblingButton = [...container.children].some(
        (child) => child.tagName === "BUTTON" && child !== button,
      );
      if (!hasSiblingButton) continue;

      return { kind: "classic", container, anchor: volume };
    }

    return null;
  }

  function stopPageEvent(event) {
    event.stopPropagation();
  }

  function createButton() {
    const element = document.createElement("button");
    element.id = BUTTON_ID;
    element.type = "button";
    element.className = "ymlyrics-button";
    element.dataset.ymlyrics = "true";
    element.dataset.state = "unavailable";
    element.disabled = true;
    element.innerHTML =
      typeof globalThis.__YMLYRICS_LOGO__ === "string"
        ? globalThis.__YMLYRICS_LOGO__
        : "";

    element.addEventListener("pointerdown", stopPageEvent);
    element.addEventListener("mousedown", stopPageEvent);
    element.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      void lookupLyrics();
    });

    return element;
  }

  function ensureButton(placement) {
    if (!button) button = createButton();

    if (button.dataset.layout !== placement.kind) {
      button.dataset.layout = placement.kind;
    }

    if (placement.kind === "classic") {
      if (
        button.parentElement !== placement.container ||
        button.previousElementSibling !== placement.anchor
      ) {
        placement.anchor.insertAdjacentElement("afterend", button);
      }
      return;
    }

    if (
      button.parentElement !== placement.container ||
      placement.container.lastElementChild !== button
    ) {
      placement.container.append(button);
    }
  }

  function getPlayerScope() {
    if (!button?.isConnected) return null;

    return (
      button.closest("section") ||
      button.closest(
        '[class*="PlayerBar_root"], [class*="PlayerBarDesktop"], [class*="VibePlayerBar_root"]',
      ) ||
      button.parentElement
    );
  }

  function readDomTrack() {
    const scope = getPlayerScope();
    if (!scope) return { title: "", artist: "" };

    let title = "";
    let artist = "";

    for (const link of scope.querySelectorAll('a[href*="/track/"]')) {
      if (!isVisible(link)) continue;
      const text = cleanText(link.innerText || link.textContent);
      if (text) {
        title = text;
        break;
      }
    }

    for (const link of scope.querySelectorAll('a[href*="/artist/"]')) {
      if (!isVisible(link)) continue;
      const text = cleanText(link.innerText || link.textContent);
      if (text) {
        artist = text;
        break;
      }
    }

    return { title, artist };
  }

  function similarTitle(left, right) {
    const clean = (value) =>
      cleanText(value)
        .toLocaleLowerCase()
        .replace(/\s+explicit$/u, "");
    return clean(left) === clean(right);
  }

  function readTrack() {
    const metadata = navigator.mediaSession?.metadata;
    let title = cleanText(metadata?.title);
    let artist = cleanText(metadata?.artist);
    const domTrack = readDomTrack();

    if (!title) title = domTrack.title;
    if (!artist && domTrack.artist && similarTitle(title, domTrack.title)) {
      artist = domTrack.artist;
    }

    return { title: clip(title), artist: clip(artist) };
  }

  function clearError() {
    if (errorTimer) {
      clearTimeout(errorTimer);
      errorTimer = 0;
    }
    errorVisible = false;
  }

  function syncTrack() {
    if (!button?.isConnected) return;

    const next = readTrack();
    const nextKey = `${next.title}\u0000${next.artist}`;
    if (nextKey === trackKey) return;

    track = next;
    trackKey = nextKey;
    clearError();
  }

  function setAttributeIfChanged(element, name, value) {
    if (element.getAttribute(name) !== value) {
      element.setAttribute(name, value);
    }
  }

  function applyButtonState() {
    if (!button) return;

    let state = "ready";
    let label = TEXT.tooltip;

    if (lookingUp) {
      state = "loading";
      label = TEXT.loading;
    } else if (!track.title) {
      state = "unavailable";
      label = TEXT.unavailable;
    } else if (errorVisible) {
      state = "error";
      label = TEXT.error;
    }

    const disabled = state === "unavailable" || state === "loading";
    if (button.disabled !== disabled) button.disabled = disabled;
    if (button.dataset.state !== state) button.dataset.state = state;

    setAttributeIfChanged(button, "title", label);
    setAttributeIfChanged(button, "aria-label", label);
    setAttributeIfChanged(button, "aria-busy", state === "loading" ? "true" : "false");
  }

  function showError() {
    errorVisible = true;
    if (errorTimer) clearTimeout(errorTimer);
    errorTimer = window.setTimeout(() => {
      errorTimer = 0;
      errorVisible = false;
      applyButtonState();
    }, ERROR_VISIBLE_MS);
    applyButtonState();
  }

  function lookupLyrics() {
    if (lookingUp) return;

    syncTrack();
    if (!track.title) {
      applyButtonState();
      return;
    }

    clearError();
    lookingUp = true;
    applyButtonState();

    const requestedTrack = { title: track.title, artist: track.artist };
    let request;

    try {
      request = chrome.runtime.sendMessage({
        type: LOOKUP_MESSAGE,
        track: requestedTrack,
      });
    } catch {
      request = Promise.reject(new Error("Extension context unavailable"));
    }

    Promise.resolve(request)
      .then((response) => {
        lookingUp = false;
        syncTrack();
        if (!response?.ok) {
          showError();
          return;
        }
        applyButtonState();
      })
      .catch(() => {
        lookingUp = false;
        syncTrack();
        showError();
      });
  }

  function reconcile() {
    scheduled = false;

    const placement = findPlacement();
    if (!placement) {
      if (button?.isConnected) button.remove();
      syncTrack();
      applyButtonState();
      return;
    }

    ensureButton(placement);
    syncTrack();
    applyButtonState();
  }

  function scheduleReconcile() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(reconcile);
  }

  function init() {
    reconcile();

    const observer = new MutationObserver(scheduleReconcile);
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });

    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message?.type !== TRIGGER_MESSAGE) return false;
      void lookupLyrics();
      sendResponse({ handled: true });
      return false;
    });

    window.addEventListener("resize", scheduleReconcile, { passive: true });
    window.addEventListener("pageshow", scheduleReconcile, { passive: true });
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) scheduleReconcile();
    });

    window.setInterval(() => {
      if (!document.hidden) reconcile();
    }, POLL_INTERVAL_MS);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();
