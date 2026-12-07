import "@wterm/dom/css";
import "./style.css";
import { WTerm } from "@wterm/dom";
import {
  COLOR_PALETTES,
  getPaletteById,
  hexToRgba,
  paletteToWTermColors,
} from "./themes.js";
import {
  DEFAULT_BG_OPACITY,
  DEFAULT_BG_BLUR,
  loadLocalBackground,
  saveLocalBackground,
  clearLocalBackground,
  readImageFileAsDataUrl,
} from "./background-store.js";
import {
  attachTerminalLinks,
  hitTestTerminalLink,
  openExternalUrl,
} from "./terminal-links.js";
import { attachMobileTouchScroll } from "./mobile-scroll.js";

const STORAGE_THEME_KEY = "wterm.uiTheme";
const STORAGE_PALETTE_KEY = "wterm.colorPalette";
const STORAGE_LAYOUT_KEY = "wterm.tabLayout";
const STORAGE_COLLAPSED_KEY = "wterm.tabsCollapsed";
const STORAGE_SIDEBAR_WIDTH_KEY = "wterm.sidebarWidth";
const STORAGE_FONT_KEY = "wterm.fontSize";
const STORAGE_ACTIVE_SESSION_KEY = "wterm.activeSessionId";
const STORAGE_KEYBAR_KEY = "wterm.mobileKeybar";
const DEFAULT_SIDEBAR_WIDTH = 220;
const MIN_SIDEBAR_WIDTH = 140;
const MAX_SIDEBAR_WIDTH = 480;

const appEl = document.getElementById("app");
const tabbarEl = document.getElementById("tabbar");
const tabsEl = document.getElementById("tabs");
const newTabBtn = document.getElementById("btn-new-tab");
const sidebarResizerEl = document.getElementById("sidebar-resizer");
const toggleTabsBtn = document.getElementById("btn-toggle-tabs");
const activeTitleEl = document.getElementById("active-title");
const wrapEl = document.getElementById("terminal-wrap");
const terminalBgLayerEl = document.getElementById("terminal-bg-layer");
const terminalBgImageEl = document.getElementById("terminal-bg-image");
const mobileKeybarEl = document.getElementById("mobile-keybar");
const drawerBackdropEl = document.getElementById("drawer-backdrop");
const sizeEl = document.getElementById("term-size");
const reconnectBtn = document.getElementById("btn-reconnect");
const fontDecBtn = document.getElementById("btn-font-dec");
const fontIncBtn = document.getElementById("btn-font-inc");
const toggleKeybarBtn = document.getElementById("btn-toggle-keybar");
const settingsBtn = document.getElementById("btn-settings");
const settingsPopover = document.getElementById("settings-popover");
const moreSettingsBtn = document.getElementById("btn-more-settings");
const settingsPageTemplate = document.getElementById("settings-page-template");
const layoutOptionBtns = Array.from(settingsPopover.querySelectorAll("[data-layout-option]"));
const contextMenuEl = document.getElementById("tab-context-menu");
const ctxRenameBtn = document.getElementById("ctx-rename");
const ctxResetNameBtn = document.getElementById("ctx-reset-name");
const ctxCloseBtn = document.getElementById("ctx-close");
const ctxSepEl = contextMenuEl.querySelector(".context-menu-sep");
const termContextMenuEl = document.getElementById("term-context-menu");
const termCtxOpenLinkBtn = document.getElementById("term-ctx-open-link");
const termCtxCopyLinkBtn = document.getElementById("term-ctx-copy-link");
const termCtxLinkSepEl = document.getElementById("term-ctx-link-sep");
const termCtxCopyBtn = document.getElementById("term-ctx-copy");
const termCtxPasteBtn = document.getElementById("term-ctx-paste");
const termCtxSelectAllBtn = document.getElementById("term-ctx-select-all");
const toastEl = document.getElementById("toast");

const isMac =
  (navigator.userAgentData?.platform || "").toLowerCase() === "macos" ||
  /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent || "");

if (isMac) {
  for (const el of document.querySelectorAll("[data-alt-label]")) {
    el.textContent = "Option";
  }
}

const tabs = [];
let activeTab = null;
let settingsTab = null;
let settingsPageRefs = null;
let contextMenuTab = null;
let termContextTab = null;
let termContextLinkUrl = null;
let toastTimer = 0;
let fontSize = 14;
let currentUiTheme = "dark";
let currentPaletteId = "default";
let currentTabLayout = "horizontal";
let localBackground = null;
const systemLightQuery = window.matchMedia("(prefers-color-scheme: light)");
const mobileViewportQuery = window.matchMedia("(max-width: 768px)");
const coarsePointerQuery = window.matchMedia("(pointer: coarse)");
let mobileKeybarEnabled = false;
let stickyCtrl = false;
let stickyAlt = false;

async function fetchDisplaySettings() {
  const res = await fetch("/api/settings", { cache: "no-store" });
  if (!res.ok) throw new Error(`Failed to fetch display settings (${res.status})`);
  const data = await res.json();
  return data.settings && typeof data.settings === "object" ? data.settings : null;
}

async function saveServerDisplaySettings(patch) {
  try {
    await fetch("/api/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
  } catch {
    // Ignore transient network errors; cached locally until next sync.
  }
}

async function fetchSessions() {
  const res = await fetch("/api/sessions", { cache: "no-store" });
  if (!res.ok) throw new Error(`Failed to list sessions (${res.status})`);
  const data = await res.json();
  return Array.isArray(data.sessions) ? data.sessions : [];
}

async function createRemoteSession({ cols = 80, rows = 24 } = {}) {
  const res = await fetch("/api/sessions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cols, rows }),
  });
  if (!res.ok) throw new Error(`Failed to create session (${res.status})`);
  const data = await res.json();
  return data.session;
}

async function updateRemoteSessionTitle(sessionId, customTitle) {
  if (!sessionId) return;
  try {
    await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ customTitle }),
    });
  } catch {
    // Ignore transient network errors.
  }
}

