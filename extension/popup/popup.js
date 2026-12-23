import {
  MappingValidationError,
  addUserArtist,
  addUserSong,
  buildEffectiveArtists,
  buildEffectiveSongs,
  deleteUserArtist,
  deleteUserSong,
  initializeUserStorage,
  loadBuiltinMappings,
  normalizeLookupText,
  readUserData,
  updateUserArtist,
  updateUserSong,
} from "../src/mapping.js";
import { safeGeniusUrl } from "../src/genius.js";

const METADATA_MESSAGE = "ymlyrics:genius-metadata";
const TOAST_VISIBLE_MS = 3200;
const AUTO_LOOKUP_DELAY_MS = 350;

const ICONS = Object.freeze({
  view:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z"/><circle cx="12" cy="12" r="2.6"/></svg>',
  open:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 13v6a1 1 0 01-1 1H5a1 1 0 01-1-1V7a1 1 0 011-1h6"/></svg>',
  edit:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L18.5 9.5a2.1 2.1 0 00-3-3L5 17v3z"/><path d="M14.5 7.5l3 3"/></svg>',
  trash:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13M10 11v6M14 11v6"/></svg>',
});

const ERROR_TEXT_KEYS = Object.freeze({
  required: "errorRequired",
  invalidUrl: "errorInvalidUrl",
  tooLong: "errorTooLong",
  duplicate: "errorDuplicate",
  notFound: "errorNotFound",
});

const AUTO_STATUS_TEXT_KEYS = Object.freeze({
  idle: "autoFillIdle",
  loading: "autoFillLoading",
  success: "autoFillSuccess",
  failed: "autoFillFailed",
  invalid: "autoFillInvalid",
});

const $ = (id) => document.getElementById(id);
const t = (key) => chrome.i18n.getMessage(key) || key;

const dom = {
  workspace: $("workspace"),
  tabs: [...document.querySelectorAll(".tab")],
  panels: { artists: $("panel-artists"), songs: $("panel-songs") },
  counts: { artists: $("artists-count"), songs: $("songs-count") },
  search: { artists: $("search-artists"), songs: $("search-songs") },
  clearSearch: { artists: $("clear-artists"), songs: $("clear-songs") },
  lists: { artists: $("artists-list"), songs: $("songs-list") },
  empty: {
    artists: { root: $("artists-empty"), title: $("artists-empty-title"), text: $("artists-empty-text") },
    songs: { root: $("songs-empty"), title: $("songs-empty-title"), text: $("songs-empty-text") },
  },

  artistForm: $("artist-form"),
  artistFormTitle: $("artist-form-title"),
  artistFormClose: $("artist-form-close"),
  artistFormNotice: $("artist-form-notice"),
  artistFormError: $("artist-form-error"),
  artistYandex: $("artist-yandex"),
  artistGenius: $("artist-genius"),
  artistUrl: $("artist-url"),
  artistYandexError: $("artist-yandex-error"),
  artistGeniusError: $("artist-genius-error"),
  artistUrlError: $("artist-url-error"),
  artistCancel: $("artist-cancel"),
  artistSubmit: $("artist-submit"),
  artistSubmitLabel: $("artist-submit").querySelector("span"),
  openArtistForm: $("open-artist-form"),

  songForm: $("song-form"),
  songFormTitle: $("song-form-title"),
  songFormClose: $("song-form-close"),
  songFormNotice: $("song-form-notice"),
  songFormError: $("song-form-error"),
  songUrl: $("song-url"),
  songAutofillStatus: $("song-autofill-status"),
  songAutofillText: $("song-autofill-text"),
  songUrlError: $("song-url-error"),
  songGeniusTitle: $("song-genius-title"),
  songGeniusTitleError: $("song-genius-title-error"),
  songGeniusArtist: $("song-genius-artist"),
  songGeniusArtistError: $("song-genius-artist-error"),
  songYandexTitle: $("song-yandex-title"),
  songYandexTitleError: $("song-yandex-title-error"),
  songYandexArtist: $("song-yandex-artist"),
  songYandexArtistError: $("song-yandex-artist-error"),
  songCancel: $("song-cancel"),
  songSubmit: $("song-submit"),
  songSubmitLabel: $("song-submit").querySelector("span"),
  openSongForm: $("open-song-form"),

  detailsDialog: $("details-dialog"),
  detailsTitle: $("details-title"),
  detailsClose: $("details-close"),
  detailsList: $("details-list"),
  detailsOpen: $("details-open"),
  detailsOk: $("details-ok"),

  confirmDialog: $("confirm-dialog"),
  confirmCancel: $("confirm-cancel"),
  confirmDelete: $("confirm-delete"),

  toast: $("toast"),
};

