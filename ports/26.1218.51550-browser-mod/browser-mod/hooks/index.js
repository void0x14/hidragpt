"use strict";
/**
 * Codex Browser Mod - Hook Architecture Core (Milestone 1)
 *
 * Provides centralized hook dispatching and plugin extension points for:
 * - M2: Kahin / Camoufox Engine & Protocol Bridge
 * - M3: Humanized Interaction & Co-Browsing
 * - M4: DevTools Shortcuts & Context Menu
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
exports.hookRegistry = exports.HookRegistry = void 0;
exports.initBrowserMod = initBrowserMod;
exports.onBeforeInputEvent = onBeforeInputEvent;
exports.onContextMenu = onContextMenu;
exports.onExecuteCdpCommand = onExecuteCdpCommand;
exports.onMoveMouse = onMoveMouse;
exports.onBeforeMouseEvent = onBeforeMouseEvent;
__exportStar(require("./types"), exports);
class HookRegistry {
    static instance;
    plugins = new Map();
    cdpInterceptors = [];
    inputInterceptors = [];
    contextMenuContributors = [];
    mouseMovementHandlers = [];
    userActivityListeners = [];
    context = null;
    initialized = false;
    initTimestamp = null;
    lastUserActivityTimestamp = null;
    totalCdpIntercepted = 0;
    totalMouseMoves = 0;
    constructor() { }
    static getInstance() {
        if (!HookRegistry.instance) {
            HookRegistry.instance = new HookRegistry();
        }
        return HookRegistry.instance;
    }
    /**
     * Initialize browser mod with Electron application context
     */
    init(context) {
        this.context = context;
        this.initialized = true;
        this.initTimestamp = Date.now();
        // Guard all guest webContents against opening Chrome DevTools while in Kahin mode
        if (context && context.app && typeof context.app.on === 'function') {
            try {
                context.app.on('web-contents-created', (_, wc) => {
                    if (wc && typeof wc.openDevTools === 'function' && !wc.__codexDevToolsHooked) {
                        wc.__codexDevToolsHooked = true;
                        const origOpen = wc.openDevTools.bind(wc);
                        wc.openDevTools = function (options) {
                            try {
                                const { browserEngineManager } = require('../ui/engine_toggle');
                                if (browserEngineManager && browserEngineManager.getActiveEngine() === 'kahin') {
                                    const { kahinProcessManager } = require('../engine/kahin_process');
                                    kahinProcessManager.bringWindowToFront();
                                    kahinProcessManager.triggerFirefoxDevTools();
                                    return;
                                }
                            }
                            catch { }
                            return origOpen(options);
                        };
                    }
                    if (wc && typeof wc.inspectElement === 'function' && !wc.__codexInspectHooked) {
                        wc.__codexInspectHooked = true;
                        const origInspect = wc.inspectElement.bind(wc);
                        wc.inspectElement = function (x, y) {
                            try {
                                const { browserEngineManager } = require('../ui/engine_toggle');
                                if (browserEngineManager && browserEngineManager.getActiveEngine() === 'kahin') {
                                    const { kahinProcessManager } = require('../engine/kahin_process');
                                    kahinProcessManager.bringWindowToFront();
                                    kahinProcessManager.triggerFirefoxDevTools();
                                    return;
                                }
                            }
                            catch { }
                            return origInspect(x, y);
                        };
                    }
                });
            }
            catch { }
        }
        // Call init on all currently registered plugins
        for (const [name, plugin] of this.plugins.entries()) {
            if (plugin.init) {
                try {
                    plugin.init(context);
                }
                catch (err) {
                    console.error(`[CodexBrowserMod] Error initializing plugin "${name}":`, err);
                }
            }
        }
    }
    /**
     * Register a modular mod plugin (e.g. M2, M3, M4)
     */
    registerPlugin(plugin) {
        if (!plugin || !plugin.name) {
            throw new Error('[CodexBrowserMod] Plugin must have a valid name');
        }
        if (this.plugins.has(plugin.name)) {
            this.unregisterPlugin(plugin.name);
        }
        this.plugins.set(plugin.name, plugin);
        if (plugin.onExecuteCdpCommand) {
            this.cdpInterceptors.push(plugin.onExecuteCdpCommand);
        }
        if (plugin.onBeforeInputEvent) {
            this.inputInterceptors.push(plugin.onBeforeInputEvent);
        }
        if (plugin.onContextMenu) {
            this.contextMenuContributors.push(plugin.onContextMenu);
        }
        if (plugin.onMoveMouse) {
            this.mouseMovementHandlers.push(plugin.onMoveMouse);
        }
        if (plugin.onBeforeMouseEvent) {
            this.userActivityListeners.push(plugin.onBeforeMouseEvent);
        }
        if (this.initialized && this.context && plugin.init) {
            try {
                plugin.init(this.context);
            }
            catch (err) {
                console.error(`[CodexBrowserMod] Error initializing registered plugin "${plugin.name}":`, err);
            }
        }
    }
    /**
     * Unregister a plugin by name
     */
    unregisterPlugin(name) {
        const plugin = this.plugins.get(name);
        if (!plugin)
            return false;
        this.plugins.delete(name);
        if (plugin.onExecuteCdpCommand) {
            this.cdpInterceptors = this.cdpInterceptors.filter(fn => fn !== plugin.onExecuteCdpCommand);
        }
        if (plugin.onBeforeInputEvent) {
            this.inputInterceptors = this.inputInterceptors.filter(fn => fn !== plugin.onBeforeInputEvent);
        }
        if (plugin.onContextMenu) {
            this.contextMenuContributors = this.contextMenuContributors.filter(fn => fn !== plugin.onContextMenu);
        }
        if (plugin.onMoveMouse) {
            this.mouseMovementHandlers = this.mouseMovementHandlers.filter(fn => fn !== plugin.onMoveMouse);
        }
        if (plugin.onBeforeMouseEvent) {
            this.userActivityListeners = this.userActivityListeners.filter(fn => fn !== plugin.onBeforeMouseEvent);
        }
        return true;
    }
    getPlugin(name) {
        return this.plugins.get(name);
    }
    getRegisteredPlugins() {
        return Array.from(this.plugins.values());
    }
    addCdpInterceptor(interceptor) {
        this.cdpInterceptors.push(interceptor);
        return () => {
            this.cdpInterceptors = this.cdpInterceptors.filter(fn => fn !== interceptor);
        };
    }
    addInputInterceptor(interceptor) {
        this.inputInterceptors.push(interceptor);
        return () => {
            this.inputInterceptors = this.inputInterceptors.filter(fn => fn !== interceptor);
        };
    }
    addContextMenuContributor(contributor) {
        this.contextMenuContributors.push(contributor);
        return () => {
            this.contextMenuContributors = this.contextMenuContributors.filter(fn => fn !== contributor);
        };
    }
    addMouseMovementHandler(handler) {
        this.mouseMovementHandlers.push(handler);
        return () => {
            this.mouseMovementHandlers = this.mouseMovementHandlers.filter(fn => fn !== handler);
        };
    }
    addUserActivityListener(listener) {
        this.userActivityListeners.push(listener);
        return () => {
            this.userActivityListeners = this.userActivityListeners.filter(fn => fn !== listener);
        };
    }
    /**
     * Dispatch before-input-event across interceptors.
     * Returns true if handled (and prevents default).
     */
    dispatchBeforeInputEvent(event, input, webContents) {
        // 1. Check custom interceptors
        for (const interceptor of this.inputInterceptors) {
            try {
                const handled = interceptor(event, input, webContents);
                if (handled) {
                    if (event && typeof event.preventDefault === 'function') {
                        event.preventDefault();
                    }
                    return true;
                }
            }
            catch (err) {
                console.error('[CodexBrowserMod] Error in input interceptor:', err);
            }
        }
        // 2. Built-in DevTools shortcuts fallback (F12, Ctrl+Shift+I / Cmd+Option+I)
        if (input && input.type === 'keyDown') {
            const isMac = typeof process !== 'undefined' && process.platform === 'darwin';
            const isF12 = input.key === 'F12' || input.code === 'F12';
            const isCtrlShiftI = !isMac && !!input.control && !!input.shift && (input.key === 'I' || input.key === 'i' || input.code === 'KeyI');
            const isCmdOptI = isMac && !!input.meta && !!input.alt && (input.key === 'I' || input.key === 'i' || input.code === 'KeyI');
            if (isF12 || isCtrlShiftI || isCmdOptI) {
                if (event && typeof event.preventDefault === 'function') {
                    event.preventDefault();
                }
                let isKahin = false;
                try {
                    const { browserEngineManager } = require('../ui/engine_toggle');
                    if (browserEngineManager && browserEngineManager.getActiveEngine() === 'kahin') {
                        isKahin = true;
                        const { kahinProcessManager } = require('../engine/kahin_process');
                        kahinProcessManager.triggerFirefoxDevTools();
                    }
                }
                catch { }
                if (isKahin)
                    return true;
                if (webContents && !webContents.isDestroyed?.() && typeof webContents.openDevTools === 'function') {
                    if (typeof webContents.isDevToolsOpened === 'function' && webContents.isDevToolsOpened()) {
                        webContents.closeDevTools();
                    }
                    else {
                        webContents.openDevTools({ mode: 'detach' });
                    }
                }
                return true;
            }
        }
        return false;
    }
    /**
     * Dispatch context-menu customization.
     */
    dispatchContextMenu(params, webContents, menuTemplate) {
        const originalLength = menuTemplate.length;
        // 1. Let custom contributors modify or add to the menu
        for (const contributor of this.contextMenuContributors) {
            try {
                contributor(params, webContents, menuTemplate);
            }
            catch (err) {
                console.error('[CodexBrowserMod] Error in context menu contributor:', err);
            }
        }
        // 2. If no contributor added a developer submenu, add the built-in baseline submenu
        const hasDeveloperSubmenu = menuTemplate.some(item => item.label && (item.label.includes('Geliştirici') || item.label.includes('Developer')));
        if (!hasDeveloperSubmenu) {
            const isMac = typeof process !== 'undefined' && process.platform === 'darwin';
            const developerSubmenu = [
                {
                    label: 'Öğeyi Denetle (Inspect Element)',
                    accelerator: isMac ? 'Cmd+Option+C' : 'Ctrl+Shift+C',
                    click: () => {
                        if (webContents && !webContents.isDestroyed()) {
                            if (typeof webContents.isDevToolsOpened === 'function' && !webContents.isDevToolsOpened()) {
                                webContents.openDevTools({ mode: 'detach' });
                            }
                            if (typeof webContents.inspectElement === 'function' && params) {
                                const x = typeof params.x === 'number' ? params.x : 0;
                                const y = typeof params.y === 'number' ? params.y : 0;
                                webContents.inspectElement(x, y);
                            }
                            if (webContents.devToolsWebContents && !webContents.devToolsWebContents.isDestroyed()) {
                                webContents.devToolsWebContents.focus();
                            }
                        }
                    }
                },
                {
                    label: 'Ayrı DevTools Konsolu (Detached Console)',
                    accelerator: 'F12',
                    click: () => {
                        if (webContents && !webContents.isDestroyed()) {
                            if (typeof webContents.isDevToolsOpened === 'function' && webContents.isDevToolsOpened()) {
                                webContents.devToolsWebContents?.focus();
                            }
                            else {
                                webContents.openDevTools({ mode: 'detach' });
                            }
                        }
                    }
                },
                {
                    label: 'Ağ Trafiği (Network)',
                    click: () => {
                        if (webContents && !webContents.isDestroyed()) {
                            webContents.openDevTools({ mode: 'detach' });
                            if (webContents.devToolsWebContents && !webContents.devToolsWebContents.isDestroyed()) {
                                webContents.devToolsWebContents.executeJavaScript(`
                  try { UI.inspectorView.showPanel('network'); } catch (e) {}
                `).catch(() => { });
                            }
                        }
                    }
                },
                {
                    label: 'Çerezler / Depolama (Storage / Cookies)',
                    click: () => {
                        if (webContents && !webContents.isDestroyed()) {
                            webContents.openDevTools({ mode: 'detach' });
                            if (webContents.devToolsWebContents && !webContents.devToolsWebContents.isDestroyed()) {
                                webContents.devToolsWebContents.executeJavaScript(`
                  try { UI.inspectorView.showPanel('resources'); } catch (e) {}
                `).catch(() => { });
                            }
                        }
                    }
                },
                { type: 'separator' },
                {
                    label: 'Sayfa Kaynağı (View Source)',
                    accelerator: isMac ? 'Cmd+Option+U' : 'Ctrl+U',
                    click: () => {
                        if (webContents && !webContents.isDestroyed()) {
                            const url = typeof webContents.getURL === 'function' ? webContents.getURL() : '';
                            if (url && url !== 'about:blank' && typeof webContents.loadURL === 'function') {
                                // If a tab opening function exists, invoke it; otherwise open in browser window
                                console.log(`[CodexBrowserMod] Viewing source for: view-source:${url}`);
                            }
                        }
                    }
                },
                {
                    label: 'Sert Yenileme (Hard Reload)',
                    accelerator: isMac ? 'Cmd+Shift+R' : 'Ctrl+F5',
                    click: () => {
                        if (webContents && !webContents.isDestroyed()) {
                            if (typeof webContents.reloadIgnoringCache === 'function') {
                                webContents.reloadIgnoringCache();
                            }
                        }
                    }
                }
            ];
            menuTemplate.push({ type: 'separator' });
            menuTemplate.push({
                label: 'Geliştirici Seçenekleri',
                submenu: developerSubmenu
            });
        }
    }
    /**
     * Dispatch CDP command through interceptors.
     * If an interceptor handles the command, its Promise result is returned.
     * Otherwise falls back to defaultExecutor(tabId, method, params).
     */
    async dispatchExecuteCdpCommand(tabId, method, params, defaultExecutor) {
        this.totalCdpIntercepted++;
        for (const interceptor of this.cdpInterceptors) {
            try {
                const resultPromise = interceptor(tabId, method, params, defaultExecutor);
                if (resultPromise !== undefined) {
                    const result = await resultPromise;
                    if (result !== undefined) {
                        return result;
                    }
                }
            }
            catch (err) {
                console.error(`[CodexBrowserMod] Error in CDP interceptor for method "${method}":`, err);
                throw err;
            }
        }
        if (typeof defaultExecutor === 'function') {
            return await defaultExecutor(tabId, method, params);
        }
        return undefined;
    }
    /**
     * Dispatch mouse movement.
     */
    async dispatchMoveMouse(tabId, targetX, targetY, options = {}) {
        this.totalMouseMoves++;
        for (const handler of this.mouseMovementHandlers) {
            try {
                const resultPromise = handler(tabId, targetX, targetY, options);
                if (resultPromise !== undefined) {
                    const result = await resultPromise;
                    if (result !== undefined) {
                        return;
                    }
                }
            }
            catch (err) {
                console.error('[CodexBrowserMod] Error in mouse movement handler:', err);
            }
        }
        // Default fallback: instantaneous move recorded
    }
    /**
     * Dispatch user activity detection for co-browsing yield.
     */
    dispatchBeforeMouseEvent(event, webContents) {
        this.lastUserActivityTimestamp = Date.now();
        for (const listener of this.userActivityListeners) {
            try {
                listener(event, webContents);
            }
            catch (err) {
                console.error('[CodexBrowserMod] Error in user activity listener:', err);
            }
        }
    }
    getState() {
        return {
            version: '1.0.0',
            initialized: this.initialized,
            initTimestamp: this.initTimestamp,
            activePlugins: Array.from(this.plugins.keys()),
            lastUserActivityTimestamp: this.lastUserActivityTimestamp,
            totalCdpCommandsIntercepted: this.totalCdpIntercepted,
            totalMouseMovesHandled: this.totalMouseMoves
        };
    }
    reset() {
        this.plugins.clear();
        this.cdpInterceptors = [];
        this.inputInterceptors = [];
        this.contextMenuContributors = [];
        this.mouseMovementHandlers = [];
        this.userActivityListeners = [];
        this.context = null;
        this.initialized = false;
        this.initTimestamp = null;
        this.lastUserActivityTimestamp = null;
        this.totalCdpIntercepted = 0;
        this.totalMouseMoves = 0;
    }
}
exports.HookRegistry = HookRegistry;
// Global singleton instance
exports.hookRegistry = HookRegistry.getInstance();
/**
 * Standard M1 Hook Ingestion Contracts exported as top-level functions
 * matching PROJECT.md interface definitions exactly.
 */
function initBrowserMod(context) {
    exports.hookRegistry.init(context);
}
function onBeforeInputEvent(event, input, webContents) {
    return exports.hookRegistry.dispatchBeforeInputEvent(event, input, webContents);
}
function onContextMenu(params, webContents, menuTemplate) {
    exports.hookRegistry.dispatchContextMenu(params, webContents, menuTemplate);
}
async function onExecuteCdpCommand(tabId, method, params, defaultExecutor) {
    return await exports.hookRegistry.dispatchExecuteCdpCommand(tabId, method, params, defaultExecutor);
}
async function onMoveMouse(tabId, targetX, targetY, options = {}) {
    await exports.hookRegistry.dispatchMoveMouse(tabId, targetX, targetY, options);
}
function onBeforeMouseEvent(event, webContents) {
    exports.hookRegistry.dispatchBeforeMouseEvent(event, webContents);
}
//# sourceMappingURL=index.js.map