async function deleteRemoteSession(sessionId) {
  if (!sessionId) return;
  try {
    await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`, {
      method: "DELETE",
    });
  } catch {
    // Ignore transient network errors.
  }
}

function resolveEffectiveUiTheme(theme) {
  if (theme === "light") return "light";
  if (theme === "system") return systemLightQuery.matches ? "light" : "dark";
  return "dark";
}

function syncSettingsPageState() {
  if (!settingsPageRefs) return;

  for (const btn of settingsPageRefs.themeOptionBtns) {
    const isSelected = btn.dataset.themeOption === currentUiTheme;
    btn.setAttribute("aria-checked", isSelected ? "true" : "false");
  }

  for (const btn of settingsPageRefs.layoutOptionBtns) {
    const isSelected = btn.dataset.layoutOption === currentTabLayout;
    btn.setAttribute("aria-checked", isSelected ? "true" : "false");
  }

  settingsPageRefs.fontValEl.textContent = `${fontSize}px`;

  for (const [id, btn] of settingsPageRefs.paletteOptionBtns.entries()) {
    btn.setAttribute("aria-checked", id === currentPaletteId ? "true" : "false");
  }

  const palette = getPaletteById(currentPaletteId);
  const hasBgImage = Boolean(localBackground?.dataUrl);

  const preview = settingsPageRefs.termPreviewEl;
  preview.style.setProperty(
    "--preview-bg",
    hasBgImage ? hexToRgba(palette.bg, localBackground.opacity) : palette.bg
  );
  preview.style.setProperty("--preview-fg", palette.fg);
  preview.style.setProperty("--preview-cursor", palette.cursor);
  for (let i = 1; i <= 6; i++) {
    preview.style.setProperty(`--preview-c${i}`, palette.colors[i]);
  }

  settingsPageRefs.termPreviewBgEl.hidden = !hasBgImage;
  if (hasBgImage) {
    settingsPageRefs.termPreviewBgEl.style.backgroundImage = `url("${localBackground.dataUrl.replace(/"/g, '\\"')}")`;
    settingsPageRefs.termPreviewBgEl.style.setProperty("--preview-bg-blur", `${localBackground.blur}px`);

    settingsPageRefs.bgUploadBtn.textContent = "Change image…";
    settingsPageRefs.bgClearBtn.hidden = false;
    settingsPageRefs.bgPreviewRow.hidden = false;
    settingsPageRefs.bgPreviewThumb.src = localBackground.dataUrl;
    settingsPageRefs.bgPreviewName.textContent = localBackground.name;
    settingsPageRefs.bgPreviewName.title = localBackground.name;
    settingsPageRefs.bgControlsEl.hidden = false;

    const opacityPct = Math.round(localBackground.opacity * 100);
    settingsPageRefs.bgOpacityRange.value = String(opacityPct);
    settingsPageRefs.bgOpacityValue.textContent = `${opacityPct}%`;
    settingsPageRefs.bgBlurRange.value = String(localBackground.blur);
    settingsPageRefs.bgBlurValue.textContent = `${localBackground.blur}px`;
  } else {
    settingsPageRefs.termPreviewBgEl.style.backgroundImage = "";
    settingsPageRefs.termPreviewBgEl.style.removeProperty("--preview-bg-blur");

    settingsPageRefs.bgUploadBtn.textContent = "Choose image…";
    settingsPageRefs.bgClearBtn.hidden = true;
    settingsPageRefs.bgPreviewRow.hidden = true;
    settingsPageRefs.bgPreviewThumb.removeAttribute("src");
    settingsPageRefs.bgPreviewName.textContent = "";
    settingsPageRefs.bgControlsEl.hidden = true;
  }
}

function setUiTheme(theme, { persist = true, persistServer = true } = {}) {
  const normalized = theme === "light" || theme === "system" ? theme : "dark";
  currentUiTheme = normalized;
  document.documentElement.dataset.theme = resolveEffectiveUiTheme(normalized);
  syncSettingsPageState();

  if (persist) {
    try {
      localStorage.setItem(STORAGE_THEME_KEY, normalized);
    } catch {
      // Ignore storage errors.
    }
  }

  if (persistServer) {
    saveServerDisplaySettings({ theme: normalized });
  }
}

systemLightQuery.addEventListener("change", () => {
  if (currentUiTheme === "system") {
    document.documentElement.dataset.theme = resolveEffectiveUiTheme("system");
  }
});

function applyPaletteToPane(paneEl, term = null) {
  const palette = getPaletteById(currentPaletteId);
  const hasBgImage = Boolean(localBackground?.dataUrl);

  if (term) {
    try {
      term.setThemeColors(paletteToWTermColors(palette));
    } catch {
      // Ignore if core is not ready yet.
    }
  }

  paneEl.classList.toggle("has-bg-image", hasBgImage);
  paneEl.style.setProperty("--term-bg-opaque", palette.bg);
  paneEl.style.setProperty(
    "--term-bg",
    hasBgImage ? hexToRgba(palette.bg, localBackground.opacity) : palette.bg
  );
  paneEl.style.setProperty("--term-fg", palette.fg);
  paneEl.style.setProperty("--term-cursor", palette.cursor);
  paneEl.style.setProperty("--term-selection-bg", palette.selection);

  for (let i = 0; i < palette.colors.length; i++) {
    paneEl.style.setProperty(`--term-color-${i}`, palette.colors[i]);
  }
}

function applyPaletteToAllPanes() {
  for (const tab of tabs) {
    if (tab.kind === "settings") continue;
    applyPaletteToPane(tab.paneEl, tab.term);
  }
  syncSettingsPageState();
}

function setColorPalette(paletteId, { persist = true, persistServer = true } = {}) {
  const palette = getPaletteById(paletteId);
  currentPaletteId = palette.id;

  applyPaletteToAllPanes();

  if (persist) {
    try {
      localStorage.setItem(STORAGE_PALETTE_KEY, currentPaletteId);
    } catch {
      // Ignore storage errors.
    }
  }

  if (persistServer) {
    saveServerDisplaySettings({ colorPalette: currentPaletteId });
  }
}

function buildPalettePickerInto(containerEl) {
  containerEl.replaceChildren();
  const btnMap = new Map();

  for (const palette of COLOR_PALETTES) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "palette-card";
    btn.setAttribute("role", "radio");
    btn.setAttribute("aria-checked", palette.id === currentPaletteId ? "true" : "false");
    btn.dataset.paletteOption = palette.id;
    btn.title = palette.name;

    const swatch = document.createElement("div");
    swatch.className = "palette-swatch";
    swatch.style.background = palette.bg;

    const dots = document.createElement("div");
    dots.className = "palette-dots";
    for (const idx of [1, 2, 4, 5]) {
      const dot = document.createElement("span");
      dot.className = "palette-dot";
      dot.style.background = palette.colors[idx];
      dots.appendChild(dot);
    }

    const fgBar = document.createElement("span");
    fgBar.className = "palette-fg-bar";
    fgBar.style.background = palette.fg;

    swatch.append(dots, fgBar);

    const nameEl = document.createElement("span");
    nameEl.className = "palette-name";
    nameEl.textContent = palette.name;

    btn.append(swatch, nameEl);
    btn.addEventListener("click", () => setColorPalette(palette.id));

    containerEl.appendChild(btn);
    btnMap.set(palette.id, btn);
  }

  return btnMap;
}

function applyLocalBackground(record) {
  localBackground = record;
  const hasImage = Boolean(record?.dataUrl);

  terminalBgLayerEl.hidden = !hasImage;
  if (hasImage) {
    terminalBgImageEl.style.backgroundImage = `url("${record.dataUrl.replace(/"/g, '\\"')}")`;
    terminalBgImageEl.style.setProperty("--term-bg-blur", `${record.blur}px`);
  } else {
    terminalBgImageEl.style.backgroundImage = "";
    terminalBgImageEl.style.removeProperty("--term-bg-blur");
  }

  applyPaletteToAllPanes();
}

function applyFontSizeToPane(paneEl) {
  const rowHeight = Math.ceil(fontSize * 1.25);
  paneEl.style.setProperty("--term-font-size", `${fontSize}px`);
  paneEl.style.setProperty("--term-row-height", `${rowHeight}px`);
}

function loadCachedDisplaySettings() {
  try {
    const savedTheme = localStorage.getItem(STORAGE_THEME_KEY);
    if (savedTheme) setUiTheme(savedTheme, { persist: false, persistServer: false });

    const savedPalette = localStorage.getItem(STORAGE_PALETTE_KEY);
    if (savedPalette) setColorPalette(savedPalette, { persist: false, persistServer: false });

    const savedFont = Number.parseInt(localStorage.getItem(STORAGE_FONT_KEY), 10);
    if (Number.isFinite(savedFont) && savedFont >= 10 && savedFont <= 28) {
      fontSize = savedFont;
    }
  } catch {
    // Ignore storage errors.
  }
}