const FIELD_REFS = {
  artists: {
    yandexName: { input: dom.artistYandex, error: dom.artistYandexError },
    geniusName: { input: dom.artistGenius, error: dom.artistGeniusError },
    geniusUrl: { input: dom.artistUrl, error: dom.artistUrlError },
  },
  songs: {
    geniusUrl: { input: dom.songUrl, error: dom.songUrlError },
    geniusTitle: { input: dom.songGeniusTitle, error: dom.songGeniusTitleError },
    geniusArtist: { input: dom.songGeniusArtist, error: dom.songGeniusArtistError },
    yandexTitle: { input: dom.songYandexTitle, error: dom.songYandexTitleError },
    yandexArtist: { input: dom.songYandexArtist, error: dom.songYandexArtistError },
  },
};

const FORM_ERROR_REFS = {
  artists: dom.artistFormError,
  songs: dom.songFormError,
};

const state = {
  loaded: false,
  tab: "artists",
  search: { artists: "", songs: "" },
  user: { artists: [], songs: [] },
  builtin: { artists: [], songs: [] },
  effective: { artists: [], songs: [] },
  forms: {
    artists: { open: false, mode: "add", id: null, busy: false },
    songs: { open: false, mode: "add", id: null, busy: false },
  },
  songLookup: { seq: 0, timer: 0, current: null },
  deleteResolver: null,
  toastTimer: 0,
};

