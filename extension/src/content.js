(() => {
  "use strict";

  const PLAYER_BUTTON_ID = "ymlyrics-button";
  const ARTIST_BUTTON_ID = "ymlyrics-artist-button";
  const TRACK_BUTTON_ID = "ymlyrics-track-button";
  const LOOKUP_MESSAGE = "ymlyrics:lookup";
  const ARTIST_LOOKUP_MESSAGE = "ymlyrics:lookup-artist";
  const TRIGGER_MESSAGE = "ymlyrics:trigger";
  const MAX_FIELD_LENGTH = 180;
  const VIBE_MIN_WIDTH = 1000;
  const POLL_INTERVAL_MS = 900;
  const ERROR_VISIBLE_MS = 4000;
  const ICON_HTML = '<span class="ymlyrics-g" aria-hidden="true">G</span>';

  function getMessage(key, fallback) {
    try {
      return chrome.i18n.getMessage(key) || fallback;
    } catch {
      return fallback;
    }
  }

  const ERROR_LABEL = getMessage(
    "buttonTooltipError",
    "Couldn’t open Genius. Try again.",
  );

  const LABELS = Object.freeze({
    player: {
      ready: getMessage("buttonTooltip", "Find lyrics for this song on Genius"),
      loading: getMessage("buttonTooltipLoading", "Searching Genius for lyrics…"),
      unavailable: getMessage(
        "buttonTooltipUnavailable",
        "Select a track to find its lyrics",
      ),
      error: ERROR_LABEL,
    },
    artist: {
      ready: getMessage("artistButtonTooltip", "Find this artist on Genius"),
      loading: getMessage(
        "artistButtonLoading",
        "Searching Genius for the artist…",
      ),
      unavailable: getMessage(
        "artistButtonUnavailable",
        "Couldn’t determine the artist name",
      ),
      error: ERROR_LABEL,
    },
    trackCard: {
      ready: getMessage("buttonTooltip", "Find lyrics for this song on Genius"),
      loading: getMessage("buttonTooltipLoading", "Searching Genius for lyrics…"),
      unavailable: getMessage(
        "trackCardUnavailable",
        "Couldn’t read the track details",
      ),
      error: ERROR_LABEL,
    },
  });

  const controllers = [
    createController(PLAYER_BUTTON_ID, "player", LOOKUP_MESSAGE),
    createController(ARTIST_BUTTON_ID, "artist", ARTIST_LOOKUP_MESSAGE),
    createController(TRACK_BUTTON_ID, "track-card", LOOKUP_MESSAGE),
  ];

  let scheduled = false;

  function createController(id, kind, messageType) {
    return {
      id,
      kind,
      messageType,
      labels: kind === "artist" ? LABELS.artist : kind === "track-card" ? LABELS.trackCard : LABELS.player,
      element: null,
      container: null,
      placement: null,
      data: {},
      dataKey: null,
      lookingUp: false,
      errorVisible: false,
      errorTimer: 0,
    };
  }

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

  function findPlayerPlacement(controller) {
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
          return { layout: "vibe", container: vibeRoot, anchor: null };
        }
        continue;
      }

      const container = volume.parentElement;
      if (!container || !isVisible(container)) continue;
      if (!getComputedStyle(container).display.includes("flex")) continue;

      const hasSiblingButton = [...container.children].some(
        (child) => child.tagName === "BUTTON" && child !== controller.element,
      );
      if (!hasSiblingButton) continue;

      return { layout: "classic", container, anchor: volume };
    }

    return null;
  }

  function findArtistPlacement(controller) {
    const rows = [
      ...document.querySelectorAll('[class*="PageHeaderArtist_controls"]'),
    ].filter(isVisible);

    for (const row of rows) {
      const hasExistingButton = [...row.querySelectorAll("button")].some(
        (button) => button !== controller.element && isVisible(button),
      );
      if (!hasExistingButton) continue;

      const scope =
        row.closest('[class*="PageHeaderArtist_root"]') ??
        row.closest("main") ??
        document;
      const heading = [...scope.querySelectorAll("h1")].find(isVisible);
      const name = clip(cleanText(heading?.innerText || heading?.textContent));

      return {
        layout: "artist",
        container: row,
        anchor: null,
        data: { name },
      };
    }

    return null;
  }

  function findTrackCardPlacement(controller) {
    const containers = [
      ...document.querySelectorAll('[class*="TrackModalControls_controlsContainer"]'),
    ].filter(isVisible);

    for (const container of containers) {
      const root =
        container.closest('[class*="TrackModal_root"]') ??
        container.closest('[role="dialog"]');
      if (!root || !isVisible(root)) continue;

      const titleElement = root.querySelector('[class*="TrackModalTitle_title"]');
      const metaElement = root.querySelector('[class*="TrackModalTitle_meta"]');
      const title = clip(
        cleanText(titleElement?.innerText || titleElement?.textContent),
      );

      let artist = "";
      if (metaElement) {
        const artistLinks = [...metaElement.querySelectorAll("a")]
          .map((link) => cleanText(link.innerText || link.textContent))
          .filter(Boolean);
        artist = clip(
          artistLinks.length
            ? artistLinks.join(", ")
            : cleanText(metaElement.innerText || metaElement.textContent),
        );
      }

      const referenceButton = [...container.querySelectorAll("button")]
        .filter((button) => button !== controller.element && isVisible(button))
        .at(-1);
      const referenceWidth = referenceButton?.getBoundingClientRect().width || 40;
      const size = Math.round(Math.min(64, Math.max(32, referenceWidth)));

      return {
        layout: "track-card",
        container,
        anchor: null,
        data: { title, artist },
        size,
      };
    }

    return null;
  }

  function findPlacement(controller) {
    if (controller.kind === "artist") return findArtistPlacement(controller);
    if (controller.kind === "track-card") return findTrackCardPlacement(controller);
    return findPlayerPlacement(controller);
  }

  function getPlayerScope(controller) {
    if (!controller.element?.isConnected) return null;

    return (
      controller.element.closest("section") ||
      controller.element.closest(
        '[class*="PlayerBar_root"], [class*="PlayerBarDesktop"], [class*="VibePlayerBar_root"]',
      ) ||
      controller.element.parentElement
    );
  }

  function readDomTrack(controller) {
    const scope = getPlayerScope(controller);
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

  function readPlayerTrack(controller) {
    const metadata = navigator.mediaSession?.metadata;
    let title = cleanText(metadata?.title);
    let artist = cleanText(metadata?.artist);
    const domTrack = readDomTrack(controller);

    if (!title) title = domTrack.title;
    if (!artist && domTrack.artist && similarTitle(title, domTrack.title)) {
      artist = domTrack.artist;
    }

    return { title: clip(title), artist: clip(artist) };
  }

  function hasLookupData(controller) {
    if (controller.kind === "artist") return Boolean(controller.data.name);
    return Boolean(controller.data.title);
  }

  function dataKeyFor(controller, data) {
    if (controller.kind === "artist") return data.name || "";
    return `${data.title || ""}\u0000${data.artist || ""}`;
  }

  function clearError(controller) {
    if (controller.errorTimer) {
      clearTimeout(controller.errorTimer);
      controller.errorTimer = 0;
    }
    controller.errorVisible = false;
  }

  function showError(controller) {
    controller.errorVisible = true;
    if (controller.errorTimer) clearTimeout(controller.errorTimer);
    controller.errorTimer = window.setTimeout(() => {
      controller.errorTimer = 0;
      controller.errorVisible = false;
      applyButtonState(controller);
    }, ERROR_VISIBLE_MS);
    applyButtonState(controller);
  }

  function stopPageEvent(event) {
    event.stopPropagation();
  }

  function createElement(controller) {
    const element = document.createElement("button");
    element.id = controller.id;
    element.type = "button";
    element.className = "ymlyrics-button";
    element.dataset.ymlyrics = "true";
    element.dataset.state = "unavailable";
    element.disabled = true;
    element.innerHTML = ICON_HTML;

    element.addEventListener("pointerdown", stopPageEvent);
    element.addEventListener("mousedown", stopPageEvent);
    element.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      void requestLookup(controller);
    });

    return element;
  }

  function ensureElement(controller, placement) {
    if (!controller.element) controller.element = createElement(controller);
    const element = controller.element;

    if (controller.container && controller.container !== placement.container) {
      if (controller.kind === "artist") {
        controller.container.removeAttribute("data-ymlyrics-artist-row");
      }
    }

    if (element.dataset.layout !== placement.layout) {
      element.dataset.layout = placement.layout;
    }

    if (controller.kind === "artist") {
      placement.container.setAttribute("data-ymlyrics-artist-row", "true");
      if (
        element.parentElement !== placement.container ||
        placement.container.lastElementChild !== element
      ) {
        placement.container.append(element);
      }
      return;
    }

    if (controller.kind === "player") {
      if (placement.layout === "classic") {
        if (
          element.parentElement !== placement.container ||
          element.previousElementSibling !== placement.anchor
        ) {
          placement.anchor.insertAdjacentElement("afterend", element);
        }
      } else if (
        element.parentElement !== placement.container ||
        placement.container.lastElementChild !== element
      ) {
        placement.container.append(element);
      }
      return;
    }

    if (
      element.parentElement !== placement.container ||
      placement.container.lastElementChild !== element
    ) {
      placement.container.append(element);
    }

    const size = `${placement.size}px`;
    if (element.style.getPropertyValue("--ymlyrics-size") !== size) {
      element.style.setProperty("--ymlyrics-size", size);
    }
  }

  function cleanupArtistRows(activeRow) {
    for (const row of document.querySelectorAll("[data-ymlyrics-artist-row]")) {
      if (row !== activeRow) row.removeAttribute("data-ymlyrics-artist-row");
    }
  }

  function setAttributeIfChanged(element, name, value) {
    if (element.getAttribute(name) !== value) {
      element.setAttribute(name, value);
    }
  }

  function applyButtonState(controller) {
    const element = controller.element;
    if (!element) return;

    let state = "ready";
    let label = controller.labels.ready;

    if (controller.lookingUp) {
      state = "loading";
      label = controller.labels.loading;
    } else if (!hasLookupData(controller)) {
      state = "unavailable";
      label = controller.labels.unavailable;
    } else if (controller.errorVisible) {
      state = "error";
      label = controller.labels.error;
    }

    const disabled = state === "unavailable" || state === "loading";
    if (element.disabled !== disabled) element.disabled = disabled;
    if (element.dataset.state !== state) element.dataset.state = state;

    setAttributeIfChanged(element, "title", label);
    setAttributeIfChanged(element, "aria-label", label);
    setAttributeIfChanged(
      element,
      "aria-busy",
      state === "loading" ? "true" : "false",
    );
  }

  function applyPlacement(controller, placement) {
    if (!placement) {
      if (controller.kind === "artist" && controller.container) {
        controller.container.removeAttribute("data-ymlyrics-artist-row");
      }
      if (controller.element?.isConnected) controller.element.remove();

      controller.container = null;
      controller.placement = null;
      controller.data = {};
      controller.dataKey = null;
      clearError(controller);
      applyButtonState(controller);
      return;
    }

    ensureElement(controller, placement);
    controller.container = placement.container;
    controller.placement = placement;

    const data =
      controller.kind === "player"
        ? readPlayerTrack(controller)
        : placement.data;
    const key = dataKeyFor(controller, data);

    if (key !== controller.dataKey) {
      controller.data = data;
      controller.dataKey = key;
      clearError(controller);
    }

    applyButtonState(controller);
  }

  function sendLookup(controller) {
    if (controller.kind === "artist") {
      return chrome.runtime.sendMessage({
        type: controller.messageType,
        artist: controller.data.name,
      });
    }

    return chrome.runtime.sendMessage({
      type: controller.messageType,
      track: {
        title: controller.data.title,
        artist: controller.data.artist,
      },
    });
  }

  async function requestLookup(controller) {
    if (controller.lookingUp) return;

    reconcile();
    if (!hasLookupData(controller)) {
      applyButtonState(controller);
      return;
    }

    clearError(controller);
    controller.lookingUp = true;
    applyButtonState(controller);

    let request;
    try {
      request = sendLookup(controller);
    } catch {
      request = Promise.reject(new Error("Extension context unavailable"));
    }

    Promise.resolve(request)
      .then((response) => {
        controller.lookingUp = false;
        reconcile();
        if (!response?.ok) {
          showError(controller);
          return;
        }
        applyButtonState(controller);
      })
      .catch(() => {
        controller.lookingUp = false;
        reconcile();
        showError(controller);
      });
  }

  function reconcile() {
    scheduled = false;
    let activeArtistRow = null;

    for (const controller of controllers) {
      const placement = findPlacement(controller);
      applyPlacement(controller, placement);
      if (controller.kind === "artist" && placement) {
        activeArtistRow = placement.container;
      }
    }

    cleanupArtistRows(activeArtistRow);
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
      void requestLookup(controllers[0]);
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