function setTabLayout(layout, { persist = true, persistServer = true, refit = true } = {}) {
  const normalized = layout === "vertical" ? "vertical" : "horizontal";
  currentTabLayout = normalized;
  appEl.dataset.tabLayout = normalized;

  for (const btn of layoutOptionBtns) {
    const isSelected = btn.dataset.layoutOption === normalized;
    btn.setAttribute("aria-checked", isSelected ? "true" : "false");
  }
  syncDrawerBackdrop();
  syncSettingsPageState();

  if (persist) {
    try {
      localStorage.setItem(STORAGE_LAYOUT_KEY, normalized);
    } catch {
      // Ignore storage errors.
    }
  }

  if (persistServer) {
    saveServerDisplaySettings({ tabLayout: normalized });
  }

  if (refit && activeTab?.term) {
    requestAnimationFrame(() => {
      if (!activeTab?.term) return;
      updateTopbarForActive();
      schedulePtyResize(activeTab, 120);
    });
  }
}

function syncDrawerBackdrop() {
  const showBackdrop =
    mobileViewportQuery.matches &&
    currentTabLayout === "vertical" &&
    appEl.dataset.tabsCollapsed !== "true";
  drawerBackdropEl.hidden = !showBackdrop;
}

function setTabsCollapsed(collapsed, { persist = true, refit = true } = {}) {
  const isCollapsed = Boolean(collapsed);
  appEl.dataset.tabsCollapsed = isCollapsed ? "true" : "false";
  toggleTabsBtn.setAttribute("aria-pressed", isCollapsed ? "false" : "true");
  toggleTabsBtn.title = isCollapsed ? "Show tabs" : "Hide tabs";
  syncDrawerBackdrop();

  if (persist) {
    try {
      localStorage.setItem(STORAGE_COLLAPSED_KEY, isCollapsed ? "1" : "0");
    } catch {
      // Ignore storage errors.
    }
  }

  if (refit && activeTab?.term) {
    requestAnimationFrame(() => {
      if (!activeTab?.term) return;
      updateTopbarForActive();
      schedulePtyResize(activeTab, 120);
      activeTab.term.focus();
    });
  }
}

let sidebarWidth = DEFAULT_SIDEBAR_WIDTH;

function clampSidebarWidth(width) {
  const maxAllowed = Math.min(MAX_SIDEBAR_WIDTH, Math.floor(window.innerWidth * 0.5));
  return Math.max(MIN_SIDEBAR_WIDTH, Math.min(Math.max(MIN_SIDEBAR_WIDTH, maxAllowed), Math.round(width)));
}

function setSidebarWidth(width, { persist = true, refit = true } = {}) {
  sidebarWidth = clampSidebarWidth(width);
  appEl.style.setProperty("--sidebar-width", `${sidebarWidth}px`);

  if (persist) {
    try {
      localStorage.setItem(STORAGE_SIDEBAR_WIDTH_KEY, String(sidebarWidth));
    } catch {
      // Ignore storage errors.
    }
  }

  if (refit && activeTab?.term) {
    requestAnimationFrame(() => {
      if (!activeTab?.term) return;
      updateTopbarForActive();
      schedulePtyResize(activeTab, 120);
    });
  }
}

function loadSavedLayout() {
  let saved = "horizontal";
  let collapsed = false;
  let savedWidth = DEFAULT_SIDEBAR_WIDTH;
  try {
    saved = localStorage.getItem(STORAGE_LAYOUT_KEY) || "horizontal";
    collapsed = localStorage.getItem(STORAGE_COLLAPSED_KEY) === "1";
    const parsedWidth = Number.parseInt(localStorage.getItem(STORAGE_SIDEBAR_WIDTH_KEY), 10);
    if (Number.isFinite(parsedWidth)) {
      savedWidth = parsedWidth;
    }
  } catch {
    // Ignore storage errors.
  }
  if (mobileViewportQuery.matches && saved === "vertical") {
    collapsed = true;
  }
  setSidebarWidth(savedWidth, { persist: false, refit: false });
  setTabLayout(saved, { persist: false, persistServer: false, refit: false });
  setTabsCollapsed(collapsed, { persist: false, refit: false });
}

function updateStickyModButtons() {
  for (const btn of mobileKeybarEl.querySelectorAll("[data-mkey-mod]")) {
    const mod = btn.dataset.mkeyMod;
    const active = mod === "ctrl" ? stickyCtrl : mod === "alt" ? stickyAlt : false;
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  }
}

function clearStickyModifiers() {
  if (!stickyCtrl && !stickyAlt) return;
  stickyCtrl = false;
  stickyAlt = false;
  updateStickyModButtons();
}

function applyCtrlToChar(ch) {
  const code = ch.charCodeAt(0);
  if (code >= 97 && code <= 122) return String.fromCharCode(code - 96); // a-z
  if (code >= 65 && code <= 90) return String.fromCharCode(code - 64); // A-Z
  if (ch === "@" || ch === " ") return "\x00";
  if (ch === "[") return "\x1b";
  if (ch === "\\") return "\x1c";
  if (ch === "]") return "\x1d";
  if (ch === "^") return "\x1e";
  if (ch === "_") return "\x1f";
  if (ch === "?") return "\x7f";
  return ch;
}

function applyStickyModifiers(data) {
  if ((!stickyCtrl && !stickyAlt) || !data) return data;
  let out = data;
  if (stickyCtrl && out.length === 1) {
    out = applyCtrlToChar(out);
  }
  if (stickyAlt) {
    out = `\x1b${out}`;
  }
  clearStickyModifiers();
  return out;
}

function syncMobileKeybarVisibility() {
  const isTerminalActive = activeTab?.kind === "terminal";
  const shouldShow = mobileKeybarEnabled && isTerminalActive;
  mobileKeybarEl.hidden = !shouldShow;
  toggleKeybarBtn.setAttribute("aria-pressed", mobileKeybarEnabled ? "true" : "false");
  if (!shouldShow) {
    clearStickyModifiers();
  }
}

function setMobileKeybarEnabled(enabled, { persist = true, refit = true } = {}) {
  mobileKeybarEnabled = Boolean(enabled);
  syncMobileKeybarVisibility();

  if (persist) {
    try {
      localStorage.setItem(STORAGE_KEYBAR_KEY, mobileKeybarEnabled ? "1" : "0");
    } catch {
      // Ignore storage errors.
    }
  }

  if (refit && activeTab?.term) {
    requestAnimationFrame(() => {
      if (!activeTab?.term) return;
      updateTopbarForActive();
      schedulePtyResize(activeTab, 120);
      activeTab.term.focus();
    });
  }
}

function loadSavedMobileKeybar() {
  let saved = null;
  try {
    saved = localStorage.getItem(STORAGE_KEYBAR_KEY);
  } catch {
    // Ignore storage errors.
  }
  const initial =
    saved === "1"
      ? true
      : saved === "0"
        ? false
        : coarsePointerQuery.matches || mobileViewportQuery.matches;
  setMobileKeybarEnabled(initial, { persist: false, refit: false });
}

const MOBILE_KEY_SEQUENCES = {
  esc: "\x1b",
  tab: "\t",
  "ctrl-c": "\x03",
  left: "\x1b[D",
  down: "\x1b[B",
  up: "\x1b[A",
  right: "\x1b[C",
  home: "\x1b[H",
  end: "\x1b[F",
  pgup: "\x1b[5~",
  pgdn: "\x1b[6~",
  pipe: "|",
  slash: "/",
  tilde: "~",
  dash: "-",
};

async function handleMobileKey(key) {
  if (!activeTab || activeTab.closed || activeTab.kind !== "terminal") return;

  if (key === "paste") {
    clearStickyModifiers();
    if (navigator.clipboard?.readText) {
      try {
        const text = await navigator.clipboard.readText();
        pasteTextToTab(activeTab, text);
        activeTab.term?.focus();
        return;
      } catch {
        // Clipboard read denied or unavailable.
      }
    }
    showToast("Long-press inside terminal to paste");
    activeTab.term?.focus();
    return;
  }

  const seq = MOBILE_KEY_SEQUENCES[key];
  if (!seq) return;
  const payload = key === "ctrl-c" ? (clearStickyModifiers(), seq) : applyStickyModifiers(seq);
  sendJson(activeTab, { type: "input", data: payload });
  activeTab.term?.focus();
}

