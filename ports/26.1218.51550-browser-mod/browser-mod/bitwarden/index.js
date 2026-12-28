"use strict";

/**
 * Bitwarden provider (main process).
 *
 * Reads the vault snapshot produced by the local bridge
 * (`~/hidragpt-local/bw-sync.mjs` -> `~/.local/state/hidra-bw/vault.json`, mode 0600)
 * and pushes it into the app renderer as `window.__hidraBwData`.
 *
 * The bridge itself is NOT part of this repository: it is a per-machine component
 * that talks to the user's own already-unlocked browser session. Nothing here
 * opens a network socket, spawns a daemon, or stores credentials of its own.
 */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { RENDERER_BITWARDEN_UI } = require("./ui.js");

const STATE_DIR = process.env.HIDRA_BW_STATE || path.join(os.homedir(), ".local", "state", "hidra-bw");
const VAULT_FILE = path.join(STATE_DIR, "vault.json");
const SYNC_SCRIPT = process.env.HIDRA_BW_SYNC || path.join(os.homedir(), "hidragpt-local", "bw-sync.mjs");
const STALE_MS = Number(process.env.HIDRA_BW_STALE_MS || 600000);

let started = false;
let dataCache = null;
let watcher = null;
const hookedWcs = new WeakSet();
const liveWcs = new Set();

function readVault() {
  try {
    const parsed = JSON.parse(fs.readFileSync(VAULT_FILE, "utf8"));
    if (!parsed || !Array.isArray(parsed.items)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function snapshot() {
  const vault = readVault();
  if (!vault) return { ok: false, reason: "no-cache", items: [], syncedAt: null, stale: true };
  const syncedAt = vault.syncedAt || null;
  const age = syncedAt ? Date.now() - Date.parse(syncedAt) : Infinity;
  return {
    ok: true,
    syncedAt,
    stale: !(age <= STALE_MS),
    account: vault.account || null,
    counts: vault.counts || { total: vault.items.length },
    items: vault.items.map((it) => ({
      id: it.id,
      type: it.type,
      name: it.name || "",
      username: it.username || "",
      password: it.password || "",
      totp: it.totp || "",
      uris: it.uris || [],
      folder: it.folder || null,
      favorite: !!it.favorite,
    })),
  };
}

function refreshData() {
  dataCache = snapshot();
  return dataCache;
}

function pushToRenderer(wc) {
  if (!wc || wc.isDestroyed()) return;
  const payload = JSON.stringify(dataCache || refreshData())
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
  wc.executeJavaScript(
    `window.__hidraBwData = ${payload};` +
      `window.dispatchEvent(new CustomEvent("hidra-bw-data"));`,
    true
  ).catch(() => {});
}

function injectUi(wc) {
  try {
    if (!wc || wc.isDestroyed()) return;
    if (!String(wc.getURL() || "").startsWith("app://-/")) return;
    liveWcs.add(wc);
    wc.executeJavaScript(RENDERER_BITWARDEN_UI, true)
      .then(() => pushToRenderer(wc))
      .catch(() => {});
  } catch {}
}

function hookWebContents(wc) {
  if (!wc || hookedWcs.has(wc)) return;
  hookedWcs.add(wc);
  wc.on("did-finish-load", () => injectUi(wc));
  wc.on("dom-ready", () => injectUi(wc));
  wc.on("destroyed", () => liveWcs.delete(wc));
  injectUi(wc);
}

function startWatcher() {
  if (watcher) return;
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
    watcher = fs.watch(STATE_DIR, { persistent: false }, () => {
      refreshData();
      for (const wc of liveWcs) pushToRenderer(wc);
    });
  } catch {}
}

// One-shot, detached, silent. Never a resident process.
function maybeRefresh() {
  try {
    if (!fs.existsSync(SYNC_SCRIPT)) return;
    if (dataCache && dataCache.ok && !dataCache.stale) return;
    const child = spawn(process.env.HIDRA_NODE || "node", [SYNC_SCRIPT], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.on("error", () => {});
    child.unref();
  } catch {}
}

function initBitwarden(context = {}) {
  if (started) return;
  const electron =
    context.electron ||
    (() => {
      try {
        return require("electron");
      } catch {
        return null;
      }
    })();
  if (!electron || !electron.app) return;
  started = true;

  refreshData();
  startWatcher();
  maybeRefresh();

  const { app } = electron;
  app.on("web-contents-created", (_ev, wc) => hookWebContents(wc));

  const attach = () => {
    try {
      for (const wc of electron.webContents.getAllWebContents()) hookWebContents(wc);
    } catch {}
  };
  if (app.isReady()) attach();
  else app.whenReady().then(attach).catch(() => {});
}

module.exports = { initBitwarden, __snapshot: snapshot };