function localizeStatic() {
  const language = (chrome.i18n.getUILanguage?.() || "ru").toLowerCase();
  document.documentElement.lang = language.startsWith("ru") ? "ru" : "en";
  document.title = t("popupTitle");

  for (const node of document.querySelectorAll("[data-i18n]")) {
    node.textContent = t(node.dataset.i18n);
  }
  for (const node of document.querySelectorAll("[data-i18n-placeholder]")) {
    node.setAttribute("placeholder", t(node.dataset.i18nPlaceholder));
  }
  for (const node of document.querySelectorAll("[data-i18n-aria-label]")) {
    node.setAttribute("aria-label", t(node.dataset.i18nAriaLabel));
  }
  for (const node of document.querySelectorAll("[data-i18n-title]")) {
    node.setAttribute("title", t(node.dataset.i18nTitle));
  }
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function shortUrl(url) {
  return String(url).replace(/^https:\/\//u, "").replace(/\/$/u, "");
}

function showToast(message, type = "success") {
  if (!message) return;
  clearTimeout(state.toastTimer);
  dom.toast.textContent = message;
  dom.toast.dataset.type = type;
  dom.toast.hidden = false;
  state.toastTimer = window.setTimeout(() => {
    dom.toast.hidden = true;
  }, TOAST_VISIBLE_MS);
}

function errorText(code) {
  return t(ERROR_TEXT_KEYS[code] || "errorGeneric");
}

function setTab(tab, { focus = false } = {}) {
  state.tab = tab;
  for (const button of dom.tabs) {
    const active = button.dataset.tab === tab;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-selected", active ? "true" : "false");
    button.tabIndex = active ? 0 : -1;
    if (active && focus) button.focus();
  }
  for (const [name, panel] of Object.entries(dom.panels)) {
    panel.hidden = name !== tab;
  }
}

function matchesArtist(entry, query) {
  if (!query) return true;
  return normalizeLookupText(
    [entry.yandexName, entry.geniusName, entry.geniusUrl].join(" "),
  ).includes(query);
}

function matchesSong(entry, query) {
  if (!query) return true;
  return normalizeLookupText(
    [
      entry.yandexTitle,
      entry.yandexArtist,
      entry.geniusTitle,
      entry.geniusArtist,
      entry.geniusUrl,
    ].join(" "),
  ).includes(query);
}

function badgeFor(source) {
  const badge = el(
    "span",
    `badge ${source === "user" ? "badge-user" : "badge-builtin"}`,
    t(source === "user" ? "badgeUser" : "badgeBuiltin"),
  );
  return badge;
}

function actionButton(action, icon, label, danger = false) {
  const button = el("button", `card-action${danger ? " danger" : ""}`);
  button.type = "button";
  button.dataset.action = action;
  button.title = label;
  button.setAttribute("aria-label", label);
  button.innerHTML = ICONS[icon];
  return button;
}

function openLink(url, label) {
  const link = el("a", "card-action");
  link.dataset.action = "open";
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.title = label;
  link.setAttribute("aria-label", label);
  link.innerHTML = ICONS.open;
  return link;
}

function createActions(entry) {
  const actions = el("div", "card-actions");
  actions.append(actionButton("view", "view", t("view")));
  actions.append(openLink(entry.geniusUrl, t("openGenius")));
  actions.append(
    actionButton(
      "edit",
      "edit",
      entry.source === "builtin" ? t("overrideRecord") : t("edit"),
    ),
  );
  if (entry.source === "user") {
    actions.append(actionButton("delete", "trash", t("delete"), true));
  }
  return actions;
}

function createArtistCard(entry) {
  const card = el("article", "mapping-card");
  card.dataset.id = entry.id;
  card.dataset.source = entry.source;
  card.setAttribute("role", "listitem");

  const body = el("div", "card-body");
  const titleRow = el("div", "card-title-row");
  const title = el("div", "card-title", entry.yandexName);
  title.title = entry.yandexName;
  titleRow.append(title, badgeFor(entry.source));
  const subtitle = el("div", "card-subtitle", `→ ${entry.geniusName}`);
  subtitle.title = entry.geniusName;
  const meta = el("div", "card-meta", shortUrl(entry.geniusUrl));
  meta.title = entry.geniusUrl;
  body.append(titleRow, subtitle, meta);
  card.append(body, createActions(entry));
  return card;
}

function createSongCard(entry) {
  const card = el("article", "mapping-card");
  card.dataset.id = entry.id;
  card.dataset.source = entry.source;
  card.setAttribute("role", "listitem");

  const body = el("div", "card-body");
  const titleRow = el("div", "card-title-row");
  const title = el("div", "card-title", entry.yandexTitle);
  title.title = entry.yandexTitle;
  titleRow.append(title, badgeFor(entry.source));
  const subtitle = el(
    "div",
    "card-subtitle",
    `${entry.yandexArtist} → ${entry.geniusArtist}`,
  );
  subtitle.title = `${entry.yandexArtist} → ${entry.geniusArtist}`;
  const meta = el("div", "card-meta", `Genius: ${entry.geniusTitle}`);
  meta.title = `${entry.geniusTitle} — ${entry.geniusArtist}`;
  body.append(titleRow, subtitle, meta);
  card.append(body, createActions(entry));
  return card;
}

function renderCounts() {
  for (const kind of ["artists", "songs"]) {
    dom.counts[kind].textContent = state.loaded
      ? String(state.effective[kind].length)
      : "…";
  }
}

function renderList(kind) {
  const input = dom.search[kind];
  const clearButton = dom.clearSearch[kind];
  clearButton.hidden = !input.value;

  const empty = dom.empty[kind];
  const list = dom.lists[kind];
  const total = state.effective[kind].length;
  const query = normalizeLookupText(state.search[kind]);

  if (!state.loaded) {
    list.replaceChildren();
    empty.root.hidden = false;
    empty.title.textContent = t("loading");
    empty.text.textContent = "";
    return;
  }

  const items = state.effective[kind].filter((entry) =>
    kind === "artists" ? matchesArtist(entry, query) : matchesSong(entry, query),
  );

  if (!items.length) {
    list.replaceChildren();
    empty.root.hidden = false;
    if (total === 0) {
      empty.title.textContent = t(kind === "artists" ? "emptyArtistsTitle" : "emptySongsTitle");
      empty.text.textContent = t(kind === "artists" ? "emptyArtistsText" : "emptySongsText");
    } else {
      empty.title.textContent = t("noSearchTitle");
      empty.text.textContent = t("noSearchText");
    }
    return;
  }

  empty.root.hidden = true;
  list.replaceChildren(
    ...items.map((entry) => (kind === "artists" ? createArtistCard(entry) : createSongCard(entry))),
  );
}

function renderAll() {
  renderCounts();
  renderList("artists");
  renderList("songs");
}

async function refreshData() {
  const [builtin, user] = await Promise.all([loadBuiltinMappings(), readUserData()]);
  state.builtin = builtin;
  state.user = user;
  state.effective.artists = buildEffectiveArtists(user.artists, builtin.artists);
  state.effective.songs = buildEffectiveSongs(user.songs, builtin.songs);
  state.loaded = true;
  renderAll();
}

function clearFieldError(kind, field) {
  const refs = FIELD_REFS[kind][field];
  if (!refs) return;
  refs.input.removeAttribute("aria-invalid");
  refs.error.textContent = "";
  refs.error.hidden = true;
}

function clearFormError(kind) {
  const node = FORM_ERROR_REFS[kind];
  node.textContent = "";
  node.hidden = true;
}

function clearFormErrors(kind) {
  for (const field of Object.keys(FIELD_REFS[kind])) clearFieldError(kind, field);
  clearFormError(kind);
}

function showFormErrors(kind, error) {
  clearFormErrors(kind);
  if (!(error instanceof MappingValidationError)) {
    console.error("[YMLyrics] Could not save mapping", error);
    const message = t("errorSaveFailed");
    FORM_ERROR_REFS[kind].textContent = message;
    FORM_ERROR_REFS[kind].hidden = false;
    return;
  }

  let firstInvalid = null;
  for (const [field, code] of Object.entries(error.errors)) {
    if (field === "form") {
      FORM_ERROR_REFS[kind].textContent = errorText(code);
      FORM_ERROR_REFS[kind].hidden = false;
      continue;
    }
    const refs = FIELD_REFS[kind][field];
    if (!refs) continue;
    refs.error.textContent = errorText(code);
    refs.error.hidden = false;
    refs.input.setAttribute("aria-invalid", "true");
    if (!firstInvalid) firstInvalid = refs.input;
  }
  if (firstInvalid) firstInvalid.focus();
}

function setButtonBusy(button, busy) {
  button.disabled = busy;
  button.setAttribute("aria-busy", busy ? "true" : "false");
}

/* ---------- Details dialog ---------- */

function openDetails(kind, entry) {
  dom.detailsTitle.textContent = t(kind === "artists" ? "detailsArtistTitle" : "detailsSongTitle");
  const rows =
    kind === "artists"
      ? [
          [t("labelYandexArtist"), entry.yandexName],
          [t("labelGeniusArtist"), entry.geniusName],
          [t("labelArtistUrl"), entry.geniusUrl, true],
        ]
      : [
          [t("labelYandexTitle"), entry.yandexTitle],
          [t("labelYandexSongArtist"), entry.yandexArtist],
          [t("labelGeniusTitle"), entry.geniusTitle],
          [t("labelGeniusSongArtist"), entry.geniusArtist],
          [t("labelGeniusUrl"), entry.geniusUrl, true],
        ];
  rows.push([t("detailsSource"), t(entry.source === "user" ? "sourceUser" : "sourceBuiltin")]);

  dom.detailsList.replaceChildren();
  for (const [label, value, isUrl] of rows) {
    const row = el("div", "details-row");
    const term = el("dt", "", label);
    const description = el("dd");
    if (isUrl) {
      const link = el("a", "", value);
      link.href = value;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      description.append(link);
    } else {
      description.textContent = value;
    }
    row.append(term, description);
    dom.detailsList.append(row);
  }

  dom.detailsOpen.href = entry.geniusUrl;
  if (!dom.detailsDialog.open) dom.detailsDialog.showModal();
}

/* ---------- Delete confirmation ---------- */

function askDeleteConfirmation() {
  return new Promise((resolve) => {
    state.deleteResolver = resolve;
    dom.confirmDialog.returnValue = "cancel";
    dom.confirmDialog.showModal();
  });
}

async function requestDelete(kind, entry) {
  const confirmed = await askDeleteConfirmation();
  if (!confirmed) return;

  try {
    if (kind === "artists") await deleteUserArtist(entry.id);
    else await deleteUserSong(entry.id);

    if (state.forms[kind].id === entry.id) closeForm(kind);
    await refreshData();
    showToast(t("toastDeleted"));
  } catch (error) {
    const message =
      error instanceof MappingValidationError
        ? errorText(error.errors.form || "notFound")
        : t("errorSaveFailed");
    console.error("[YMLyrics] Could not delete mapping", error);
    showToast(message, "error");
  }
}

function handleListClick(event, kind) {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  const card = button.closest(".mapping-card");
  if (!card) return;

  const entry = state.effective[kind].find((item) => item.id === card.dataset.id);
  if (!entry) return;

  if (button.dataset.action === "view") openDetails(kind, entry);
  if (button.dataset.action === "edit") {
    openForm(kind, entry.source === "builtin" ? "override" : "edit", entry);
  }
  if (button.dataset.action === "delete") void requestDelete(kind, entry);
}

/* ---------- Forms ---------- */

function readArtistInput() {
  return {
    yandexName: dom.artistYandex.value,
    geniusName: dom.artistGenius.value,
    geniusUrl: dom.artistUrl.value,
  };
}

function readSongInput() {
  return {
    geniusUrl: dom.songUrl.value,
    geniusTitle: dom.songGeniusTitle.value,
    geniusArtist: dom.songGeniusArtist.value,
    yandexTitle: dom.songYandexTitle.value,
    yandexArtist: dom.songYandexArtist.value,
  };
}

function openForm(kind, mode, entry) {
  clearFormErrors(kind);
  setButtonBusy(kind === "artists" ? dom.artistSubmit : dom.songSubmit, false);

  if (kind === "artists") {
    state.forms.artists = { open: true, mode, id: mode === "edit" ? entry.id : null, busy: false };
    dom.artistFormTitle.textContent = t(mode === "edit" ? "editArtistTitle" : "newArtistTitle");
    dom.artistSubmitLabel.textContent = t(mode === "edit" ? "saveChanges" : "addArtist");
    dom.artistFormNotice.hidden = mode !== "override";
    dom.artistYandex.value = entry?.yandexName ?? "";
    dom.artistGenius.value = entry?.geniusName ?? "";
    dom.artistUrl.value = entry?.geniusUrl ?? "";
    dom.artistForm.hidden = false;
    dom.openArtistForm.hidden = true;
    dom.workspace.scrollTop = 0;
    dom.artistYandex.focus();
    return;
  }

  cancelSongLookup();
  state.forms.songs = { open: true, mode, id: mode === "edit" ? entry.id : null, busy: false };
  dom.songFormTitle.textContent = t(mode === "edit" ? "editSongTitle" : "newSongTitle");
  dom.songSubmitLabel.textContent = t(mode === "edit" ? "saveChanges" : "addSong");
  dom.songFormNotice.hidden = mode !== "override";
  dom.songUrl.value = entry?.geniusUrl ?? "";
  dom.songGeniusTitle.value = entry?.geniusTitle ?? "";
  dom.songGeniusArtist.value = entry?.geniusArtist ?? "";
  dom.songYandexTitle.value = entry?.yandexTitle ?? "";
  dom.songYandexArtist.value = entry?.yandexArtist ?? "";
  dom.songGeniusTitle.dataset.auto = "false";
  dom.songGeniusArtist.dataset.auto = "false";
  dom.songAutofillStatus.hidden = mode !== "add";
  dom.songAutofillStatus.dataset.state = "idle";
  dom.songAutofillText.textContent = t("autoFillIdle");
  dom.songForm.hidden = false;
  dom.openSongForm.hidden = true;
  dom.workspace.scrollTop = 0;
  dom.songUrl.focus();
}

function closeForm(kind) {
  clearFormErrors(kind);
  if (kind === "artists") {
    state.forms.artists = { open: false, mode: "add", id: null, busy: false };
    dom.artistForm.hidden = true;
    dom.openArtistForm.hidden = false;
    dom.artistForm.reset();
    dom.artistFormNotice.hidden = true;
    return;
  }

  cancelSongLookup();
  state.forms.songs = { open: false, mode: "add", id: null, busy: false };
  dom.songForm.hidden = true;
  dom.openSongForm.hidden = false;
  dom.songForm.reset();
  dom.songFormNotice.hidden = true;
  dom.songGeniusTitle.dataset.auto = "false";
  dom.songGeniusArtist.dataset.auto = "false";
  dom.songAutofillStatus.hidden = false;
  dom.songAutofillStatus.dataset.state = "idle";
  dom.songAutofillText.textContent = t("autoFillIdle");
}

async function submitArtistForm(event) {
  event.preventDefault();
  const formState = state.forms.artists;
  if (formState.busy) return;

  formState.busy = true;
  setButtonBusy(dom.artistSubmit, true);
  try {
    const input = readArtistInput();
    const editing = formState.mode === "edit" && formState.id;
    if (editing) {
      await updateUserArtist(formState.id, input);
    } else {
      await addUserArtist(input);
    }
    await refreshData();
    closeForm("artists");
    showToast(t(editing ? "toastArtistUpdated" : "toastArtistAdded"));
  } catch (error) {
    showFormErrors("artists", error);
  } finally {
    formState.busy = false;
    setButtonBusy(dom.artistSubmit, false);
  }
}

/* ---------- Song metadata autofill ---------- */

function setAutoFillStatus(status) {
  dom.songAutofillStatus.hidden = false;
  dom.songAutofillStatus.dataset.state = status;
  dom.songAutofillText.textContent = t(AUTO_STATUS_TEXT_KEYS[status] || "autoFillIdle");
}

function clearAutoFieldsIfAuto() {
  if (dom.songGeniusTitle.dataset.auto === "true") dom.songGeniusTitle.value = "";
  if (dom.songGeniusArtist.dataset.auto === "true") dom.songGeniusArtist.value = "";
}

function cancelSongLookup() {
  state.songLookup.seq += 1;
  clearTimeout(state.songLookup.timer);
  state.songLookup.timer = 0;
  state.songLookup.current = null;
}

function startSongMetadataLookup(seq, url) {
  const current = { seq, promise: null };
  current.promise = chrome.runtime
    .sendMessage({ type: METADATA_MESSAGE, url })
    .then((response) => {
      if (seq !== state.songLookup.seq) return;
      if (response?.ok && response.metadata) {
        if (dom.songGeniusTitle.dataset.auto === "true") {
          dom.songGeniusTitle.value = response.metadata.title;
          clearFieldError("songs", "geniusTitle");
        }
        if (dom.songGeniusArtist.dataset.auto === "true") {
          dom.songGeniusArtist.value = response.metadata.artist;
          clearFieldError("songs", "geniusArtist");
        }
        setAutoFillStatus("success");
      } else {
        clearAutoFieldsIfAuto();
        setAutoFillStatus("failed");
      }
    })
    .catch(() => {
      if (seq !== state.songLookup.seq) return;
      clearAutoFieldsIfAuto();
      setAutoFillStatus("failed");
    })
    .finally(() => {
      if (state.songLookup.current === current) state.songLookup.current = null;
    });

  state.songLookup.current = current;
  return current.promise;
}

function onSongUrlInput() {
  clearFieldError("songs", "geniusUrl");
  clearFormError("songs");

  state.songLookup.seq += 1;
  const seq = state.songLookup.seq;
  clearTimeout(state.songLookup.timer);
  state.songLookup.timer = 0;
  state.songLookup.current = null;

  dom.songGeniusTitle.dataset.auto = "true";
  dom.songGeniusArtist.dataset.auto = "true";

  const raw = dom.songUrl.value.trim();
  if (!raw) {
    clearAutoFieldsIfAuto();
    setAutoFillStatus("idle");
    return;
  }

  const url = safeGeniusUrl(raw);
  if (!url) {
    clearAutoFieldsIfAuto();
    setAutoFillStatus("invalid");
    return;
  }

  setAutoFillStatus("loading");
  state.songLookup.timer = window.setTimeout(() => {
    state.songLookup.timer = 0;
    startSongMetadataLookup(seq, url);
  }, AUTO_LOOKUP_DELAY_MS);
}

async function submitSongForm(event) {
  event.preventDefault();
  const formState = state.forms.songs;
  if (formState.busy) return;

  formState.busy = true;
  setButtonBusy(dom.songSubmit, true);
  try {
    if (state.songLookup.timer) {
      clearTimeout(state.songLookup.timer);
      state.songLookup.timer = 0;
      const url = safeGeniusUrl(dom.songUrl.value.trim());
      if (url) startSongMetadataLookup(state.songLookup.seq, url);
    }
    if (state.songLookup.current) {
      await state.songLookup.current.promise.catch(() => {});
    }
    if (state.forms.songs !== formState || !formState.open) return;

    const editing = formState.mode === "edit" && formState.id;
    const input = readSongInput();
    if (editing) {
      await updateUserSong(formState.id, input);
    } else {
      await addUserSong(input);
    }
    await refreshData();
    closeForm("songs");
    showToast(t(editing ? "toastSongUpdated" : "toastSongAdded"));
  } catch (error) {
    showFormErrors("songs", error);
  } finally {
    formState.busy = false;
    setButtonBusy(dom.songSubmit, false);
  }
}

/* ---------- Events ---------- */

function bindEvents() {
  for (const button of dom.tabs) {
    button.addEventListener("click", () => setTab(button.dataset.tab));
    button.addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const tabs = ["artists", "songs"];
      const current = tabs.indexOf(state.tab);
      let next = current;
      if (event.key === "ArrowLeft") next = (current - 1 + tabs.length) % tabs.length;
      if (event.key === "ArrowRight") next = (current + 1) % tabs.length;
      if (event.key === "Home") next = 0;
      if (event.key === "End") next = tabs.length - 1;
      setTab(tabs[next], { focus: true });
    });
  }

  for (const kind of ["artists", "songs"]) {
    dom.search[kind].addEventListener("input", () => {
      state.search[kind] = dom.search[kind].value;
      renderList(kind);
    });
    dom.clearSearch[kind].addEventListener("click", () => {
      dom.search[kind].value = "";
      state.search[kind] = "";
      renderList(kind);
      dom.search[kind].focus();
    });
    dom.lists[kind].addEventListener("click", (event) => handleListClick(event, kind));
  }

  dom.openArtistForm.addEventListener("click", () => openForm("artists", "add"));
  dom.openSongForm.addEventListener("click", () => openForm("songs", "add"));
  dom.artistForm.addEventListener("submit", submitArtistForm);
  dom.songForm.addEventListener("submit", submitSongForm);
  dom.artistCancel.addEventListener("click", () => closeForm("artists"));
  dom.artistFormClose.addEventListener("click", () => closeForm("artists"));
  dom.songCancel.addEventListener("click", () => closeForm("songs"));
  dom.songFormClose.addEventListener("click", () => closeForm("songs"));

  for (const kind of ["artists", "songs"]) {
    for (const [field, refs] of Object.entries(FIELD_REFS[kind])) {
      refs.input.addEventListener("input", () => {
        clearFieldError(kind, field);
        clearFormError(kind);
        if (kind === "songs" && (field === "geniusTitle" || field === "geniusArtist")) {
          refs.input.dataset.auto = "false";
        }
      });
    }
  }
  dom.songUrl.addEventListener("input", onSongUrlInput);

  dom.detailsClose.addEventListener("click", () => dom.detailsDialog.close());
  dom.detailsOk.addEventListener("click", () => dom.detailsDialog.close());
  dom.detailsDialog.addEventListener("click", (event) => {
    if (event.target === dom.detailsDialog) dom.detailsDialog.close();
  });

  dom.confirmCancel.addEventListener("click", () => dom.confirmDialog.close("cancel"));
  dom.confirmDelete.addEventListener("click", () => dom.confirmDialog.close("confirm"));
  dom.confirmDialog.addEventListener("close", () => {
    const resolve = state.deleteResolver;
    state.deleteResolver = null;
    if (resolve) resolve(dom.confirmDialog.returnValue === "confirm");
  });
  dom.confirmDialog.addEventListener("click", (event) => {
    if (event.target === dom.confirmDialog) dom.confirmDialog.close("cancel");
  });
}

async function init() {
  localizeStatic();
  bindEvents();
  setTab("artists");
  renderCounts();
  renderList("artists");
  renderList("songs");

  try {
    await initializeUserStorage();
    await refreshData();
  } catch (error) {
    console.error("[YMLyrics] Could not initialize the popup", error);
    state.loaded = true;
    state.effective = { artists: [], songs: [] };
    renderAll();
    showToast(t("errorGeneric"), "error");
  }
}

void init();