function setupMobileViewportSync() {
  const vv = window.visualViewport;
  if (!vv) return;

  let rafId = 0;
  const syncHeight = () => {
    rafId = 0;
    const height = Math.round(vv.height);
    if (height > 0) {
      document.documentElement.style.setProperty("--app-height", `${height}px`);
    }
    if (mobileViewportQuery.matches && window.scrollY !== 0) {
      window.scrollTo(0, 0);
    }
    if (activeTab?.term) {
      schedulePtyResize(activeTab, 120);
    }
  };

  const scheduleSync = () => {
    if (!rafId) rafId = requestAnimationFrame(syncHeight);
  };

  vv.addEventListener("resize", scheduleSync);
  vv.addEventListener("scroll", scheduleSync);
  syncHeight();
}

function setSettingsOpen(open) {
  settingsPopover.hidden = !open;
  settingsBtn.setAttribute("aria-expanded", open ? "true" : "false");
  if (!open) {
    activeTab?.term?.focus();
  }
}

function updateTopbarForActive() {
  if (!activeTab) {
    sizeEl.textContent = "--×--";
    reconnectBtn.hidden = true;
    activeTitleEl.textContent = "wterm";
    document.title = "wterm";
    return;
  }

  if (activeTab.kind === "settings") {
    sizeEl.textContent = "";
    reconnectBtn.hidden = true;
    activeTitleEl.textContent = "Settings";
    document.title = "Settings — wterm";
    return;
  }

  if (activeTab.term) {
    sizeEl.textContent = `${activeTab.term.cols}×${activeTab.term.rows}`;
  } else {
    sizeEl.textContent = "--×--";
  }

  reconnectBtn.hidden = activeTab.state !== "disconnected";
  const displayTitle = activeTab.title || "wterm";
  activeTitleEl.textContent = displayTitle;
  document.title = displayTitle;
}

function sendJson(tab, payload) {
  if (tab.ws && tab.ws.readyState === WebSocket.OPEN) {
    tab.ws.send(JSON.stringify(payload));
  }
}

function sendPtyResize(tab) {
  if (!tab || tab.closed || !tab.term) return;
  const cols = tab.term.cols;
  const rows = tab.term.rows;
  if (cols === tab.lastSentCols && rows === tab.lastSentRows) return;
  tab.lastSentCols = cols;
  tab.lastSentRows = rows;
  sendJson(tab, { type: "resize", cols, rows });
}

function schedulePtyResize(tab, delayMs = 150) {
  if (!tab || tab.closed) return;
  clearTimeout(tab.resizeTimer);
  tab.resizeTimer = setTimeout(() => {
    tab.resizeTimer = 0;
    sendPtyResize(tab);
  }, delayMs);
}

function setTabState(tab, state) {
  if (tab.closed) return;
  tab.state = state;
  tab.dotEl.dataset.state = state;
  if (tab === activeTab) {
    updateTopbarForActive();
  }
}

function renderTabTitle(tab) {
  if (tab.closed) return;
  tab.title = tab.customTitle || tab.shellTitle || tab.defaultTitle;
  tab.titleEl.textContent = tab.title;
  tab.tabEl.title = tab.title;
  if (tab === activeTab) {
    activeTitleEl.textContent = tab.title;
    document.title = tab.title;
  }
}

function setShellTitle(tab, title) {
  if (tab.closed) return;
  tab.shellTitle = title || "";
  renderTabTitle(tab);
}

function showToast(message, durationMs = 2400) {
  toastEl.classList.remove("toast-interactive");
  toastEl.textContent = message;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.hidden = true;
  }, durationMs);
}

function showClipboardFallbackToast(text) {
  toastEl.classList.add("toast-interactive");
  toastEl.replaceChildren();

  const label = document.createElement("span");
  label.textContent = "Clipboard ready";

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "btn btn-primary toast-action";
  btn.textContent = "Copy";
  btn.addEventListener("click", async () => {
    const ok = await copyText(text);
    showToast(ok ? "Copied to clipboard" : "Copy blocked by browser");
    activeTab?.term?.focus();
  });

  toastEl.append(label, btn);
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.classList.remove("toast-interactive");
    toastEl.hidden = true;
  }, 8000);
}

async function handleRemoteClipboardWrite(text) {
  if (!text) return;
  const ok = await copyText(text);
  if (ok) {
    showToast("Copied to clipboard", 1800);
  } else {
    showClipboardFallbackToast(text);
  }
}

async function copyText(text) {
  if (!text) return false;
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback (e.g. non-HTTPS LAN origins).
    }
  }
  const prevActive = document.activeElement;
  const helper = document.createElement("textarea");
  helper.value = text;
  helper.setAttribute("readonly", "");
  helper.style.position = "fixed";
  helper.style.left = "-9999px";
  helper.style.top = "0";
  document.body.appendChild(helper);
  helper.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  helper.remove();
  if (prevActive instanceof HTMLElement && document.contains(prevActive)) {
    prevActive.focus({ preventScroll: true });
  }
  return ok;
}

function getTabSelectionText(tab) {
  if (!tab?.term) return "";
  const termText = tab.term.getSelectionText();
  if (termText) return termText;
  const sel = window.getSelection();
  return sel ? sel.toString() : "";
}

function formatPastePayload(tab, text) {
  const bracketed = Boolean(tab.term?.bridge?.bracketedPaste?.());
  if (bracketed) {
    // Strip ESC bytes so clipboard text cannot break out of bracketed paste mode,
    // and normalize CRLF/CR to LF so multiline commands stay in a single paste block.
    const safe = text.replace(/\x1b/g, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    return `\x1b[200~${safe}\x1b[201~`;
  }
  return text.replace(/\r\n/g, "\r").replace(/\n/g, "\r");
}

function pasteTextToTab(tab, text) {
  if (!tab || tab.closed || !text) return;
  const payload = formatPastePayload(tab, text);
  tab.term?.clearSelection();
  sendJson(tab, { type: "input", data: payload });
}

function closeContextMenu() {
  contextMenuEl.hidden = true;
  contextMenuTab = null;
}

function closeTermContextMenu() {
  termContextMenuEl.hidden = true;
  termContextTab = null;
  termContextLinkUrl = null;
}

function positionMenu(menuEl, clientX, clientY) {
  menuEl.hidden = false;
  const menuRect = menuEl.getBoundingClientRect();
  const maxX = Math.max(8, window.innerWidth - menuRect.width - 8);
  const maxY = Math.max(8, window.innerHeight - menuRect.height - 8);
  menuEl.style.left = `${Math.min(clientX, maxX)}px`;
  menuEl.style.top = `${Math.min(clientY, maxY)}px`;
}

function openContextMenu(tab, clientX, clientY) {
  setSettingsOpen(false);
  closeTermContextMenu();
  contextMenuTab = tab;
  const isSettings = tab.kind === "settings";
  ctxRenameBtn.hidden = isSettings;
  ctxResetNameBtn.hidden = isSettings || !tab.customTitle;
  if (ctxSepEl) ctxSepEl.hidden = isSettings;
  positionMenu(contextMenuEl, clientX, clientY);
}

function openTermContextMenu(tab, clientX, clientY, linkUrl = null) {
  setSettingsOpen(false);
  closeContextMenu();
  termContextTab = tab;
  termContextLinkUrl = linkUrl;
  const hasLink = Boolean(linkUrl);
  termCtxOpenLinkBtn.hidden = !hasLink;
  termCtxCopyLinkBtn.hidden = !hasLink;
  termCtxLinkSepEl.hidden = !hasLink;
  const hasSelection = getTabSelectionText(tab).length > 0;
  termCtxCopyBtn.disabled = !hasSelection;
  positionMenu(termContextMenuEl, clientX, clientY);
}

function startRenameTab(tab) {
  if (!tab || tab.closed) return;
  if (tab.tabEl.querySelector(".tab-rename-input")) return;

  const input = document.createElement("input");
  input.type = "text";
  input.className = "tab-rename-input";
  input.value = tab.customTitle || tab.title;
  input.setAttribute("aria-label", "Rename tab");

  tab.titleEl.hidden = true;
  tab.tabEl.insertBefore(input, tab.titleEl);
  input.focus();
  input.select();

  let finished = false;
  const finish = (commit) => {
    if (finished) return;
    finished = true;
    const nextName = input.value.trim();
    input.remove();
    tab.titleEl.hidden = false;
    if (commit && !tab.closed) {
      tab.customTitle = nextName || null;
      renderTabTitle(tab);
      updateRemoteSessionTitle(tab.sessionId, tab.customTitle);
    }
    activeTab?.term?.focus();
  };

  input.addEventListener("click", (event) => event.stopPropagation());
  input.addEventListener("mousedown", (event) => event.stopPropagation());
  input.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.key === "Enter") {
      event.preventDefault();
      finish(true);
    } else if (event.key === "Escape") {
      event.preventDefault();
      finish(false);
    }
  });
  input.addEventListener("blur", () => finish(true));
}

