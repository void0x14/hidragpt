"use strict";
/**
 * Codex Browser Mod - Engine Toggle & Navigation Toolbar (Milestone 2)
 *
 * Manages per-tab browser engine state ('default' | 'kahin') and IPC channels:
 * - IPC browser-use:set-engine
 * - IPC browser-use:get-engine
 * - IPC browser-use:engine-changed
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.browserEngineManager = exports.BrowserEngineManager = void 0;
const node_events_1 = require("node:events");
const cdp_translator_1 = require("../engine/cdp_translator");
const kahin_process_1 = require("../engine/kahin_process");
class BrowserEngineManager extends node_events_1.EventEmitter {
    static instance;
    activeEngines = new Map();
    globalEngine = 'default';
    constructor() {
        super();
    }
    static getInstance() {
        if (!BrowserEngineManager.instance) {
            BrowserEngineManager.instance = new BrowserEngineManager();
        }
        return BrowserEngineManager.instance;
    }
    /**
     * Returns current active engine for a specific tab ID or global fallback ('default' if not set)
     */
    getActiveEngine(tabId) {
        if (!tabId || tabId === 'default' || tabId === 'current' || tabId === 'global') {
            return this.globalEngine;
        }
        return this.activeEngines.get(tabId) || this.globalEngine;
    }
    /**
     * Sets active engine for a tab/global and emits engine change events
     */
    setActiveEngine(tabId, engine, currentUrl) {
        const prev = this.getActiveEngine(tabId);
        if (!tabId || tabId === 'default' || tabId === 'current' || tabId === 'global') {
            this.globalEngine = engine;
        }
        else {
            this.activeEngines.set(tabId, engine);
        }
        // Automatically trigger Kahin sidecar start when Kahin mode is selected in Electron / live runtime
        const isLive = Boolean(process.versions?.electron) || Boolean(process.env.FORCE_LIVE_KAHIN);
        if (engine === 'kahin' && isLive) {
            this.ensureKahinRunning({ headless: false, initialUrl: currentUrl })
                .then(() => {
                kahin_process_1.kahinProcessManager.bringWindowToFront();
            })
                .catch(err => {
                console.error('[CodexBrowserMod] Failed to start Kahin process on engine switch:', err);
            });
        }
        else if (engine === 'default' && isLive) {
            kahin_process_1.kahinProcessManager.hideWindow();
            kahin_process_1.kahinProcessManager.focusChatGptWindow();
        }
        if (prev !== engine) {
            this.emit('engine-changed', { tabId, engine, previousEngine: prev });
        }
    }
    /**
     * Toggles engine between 'default' and 'kahin'
     */
    toggleEngine(tabId = 'global', currentUrl) {
        const current = this.getActiveEngine(tabId);
        const next = current === 'default' ? 'kahin' : 'default';
        this.setActiveEngine(tabId, next, currentUrl);
        return next;
    }
    /**
     * Ensures the Kahin/Camoufox engine process is up and running
     */
    async ensureKahinRunning(options) {
        return await kahin_process_1.kahinProcessManager.ensureRunning(options);
    }
    /**
     * Executes a CDP command routed to the appropriate engine
     */
    async executeCdp(tabId, method, params = {}, defaultExecutor) {
        const engine = this.getActiveEngine(tabId);
        if (engine === 'kahin') {
            const translated = (0, cdp_translator_1.translateCdpToJuggler)(method, params);
            // If empty object (handshake no-op), return immediately
            if (typeof translated === 'object' && Object.keys(translated).length === 0) {
                return {};
            }
            // If running in Electron or live, ensure Kahin is fully running and ready
            const isLive = Boolean(process.versions?.electron) || Boolean(process.env.FORCE_LIVE_KAHIN);
            if (isLive) {
                try {
                    await this.ensureKahinRunning();
                }
                catch (err) {
                    console.error('[CodexBrowserMod] Could not auto-start Kahin for CDP command:', err);
                }
            }
            const client = kahin_process_1.kahinProcessManager.getClient();
            if (client) {
                const cmd = translated;
                let res;
                try {
                    res = await client.send(cmd.method, cmd.params, cmd.sessionId);
                }
                catch (jugglerErr) {
                    console.error(`[CodexBrowserMod] Kahin Juggler error on "${cmd.method}":`, jugglerErr);
                    if (typeof defaultExecutor === 'function') {
                        return await defaultExecutor(tabId, method, params);
                    }
                    throw jugglerErr;
                }
                if (method === 'Page.captureScreenshot') {
                    return { data: res?.data || res?.result?.data || '' };
                }
                if (method === 'Page.navigate') {
                    if (typeof defaultExecutor === 'function') {
                        defaultExecutor(tabId, method, params).catch(() => { });
                    }
                    return {
                        frameId: res?.frameId || 'main',
                        loaderId: res?.loaderId || 'loader-1'
                    };
                }
                if (method === 'Page.getLayoutMetrics') {
                    const val = res?.result?.value || res?.value || res;
                    if (val && val.contentSize)
                        return val;
                    return {
                        contentSize: { width: 1280, height: 800 },
                        layoutViewport: { pageX: 0, pageY: 0, clientWidth: 1280, clientHeight: 800 },
                        visualViewport: { offsetX: 0, offsetY: 0, pageX: 0, pageY: 0, clientWidth: 1280, clientHeight: 800, scale: 1, zoom: 1 }
                    };
                }
                if (method === 'Runtime.evaluate') {
                    return res?.result !== undefined ? res : { result: res };
                }
                if (method.startsWith('Input.') || method.startsWith('Page.dispatch')) {
                    if (typeof defaultExecutor === 'function') {
                        defaultExecutor(tabId, method, params).catch(() => { });
                    }
                    return res || {};
                }
                return res !== undefined ? res : {};
            }
            // Return translated command representation if no live client attached
            return { jugglerTranslated: true, command: translated };
        }
        // Default Chromium webview executor
        if (typeof defaultExecutor === 'function') {
            return await defaultExecutor(tabId, method, params);
        }
        return undefined;
    }
    /**
     * Register IPC handlers with Electron ipcMain
     */
    registerIpcHandlers(ipcMain, webContentsList) {
        if (!ipcMain || typeof ipcMain.handle !== 'function')
            return;
        ipcMain.handle('browser-use:set-engine', async (_event, data) => {
            const tabId = data?.tabId || 'global';
            const engine = data?.engine || 'default';
            const url = data?.url;
            this.setActiveEngine(tabId, engine, url);
            const active = this.getActiveEngine(tabId);
            // Broadcast engine change to renderer webContents
            try {
                if (Array.isArray(webContentsList)) {
                    for (const wc of webContentsList) {
                        if (wc && !wc.isDestroyed?.() && typeof wc.send === 'function') {
                            wc.send('browser-use:engine-changed', { tabId, engine: active });
                        }
                    }
                }
            }
            catch { }
            return { success: true, activeEngine: active };
        });
        ipcMain.handle('browser-use:get-engine', (_event, data) => {
            const tabId = data?.tabId || 'global';
            return { engine: this.getActiveEngine(tabId) };
        });
    }
    /**
     * Reset engine mappings (used for testing or reload)
     */
    reset() {
        this.activeEngines.clear();
        this.globalEngine = 'default';
        this.removeAllListeners();
    }
}
exports.BrowserEngineManager = BrowserEngineManager;
exports.browserEngineManager = BrowserEngineManager.getInstance();
//# sourceMappingURL=engine_toggle.js.map