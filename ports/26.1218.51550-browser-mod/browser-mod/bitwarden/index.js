"use strict";

const { RENDERER_BITWARDEN_UI } = require("./ui.js");

let bwStarted = false;
const hookedWcs = new WeakSet();

function injectUi(wc) {
  try {
    if (!wc || wc.isDestroyed()) return;
    const url = String(wc.getURL() || "");
    if (!url.startsWith("app://-/")) return;
    wc.executeJavaScript(RENDERER_BITWARDEN_UI, true).catch(() => {});
  } catch {}
}

function hookWebContents(wc) {
  if (!wc || hookedWcs.has(wc)) return;
  hookedWcs.add(wc);
  wc.on("did-finish-load", () => injectUi(wc));
  wc.on("dom-ready", () => injectUi(wc));
  injectUi(wc);
}

function initBitwarden(context = {}) {
  if (bwStarted) return;
  const electron = context.electron || (() => { try { return require("electron"); } catch { return null; } })();
  if (!electron || !electron.app) return;
  bwStarted = true;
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

module.exports = { initBitwarden };