function connectTab(tab, { resetBeforeReplay = false } = {}) {
  if (tab.closed || !tab.term || !tab.sessionId) return;

  if (tab.ws) {
    try {
      tab.ws.close();
    } catch {
      // Ignore close errors.
    }
    tab.ws = null;
  }

  if (resetBeforeReplay) {
    tab.term.write("\x1bc");
  }

  setTabState(tab, "connecting");

  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  const url = `${protocol}//${location.host}/ws?id=${encodeURIComponent(tab.sessionId)}&cols=${tab.term.cols}&rows=${tab.term.rows}`;

  const ws = new WebSocket(url);
  ws.binaryType = "arraybuffer";
  tab.ws = ws;

  ws.addEventListener("open", () => {
    if (tab.closed || tab.ws !== ws) return;
    tab.exited = false;
    tab.lastSentCols = tab.term.cols;
    tab.lastSentRows = tab.term.rows;
    setTabState(tab, "connected");
    if (tab === activeTab) {
      tab.term.focus();
    }
  });

  ws.addEventListener("message", (event) => {
    if (tab.closed || tab.ws !== ws) return;

    if (event.data instanceof ArrayBuffer) {
      tab.term.write(new Uint8Array(event.data));
      return;
    }

    try {
      const msg = JSON.parse(event.data);
      if (msg.type === "exit") {
        tab.exited = true;
        tab.term.write(`\r\n\x1b[90m[Process exited with code ${msg.code ?? 0}]\x1b[0m\r\n`);
      } else if (msg.type === "clipboard" && typeof msg.text === "string") {
        if (tab === activeTab) {
          handleRemoteClipboardWrite(msg.text);
        }
      } else if (msg.type === "session" && msg.session) {
        tab.sessionId = msg.session.id;
        tab.defaultTitle = msg.session.defaultTitle || tab.defaultTitle;
        if (msg.session.customTitle !== undefined) {
          tab.customTitle = msg.session.customTitle;
        }
        renderTabTitle(tab);
      }
    } catch {
      tab.term.write(String(event.data));
    }
  });

  ws.addEventListener("close", (event) => {
    if (tab.closed || tab.ws !== ws) return;
    if (event.code === 4004) {
      tab.exited = true;
    }
    setTabState(tab, "disconnected");
  });

  ws.addEventListener("error", () => {
    if (tab.closed || tab.ws !== ws) return;
    setTabState(tab, "disconnected");
  });
}

function activateTab(tab) {
  if (!tab || tab.closed || tab === activeTab) return;

  if (activeTab && !activeTab.closed) {
    activeTab.tabEl.classList.remove("active");
    activeTab.tabEl.setAttribute("aria-selected", "false");
    activeTab.paneEl.classList.remove("active");
    activeTab.term?.setRenderingPaused(true);
  }

  activeTab = tab;
  try {
    if (tab.kind !== "settings" && tab.sessionId) {
      localStorage.setItem(STORAGE_ACTIVE_SESSION_KEY, tab.sessionId);
    }
  } catch {
    // Ignore storage errors.
  }

  tab.tabEl.classList.add("active");
  tab.tabEl.setAttribute("aria-selected", "true");
  tab.paneEl.classList.add("active");
  tab.tabEl.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });

  if (tab.term) {
    tab.term.setRenderingPaused(false);
    schedulePtyResize(tab, 50);
    tab.term.focus();
  }

  if (mobileViewportQuery.matches && currentTabLayout === "vertical" && appEl.dataset.tabsCollapsed !== "true") {
    setTabsCollapsed(true, { persist: false, refit: false });
  }

  syncMobileKeybarVisibility();
  updateTopbarForActive();
}

function closeTab(tab) {
  if (tab.closed) return;
  const idx = tabs.indexOf(tab);
  if (idx === -1) return;

  tab.closed = true;
  clearTimeout(tab.resizeTimer);
  tabs.splice(idx, 1);

  if (tab === settingsTab) {
    settingsTab = null;
    settingsPageRefs = null;
  }

  if (tab.kind !== "settings" && tab.sessionId && !tab.exited) {
    deleteRemoteSession(tab.sessionId);
  }

  if (tab.ws) {
    try {
      tab.ws.close();
    } catch {
      // Ignore close errors.
    }
    tab.ws = null;
  }

  if (tab.term) {
    try {
      tab.term.destroy();
    } catch {
      // Ignore destroy errors.
    }
    tab.term = null;
  }

  tab.tabEl.remove();
  tab.paneEl.remove();

  if (activeTab === tab) {
    activeTab = null;
    if (tabs.length > 0) {
      const next = tabs[Math.min(idx, tabs.length - 1)];
      activateTab(next);
    } else {
      createNewTab();
    }
  }
}

