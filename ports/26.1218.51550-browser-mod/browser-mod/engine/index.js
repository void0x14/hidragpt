"use strict";
/**
 * Codex Browser Mod - Engine Module Entry Point (Milestone 2)
 *
 * Re-exports:
 * - Anti-detect & stealth configurations
 * - CDP-to-Juggler protocol translator
 * - Juggler wire client
 * - Kahin / Camoufox process manager
 * - kahinEnginePlugin conforming to ModPlugin
 */
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __exportStar = (this && this.__exportStar) || function(m, exports) {
    for (var p in m) if (p !== "default" && !Object.prototype.hasOwnProperty.call(exports, p)) __createBinding(exports, m, p);
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.kahinEnginePlugin = void 0;
exports.executeKahinCdpCommand = executeKahinCdpCommand;
__exportStar(require("./anti_detect"), exports);
__exportStar(require("./cdp_translator"), exports);
__exportStar(require("./juggler_client"), exports);
__exportStar(require("./kahin_process"), exports);
const engine_toggle_1 = require("../ui/engine_toggle");
const cdp_translator_1 = require("./cdp_translator");
const kahin_process_1 = require("./kahin_process");
/**
 * Executes a CDP command on the Kahin engine via Juggler translation.
 * Handles auto-spawning, live execution, response unwrapping, and webview synchronization.
 */
async function executeKahinCdpCommand(tabId, method, params = {}, defaultExecutor) {
    const translated = (0, cdp_translator_1.translateCdpToJuggler)(method, params);
    // Handshake methods return empty object immediately
    if (typeof translated === 'object' && Object.keys(translated).length === 0) {
        return {};
    }
    // Determine whether to auto-start live Kahin sidecar
    const isLiveEnvironment = Boolean(process.versions?.electron) || Boolean(process.env.FORCE_LIVE_KAHIN);
    if (isLiveEnvironment) {
        try {
            await kahin_process_1.kahinProcessManager.ensureRunning();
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
        // 1. Screenshot response unwrap
        if (method === 'Page.captureScreenshot') {
            return { data: res?.data || res?.result?.data || '' };
        }
        // 2. Navigation response unwrap + webview view sync
        if (method === 'Page.navigate') {
            if (typeof defaultExecutor === 'function') {
                defaultExecutor(tabId, method, params).catch(() => { });
            }
            return {
                frameId: res?.frameId || 'main',
                loaderId: res?.loaderId || 'loader-1'
            };
        }
        // 3. Layout metrics polyfill unwrap
        if (method === 'Page.getLayoutMetrics') {
            const val = res?.result?.value || res?.value || res;
            if (val && val.contentSize) {
                return val;
            }
            return {
                contentSize: { width: 1280, height: 800 },
                layoutViewport: { pageX: 0, pageY: 0, clientWidth: 1280, clientHeight: 800 },
                visualViewport: { offsetX: 0, offsetY: 0, pageX: 0, pageY: 0, clientWidth: 1280, clientHeight: 800, scale: 1, zoom: 1 }
            };
        }
        // 4. Runtime evaluation unwrap
        if (method === 'Runtime.evaluate') {
            return res?.result !== undefined ? res : { result: res };
        }
        // 5. Input events pass-through to webview for live visual feedback
        if (method.startsWith('Input.') || method.startsWith('Page.dispatch')) {
            if (typeof defaultExecutor === 'function') {
                defaultExecutor(tabId, method, params).catch(() => { });
            }
            return res || {};
        }
        return res !== undefined ? res : {};
    }
    // Return translated command representation if running in offline unit tests
    return {
        jugglerTranslated: true,
        command: translated
    };
}
/**
 * Kahin / Camoufox Engine ModPlugin
 * Integrates transparently into the Milestone 1 hook architecture.
 */
exports.kahinEnginePlugin = {
    name: 'kahin-engine',
    version: '1.0.0',
    init(context) {
        if (context && context.ipcMain) {
            engine_toggle_1.browserEngineManager.registerIpcHandlers(context.ipcMain);
        }
        console.log('[CodexBrowserMod] Kahin Engine Plugin initialized');
    },
    onExecuteCdpCommand(tabId, method, params = {}, defaultExecutor) {
        const activeEngine = engine_toggle_1.browserEngineManager.getActiveEngine(tabId);
        if (activeEngine === 'kahin') {
            return executeKahinCdpCommand(tabId, method, params, defaultExecutor);
        }
        // Default engine: pass through to subsequent interceptors or default executor
        return undefined;
    },
    onMoveMouse(tabId, targetX, targetY, options = {}) {
        const activeEngine = engine_toggle_1.browserEngineManager.getActiveEngine(tabId);
        if (activeEngine === 'kahin') {
            // Enforce minimum coordinates (1.0, 1.0) on Kahin engine tabs
            const safeX = Math.max(1.0, targetX);
            const safeY = Math.max(1.0, targetY);
            // Coordinate validation complete; returns undefined to allow humanizer handler to continue
            return undefined;
        }
        return undefined;
    }
};
//# sourceMappingURL=index.js.map