async function openTabForSession(sessionInfo, { activate = true } = {}) {
  const defaultTitle = sessionInfo.defaultTitle || "Shell";
  const customTitle = sessionInfo.customTitle || null;
  const initialTitle = customTitle || defaultTitle;

  const tabEl = document.createElement("div");
  tabEl.className = "tab";
  tabEl.setAttribute("role", "tab");
  tabEl.setAttribute("aria-selected", "false");
  tabEl.title = initialTitle;

  const dotEl = document.createElement("span");
  dotEl.className = "status-dot";
  dotEl.dataset.state = "connecting";

  const titleEl = document.createElement("span");
  titleEl.className = "tab-title";
  titleEl.textContent = initialTitle;

  const closeEl = document.createElement("button");
  closeEl.className = "tab-close";
  closeEl.type = "button";
  closeEl.title = "Close tab";
  closeEl.setAttribute("aria-label", `Close ${initialTitle}`);
  closeEl.textContent = "×";

  tabEl.append(dotEl, titleEl, closeEl);
  tabsEl.appendChild(tabEl);

  const paneEl = document.createElement("div");
  paneEl.className = "terminal-pane";
  applyFontSizeToPane(paneEl);
  applyPaletteToPane(paneEl);
  wrapEl.appendChild(paneEl);

  const tab = {
    kind: "terminal",
    sessionId: sessionInfo.id,
    defaultTitle,
    shellTitle: "",
    customTitle,
    title: initialTitle,
    state: "connecting",
    exited: false,
    lastSentCols: 0,
    lastSentRows: 0,
    resizeTimer: 0,
    tabEl,
    dotEl,
    titleEl,
    paneEl,
    term: null,
    ws: null,
    closed: false,
  };

  tabs.push(tab);

  attachTerminalLinks(paneEl, () => tab.term, { isMac });
  attachMobileTouchScroll(paneEl, () => tab.term, (data) => {
    sendJson(tab, { type: "input", data });
  });

  paneEl.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    event.stopPropagation();
    const hit = hitTestTerminalLink(paneEl, event.target, event.clientX, event.clientY);
    openTermContextMenu(tab, event.clientX, event.clientY, hit?.url || null);
  });

  paneEl.addEventListener(
    "keydown",
    (event) => {
      if (event.altKey || event.metaKey || !event.ctrlKey || !event.shiftKey) return;
      const key = event.key.toLowerCase();

      if (key === "c") {
        const selected = getTabSelectionText(tab);
        if (selected) {
          event.preventDefault();
          event.stopPropagation();
          copyText(selected);
        }
        return;
      }

      if (key === "v") {
        // Prevent @wterm/dom's case-sensitive key === "v" check from turning Ctrl+Shift+V into ^V.
        event.stopPropagation();
        if (navigator.clipboard?.readText) {
          event.preventDefault();
          navigator.clipboard
            .readText()
            .then((text) => pasteTextToTab(tab, text))
            .catch(() => {});
        } else {
          tab.term?.focus();
        }
      }
    },
    true
  );

  tabEl.addEventListener("click", () => activateTab(tab));
  tabEl.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    event.stopPropagation();
    openContextMenu(tab, event.clientX, event.clientY);
  });
  tabEl.addEventListener("auxclick", (event) => {
    if (event.button === 1) {
      event.preventDefault();
      closeTab(tab);
    }
  });
  closeEl.addEventListener("click", (event) => {
    event.stopPropagation();
    closeTab(tab);
  });

  if (activate) {
    activateTab(tab);
  }

  const term = new WTerm(paneEl, {
    autoResize: true,
    scrollbackLines: 5000,
    onData(data) {
      let payload = applyStickyModifiers(data);
      if (payload.startsWith("\x1b[200~") && payload.endsWith("\x1b[201~")) {
        const inner = payload.slice(6, -6).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
        payload = `\x1b[200~${inner}\x1b[201~`;
      } else if (
        payload.length > 1 &&
        !payload.startsWith("\x1b") &&
        /[\r\n]/.test(payload) &&
        tab.term?.bridge?.bracketedPaste?.()
      ) {
        payload = formatPastePayload(tab, payload);
      }
      sendJson(tab, { type: "input", data: payload });
    },
    onBinary(bytes) {
      if (tab.ws && tab.ws.readyState === WebSocket.OPEN) {
        tab.ws.send(bytes);
      }
    },
    onResize(cols, rows) {
      if (tab === activeTab) {
        sizeEl.textContent = `${cols}×${rows}`;
        schedulePtyResize(tab, 150);
      }
    },
    onTitle(title) {
      setShellTitle(tab, title);
    },
    onClipboardWrite(text) {
      copyText(text);
    },
  });

  tab.term = term;

  try {
    await term.init();
    if (tab.closed) {
      term.destroy();
      return tab;
    }
    applyPaletteToPane(paneEl, term);
    term.fit();
    if (tab !== activeTab) {
      term.setRenderingPaused(true);
    } else {
      updateTopbarForActive();
    }
    connectTab(tab);
  } catch (err) {
    setTabState(tab, "disconnected");
    console.error("Failed to initialize wterm tab:", err);
  }

  return tab;
}

async function createNewTab() {
  try {
    const cols = activeTab?.term?.cols || 80;
    const rows = activeTab?.term?.rows || 24;
    const sessionInfo = await createRemoteSession({ cols, rows });
    await openTabForSession(sessionInfo, { activate: true });
  } catch (err) {
    showToast("Failed to create session");
    console.error("Failed to create remote session:", err);
  }
}

function openSettingsTab() {
  if (settingsTab && !settingsTab.closed) {
    activateTab(settingsTab);
    return settingsTab;
  }

  const tabEl = document.createElement("div");
  tabEl.className = "tab";
  tabEl.setAttribute("role", "tab");
  tabEl.setAttribute("aria-selected", "false");
  tabEl.title = "Settings";

  const iconEl = document.createElement("span");
  iconEl.className = "tab-icon";
  iconEl.innerHTML =
    '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>';

  const titleEl = document.createElement("span");
  titleEl.className = "tab-title";
  titleEl.textContent = "Settings";

  const closeEl = document.createElement("button");
  closeEl.className = "tab-close";
  closeEl.type = "button";
  closeEl.title = "Close tab";
  closeEl.setAttribute("aria-label", "Close Settings");
  closeEl.textContent = "×";

  tabEl.append(iconEl, titleEl, closeEl);
  tabsEl.appendChild(tabEl);

  const paneEl = document.createElement("div");
  paneEl.className = "settings-pane";
  paneEl.appendChild(settingsPageTemplate.content.cloneNode(true));
  wrapEl.appendChild(paneEl);

  if (isMac) {
    for (const el of paneEl.querySelectorAll("[data-alt-label]")) {
      el.textContent = "Option";
    }
  }

  const themeBtns = Array.from(paneEl.querySelectorAll("[data-theme-option]"));
  const layoutBtns = Array.from(paneEl.querySelectorAll("[data-layout-option]"));
  const fontDec = paneEl.querySelector("[data-settings-font-dec]");
  const fontInc = paneEl.querySelector("[data-settings-font-inc]");
  const fontValEl = paneEl.querySelector("[data-settings-font-val]");
  const paletteGrid = paneEl.querySelector("[data-palette-grid]");
  const paletteOptionBtns = buildPalettePickerInto(paletteGrid);
  const termPreviewEl = paneEl.querySelector("[data-term-preview]");
  const termPreviewBgEl = paneEl.querySelector("[data-term-preview-bg]");
  const bgInput = paneEl.querySelector("[data-bg-image-input]");
  const bgUploadBtn = paneEl.querySelector("[data-btn-bg-upload]");
  const bgClearBtn = paneEl.querySelector("[data-btn-bg-clear]");
  const bgPreviewRow = paneEl.querySelector("[data-bg-preview-row]");
  const bgPreviewThumb = paneEl.querySelector("[data-bg-preview-thumb]");
  const bgPreviewName = paneEl.querySelector("[data-bg-preview-name]");
  const bgControlsEl = paneEl.querySelector("[data-bg-controls]");
  const bgOpacityRange = paneEl.querySelector("[data-bg-opacity-range]");
  const bgOpacityValue = paneEl.querySelector("[data-bg-opacity-value]");
  const bgBlurRange = paneEl.querySelector("[data-bg-blur-range]");
  const bgBlurValue = paneEl.querySelector("[data-bg-blur-value]");

  for (const btn of themeBtns) {
    btn.addEventListener("click", () => setUiTheme(btn.dataset.themeOption));
  }

  for (const btn of layoutBtns) {
    btn.addEventListener("click", () => {
      setTabsCollapsed(false, { persist: true, refit: false });
      setTabLayout(btn.dataset.layoutOption);
    });
  }

  fontDec.addEventListener("click", () => setFontSize(fontSize - 1, { focus: false }));
  fontInc.addEventListener("click", () => setFontSize(fontSize + 1, { focus: false }));

  bgUploadBtn.addEventListener("click", () => bgInput.click());

  bgInput.addEventListener("change", async () => {
    const file = bgInput.files?.[0];
    bgInput.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      showToast("Please select an image file");
      return;
    }
    try {
      const dataUrl = await readImageFileAsDataUrl(file);
      const saved = await saveLocalBackground({
        dataUrl,
        name: file.name,
        opacity: localBackground?.opacity ?? DEFAULT_BG_OPACITY,
        blur: localBackground?.blur ?? DEFAULT_BG_BLUR,
      });
      applyLocalBackground(saved);
      showToast("Background image saved locally");
    } catch (err) {
      console.error("Failed to load background image:", err);
      showToast("Failed to save background image");
    }
  });

  bgClearBtn.addEventListener("click", async () => {
    await clearLocalBackground();
    applyLocalBackground(null);
    showToast("Background image removed");
  });

  bgOpacityRange.addEventListener("input", () => {
    if (!localBackground) return;
    const pct = Number.parseInt(bgOpacityRange.value, 10);
    if (!Number.isFinite(pct)) return;
    localBackground = { ...localBackground, opacity: pct / 100 };
    applyPaletteToAllPanes();
  });

  bgOpacityRange.addEventListener("change", async () => {
    if (!localBackground) return;
    try {
      await saveLocalBackground(localBackground);
    } catch (err) {
      console.error("Failed to save background opacity:", err);
    }
  });

  bgBlurRange.addEventListener("input", () => {
    if (!localBackground) return;
    const blur = Number.parseInt(bgBlurRange.value, 10);
    if (!Number.isFinite(blur)) return;
    localBackground = { ...localBackground, blur };
    terminalBgImageEl.style.setProperty("--term-bg-blur", `${blur}px`);
    syncSettingsPageState();
  });

  bgBlurRange.addEventListener("change", async () => {
    if (!localBackground) return;
    try {
      await saveLocalBackground(localBackground);
    } catch (err) {
      console.error("Failed to save background blur:", err);
    }
  });

  const tab = {
    kind: "settings",
    sessionId: null,
    title: "Settings",
    tabEl,
    titleEl,
    paneEl,
    term: null,
    ws: null,
    resizeTimer: 0,
    closed: false,
  };

  settingsTab = tab;
  settingsPageRefs = {
    themeOptionBtns: themeBtns,
    layoutOptionBtns: layoutBtns,
    fontValEl,
    paletteOptionBtns,
    termPreviewEl,
    termPreviewBgEl,
    bgUploadBtn,
    bgClearBtn,
    bgPreviewRow,
    bgPreviewThumb,
    bgPreviewName,
    bgControlsEl,
    bgOpacityRange,
    bgOpacityValue,
    bgBlurRange,
    bgBlurValue,
  };

  tabs.push(tab);

  tabEl.addEventListener("click", () => activateTab(tab));
  tabEl.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    event.stopPropagation();
    openContextMenu(tab, event.clientX, event.clientY);
  });
  tabEl.addEventListener("auxclick", (event) => {
    if (event.button === 1) {
      event.preventDefault();
      closeTab(tab);
    }
  });
  closeEl.addEventListener("click", (event) => {
    event.stopPropagation();
    closeTab(tab);
  });

  syncSettingsPageState();
  activateTab(tab);
  return tab;
}

function setFontSize(nextSize, { persist = true, persistServer = true, focus = true } = {}) {
  fontSize = Math.max(10, Math.min(28, nextSize));
  if (persist) {
    try {
      localStorage.setItem(STORAGE_FONT_KEY, String(fontSize));
    } catch {
      // Ignore storage errors.
    }
  }
  if (persistServer) {
    saveServerDisplaySettings({ fontSize });
  }
  for (const tab of tabs) {
    if (tab.kind === "settings") continue;
    applyFontSizeToPane(tab.paneEl);
  }
  syncSettingsPageState();
  // @wterm/dom's ResizeObserver on .term-size-probe automatically refits once
  // when --term-font-size / --term-row-height change, avoiding a double resize.
  if (focus) {
    activeTab?.term?.focus();
  }
}

newTabBtn.addEventListener("click", () => createNewTab());

toggleTabsBtn.addEventListener("click", () => {
  const currentlyCollapsed = appEl.dataset.tabsCollapsed === "true";
  setTabsCollapsed(!currentlyCollapsed);
});

drawerBackdropEl.addEventListener("click", () => {
  setTabsCollapsed(true, { persist: false });
});

mobileViewportQuery.addEventListener("change", () => {
  syncDrawerBackdrop();
});

toggleKeybarBtn.addEventListener("click", () => {
  setMobileKeybarEnabled(!mobileKeybarEnabled);
});

// Prevent touch-keybar buttons from stealing focus and dismissing the mobile software keyboard.
mobileKeybarEl.addEventListener("mousedown", (event) => {
  if (event.target instanceof Element && event.target.closest("button")) {
    event.preventDefault();
  }
});

mobileKeybarEl.addEventListener("click", (event) => {
  const target = event.target instanceof Element ? event.target.closest("button") : null;
  if (!target) return;

  const mod = target.dataset.mkeyMod;
  if (mod === "ctrl") {
    stickyCtrl = !stickyCtrl;
    updateStickyModButtons();
    activeTab?.term?.focus();
    return;
  }
  if (mod === "alt") {
    stickyAlt = !stickyAlt;
    updateStickyModButtons();
    activeTab?.term?.focus();
    return;
  }

  const key = target.dataset.mkey;
  if (key) {
    handleMobileKey(key);
  }
});

let resizeFrame = 0;

sidebarResizerEl.addEventListener("pointerdown", (event) => {
  if (appEl.dataset.tabLayout !== "vertical") return;
  event.preventDefault();
  sidebarResizerEl.setPointerCapture(event.pointerId);
  appEl.classList.add("resizing");
});

sidebarResizerEl.addEventListener("pointermove", (event) => {
  if (!appEl.classList.contains("resizing")) return;
  const nextWidth = clampSidebarWidth(event.clientX);
  sidebarWidth = nextWidth;
  appEl.style.setProperty("--sidebar-width", `${nextWidth}px`);

  if (!resizeFrame) {
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = 0;
      if (!activeTab?.term) return;
      updateTopbarForActive();
      schedulePtyResize(activeTab, 120);
    });
  }
});

function finishSidebarResize(event) {
  if (!appEl.classList.contains("resizing")) return;
  appEl.classList.remove("resizing");
  if (sidebarResizerEl.hasPointerCapture(event.pointerId)) {
    sidebarResizerEl.releasePointerCapture(event.pointerId);
  }
  setSidebarWidth(sidebarWidth, { persist: true, refit: true });
  activeTab?.term?.focus();
}

sidebarResizerEl.addEventListener("pointerup", finishSidebarResize);
sidebarResizerEl.addEventListener("pointercancel", finishSidebarResize);
sidebarResizerEl.addEventListener("dblclick", (event) => {
  event.stopPropagation();
  setSidebarWidth(DEFAULT_SIDEBAR_WIDTH, { persist: true, refit: true });
  activeTab?.term?.focus();
});

tabbarEl.addEventListener("dblclick", (event) => {
  if (event.target === tabbarEl || event.target === tabsEl) {
    createNewTab();
  }
});

reconnectBtn.addEventListener("click", async () => {
  if (!activeTab || !activeTab.term) return;
  if (activeTab.exited) {
    try {
      const sessionInfo = await createRemoteSession({
        cols: activeTab.term.cols,
        rows: activeTab.term.rows,
      });
      activeTab.sessionId = sessionInfo.id;
      activeTab.exited = false;
      if (activeTab.customTitle) {
        updateRemoteSessionTitle(activeTab.sessionId, activeTab.customTitle);
      }
      connectTab(activeTab, { resetBeforeReplay: false });
    } catch {
      showToast("Failed to reconnect session");
    }
    return;
  }
  connectTab(activeTab, { resetBeforeReplay: true });
});

fontDecBtn.addEventListener("click", () => setFontSize(fontSize - 1));
fontIncBtn.addEventListener("click", () => setFontSize(fontSize + 1));

settingsBtn.addEventListener("click", (event) => {
  event.stopPropagation();
  setSettingsOpen(settingsPopover.hidden);
});

moreSettingsBtn.addEventListener("click", () => {
  setSettingsOpen(false);
  openSettingsTab();
});

for (const btn of layoutOptionBtns) {
  btn.addEventListener("click", () => {
    setTabsCollapsed(false, { persist: true, refit: false });
    setTabLayout(btn.dataset.layoutOption);
  });
}

ctxRenameBtn.addEventListener("click", () => {
  const target = contextMenuTab;
  closeContextMenu();
  startRenameTab(target);
});

ctxResetNameBtn.addEventListener("click", () => {
  const target = contextMenuTab;
  closeContextMenu();
  if (target && !target.closed) {
    target.customTitle = null;
    renderTabTitle(target);
    updateRemoteSessionTitle(target.sessionId, null);
  }
  activeTab?.term?.focus();
});

ctxCloseBtn.addEventListener("click", () => {
  const target = contextMenuTab;
  closeContextMenu();
  if (target) closeTab(target);
});

termCtxOpenLinkBtn.addEventListener("click", () => {
  const url = termContextLinkUrl;
  const target = termContextTab;
  closeTermContextMenu();
  if (url) {
    openExternalUrl(url);
  }
  target?.term?.focus();
});

termCtxCopyLinkBtn.addEventListener("click", () => {
  const url = termContextLinkUrl;
  const target = termContextTab;
  closeTermContextMenu();
  if (url) {
    copyText(url);
    showToast("Link copied");
  }
  target?.term?.focus();
});

termCtxCopyBtn.addEventListener("click", () => {
  const target = termContextTab;
  closeTermContextMenu();
  const text = getTabSelectionText(target);
  if (text) {
    copyText(text);
  }
  target?.term?.focus();
});

termCtxPasteBtn.addEventListener("click", async () => {
  const target = termContextTab;
  closeTermContextMenu();
  if (!target) return;
  if (navigator.clipboard?.readText) {
    try {
      const text = await navigator.clipboard.readText();
      pasteTextToTab(target, text);
      target.term?.focus();
      return;
    } catch {
      // Clipboard read denied or unavailable.
    }
  }
  target.term?.focus();
  showToast(isMac ? "Press Cmd+V to paste" : "Press Ctrl+V or Ctrl+Shift+V to paste");
});

termCtxSelectAllBtn.addEventListener("click", () => {
  const target = termContextTab;
  closeTermContextMenu();
  target?.term?.selectAll();
});

document.addEventListener("paste", (event) => {
  if (!activeTab || activeTab.closed || activeTab.kind !== "terminal") return;
  const target = event.target;
  if (
    target instanceof Element &&
    (target.closest("input, textarea") || target.isContentEditable)
  ) {
    return;
  }
  const text = event.clipboardData?.getData("text");
  if (!text) return;
  event.preventDefault();
  pasteTextToTab(activeTab, text);
});

document.addEventListener("click", (event) => {
  if (!settingsPopover.hidden && !settingsPopover.contains(event.target) && event.target !== settingsBtn) {
    setSettingsOpen(false);
  }
  if (!contextMenuEl.hidden && !contextMenuEl.contains(event.target)) {
    closeContextMenu();
  }
  if (!termContextMenuEl.hidden && !termContextMenuEl.contains(event.target)) {
    closeTermContextMenu();
  }
});

document.addEventListener("contextmenu", (event) => {
  if (!contextMenuEl.hidden && !contextMenuEl.contains(event.target)) {
    closeContextMenu();
  }
  if (!termContextMenuEl.hidden && !termContextMenuEl.contains(event.target)) {
    closeTermContextMenu();
  }
});

function switchTabByOffset(delta) {
  if (tabs.length < 2 || !activeTab) return;
  const idx = tabs.indexOf(activeTab);
  if (idx === -1) return;
  const nextIdx = (idx + delta + tabs.length) % tabs.length;
  activateTab(tabs[nextIdx]);
}

function switchTabByNumber(num) {
  if (tabs.length === 0) return;
  const target = num === 9 ? tabs[tabs.length - 1] : tabs[num - 1];
  if (target) activateTab(target);
}

window.addEventListener(
  "keydown",
  (event) => {
    if (!event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.target instanceof Element && event.target.closest(".tab-rename-input")) {
      return;
    }

    const code = event.code;

    if (code === "KeyT") {
      event.preventDefault();
      event.stopPropagation();
      createNewTab();
      return;
    }

    if (code === "KeyW") {
      event.preventDefault();
      event.stopPropagation();
      if (activeTab) closeTab(activeTab);
      return;
    }

    if (code === "BracketLeft" || code === "PageUp") {
      event.preventDefault();
      event.stopPropagation();
      switchTabByOffset(-1);
      return;
    }

    if (code === "BracketRight" || code === "PageDown") {
      event.preventDefault();
      event.stopPropagation();
      switchTabByOffset(1);
      return;
    }

    if (!event.shiftKey && code.startsWith("Digit")) {
      const digit = Number.parseInt(code.slice(5), 10);
      if (digit >= 1 && digit <= 9) {
        event.preventDefault();
        event.stopPropagation();
        switchTabByNumber(digit);
      }
    }
  },
  true
);

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    if (!settingsPopover.hidden) setSettingsOpen(false);
    if (!contextMenuEl.hidden) {
      closeContextMenu();
      activeTab?.term?.focus();
    }
    if (!termContextMenuEl.hidden) {
      closeTermContextMenu();
      activeTab?.term?.focus();
    }
  }
});

async function bootstrap() {
  loadCachedDisplaySettings();
  loadSavedLayout();
  loadSavedMobileKeybar();
  setupMobileViewportSync();

  const [serverSettings, savedBg] = await Promise.all([
    fetchDisplaySettings().catch((err) => {
      console.error("Failed to load server display settings:", err);
      return null;
    }),
    loadLocalBackground().catch(() => null),
  ]);

  if (serverSettings) {
    if (serverSettings.theme) {
      setUiTheme(serverSettings.theme, { persist: true, persistServer: false });
    }
    if (serverSettings.colorPalette) {
      setColorPalette(serverSettings.colorPalette, { persist: true, persistServer: false });
    }
    if (serverSettings.tabLayout) {
      setTabLayout(serverSettings.tabLayout, { persist: true, persistServer: false, refit: false });
      if (mobileViewportQuery.matches && serverSettings.tabLayout === "vertical") {
        setTabsCollapsed(true, { persist: false, refit: false });
      }
    }
    if (Number.isFinite(serverSettings.fontSize)) {
      setFontSize(serverSettings.fontSize, { persist: true, persistServer: false, focus: false });
    }
  }

  applyLocalBackground(savedBg);

  let savedActiveId = null;
  try {
    savedActiveId = localStorage.getItem(STORAGE_ACTIVE_SESSION_KEY);
  } catch {
    // Ignore storage errors.
  }

  try {
    const existing = await fetchSessions();
    if (existing.length > 0) {
      const targetId =
        existing.find((s) => s.id === savedActiveId)?.id || existing[0].id;
      for (const sessionInfo of existing) {
        await openTabForSession(sessionInfo, {
          activate: sessionInfo.id === targetId,
        });
      }
      return;
    }
  } catch (err) {
    console.error("Failed to restore sessions:", err);
  }

  await createNewTab();
}

bootstrap();
