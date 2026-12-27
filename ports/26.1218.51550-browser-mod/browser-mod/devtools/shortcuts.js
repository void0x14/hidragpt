"use strict";
/**
 * DevTools Keyboard Shortcuts Handler (Milestone 4 - Requirement R3, Feature F12)
 *
 * Intercepts F12 and Ctrl+Shift+I (Cmd+Option+I on macOS) to toggle Chrome DevTools
 * in detached window mode for guest WebContents.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.DevToolsManager = void 0;
exports.handleDevToolsShortcut = handleDevToolsShortcut;
exports.openViewSource = openViewSource;
const engine_toggle_1 = require("../ui/engine_toggle");
const kahin_process_1 = require("../engine/kahin_process");
/**
 * Handles DevTools keyboard shortcuts (F12, Ctrl+Shift+I, Cmd+Option+I).
 *
 * @param webContents Target WebContents instance
 * @param input Keyboard input descriptor
 * @param platform Host OS platform identifier ('darwin', 'linux', 'win32')
 * @returns true if the shortcut was recognized and handled; false otherwise.
 */
function handleDevToolsShortcut(webContents, input, platform = typeof process !== 'undefined' && process.platform ? process.platform : 'linux') {
    if (!webContents || (typeof webContents.isDestroyed === 'function' && webContents.isDestroyed())) {
        return false;
    }
    if (!input || input.type !== 'keyDown') {
        return false;
    }
    const isMac = platform === 'darwin';
    const key = input.key;
    const code = input.code;
    // 1. F12 shortcut
    const isF12 = key === 'F12' || code === 'F12';
    // 2. Ctrl+Shift+I on Linux & Windows
    const isCtrlShiftI = !isMac &&
        Boolean(input.control) &&
        Boolean(input.shift) &&
        (key === 'I' || key === 'i' || code === 'KeyI');
    // 2b. Ctrl+U (Linux/Windows) or Cmd+Option+U (macOS) for View Page Source
    const isCtrlU = !isMac &&
        !input.isAutoRepeat &&
        Boolean(input.control) &&
        !input.shift &&
        !input.alt &&
        !input.meta &&
        (key === 'U' || key === 'u' || code === 'KeyU');
    const isCmdOptU = isMac &&
        !input.isAutoRepeat &&
        Boolean(input.meta) &&
        Boolean(input.alt) &&
        !input.control &&
        !input.shift &&
        (key === 'U' || key === 'u' || code === 'KeyU');
    if (isCtrlU || isCmdOptU) {
        return openViewSource(webContents);
    }
    // 3. Cmd+Option+I on macOS (Darwin)
    const isCmdOptI = isMac &&
        (Boolean(input.meta) || Boolean(input.control)) &&
        Boolean(input.alt) &&
        (key === 'I' || key === 'i' || code === 'KeyI');
    if (isF12 || isCtrlShiftI || isCmdOptI) {
        // Secondary safety check in case destruction happened right before toggle
        if (typeof webContents.isDestroyed === 'function' && webContents.isDestroyed()) {
            return false;
        }
        const activeEngine = engine_toggle_1.browserEngineManager.getActiveEngine();
        if (activeEngine === 'kahin') {
            kahin_process_1.kahinProcessManager.triggerFirefoxDevTools();
            return true;
        }
        if (typeof webContents.isDevToolsOpened === 'function' && webContents.isDevToolsOpened()) {
            if (typeof webContents.closeDevTools === 'function') {
                webContents.closeDevTools();
            }
        }
        else {
            if (typeof webContents.openDevTools === 'function') {
                webContents.openDevTools({ mode: 'detach' });
            }
        }
        return true;
    }
    return false;
}

const viewSourceWindows = new Map();
function bringWindowToFront(win) {
    if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) {
        return;
    }
    try { if (typeof win.isMinimized === 'function' && win.isMinimized()) win.restore(); } catch { }
    try { if (typeof win.show === 'function') win.show(); } catch { }
    try { if (typeof win.moveTop === 'function') win.moveTop(); } catch { }
    try {
        if (typeof win.setAlwaysOnTop === 'function') {
            win.setAlwaysOnTop(true);
            setTimeout(() => {
                try { if (!win.isDestroyed()) win.setAlwaysOnTop(false); } catch { }
            }, 180);
        }
    } catch { }
    try { if (typeof win.focus === 'function') win.focus(); } catch { }
}
/**
 * Opens page source in a dedicated foreground Electron BrowserWindow using view-source:<url>,
 * reusing an existing window for the same URL and falling back to escaped DOM outerHTML if needed.
 */
function openViewSource(webContents) {
    if (engine_toggle_1.browserEngineManager.getActiveEngine() === 'kahin') {
        kahin_process_1.kahinProcessManager.bringWindowToFront();
        return true;
    }
    if (!webContents || (typeof webContents.isDestroyed === 'function' && webContents.isDestroyed())) {
        return false;
    }
    const rawUrl = typeof webContents.getURL === 'function' ? webContents.getURL() : '';
    if (!rawUrl || rawUrl === 'about:blank') {
        return false;
    }
    const targetUrl = rawUrl.startsWith('view-source:') ? rawUrl.slice('view-source:'.length) : rawUrl;
    const viewSourceUrl = `view-source:${targetUrl}`;
    if (typeof webContents.emit === 'function') {
        try { webContents.emit('open-view-source', viewSourceUrl); } catch { }
    }
    const existing = viewSourceWindows.get(targetUrl);
    if (existing && (typeof existing.isDestroyed !== 'function' || !existing.isDestroyed())) {
        bringWindowToFront(existing);
        return true;
    }
    let electron;
    try { electron = require('electron'); } catch { return false; }
    const BrowserWindow = electron && electron.BrowserWindow;
    if (typeof BrowserWindow !== 'function') {
        return false;
    }
    const winOpts = {
        width: 1120,
        height: 780,
        title: `Kaynak: ${targetUrl}`,
        show: true,
        focusable: true,
        skipTaskbar: false,
        autoHideMenuBar: true,
        backgroundColor: '#1e1e1e',
        webPreferences: {
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
        }
    };
    if (webContents.session) {
        winOpts.webPreferences.session = webContents.session;
    }
    const win = new BrowserWindow(winOpts);
    viewSourceWindows.set(targetUrl, win);
    if (typeof win.once === 'function') {
        win.once('closed', () => {
            if (viewSourceWindows.get(targetUrl) === win) {
                viewSourceWindows.delete(targetUrl);
            }
        });
        win.once('ready-to-show', () => bringWindowToFront(win));
    }
    bringWindowToFront(win);
    const loadDomFallback = async () => {
        if (win.isDestroyed() || (typeof webContents.isDestroyed === 'function' && webContents.isDestroyed())) {
            return;
        }
        try {
            const html = await webContents.executeJavaScript('document.documentElement ? document.documentElement.outerHTML : ""');
            const escaped = String(html || '')
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;');
            const page = `<!doctype html><html><head><meta charset="utf-8"><title>Kaynak: ${targetUrl.replace(/[<>&"]/g, '')}</title><style>body{margin:0;background:#1e1e1e;color:#d4d4d4;font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}pre{margin:0;padding:12px 16px;white-space:pre-wrap;word-break:break-word;tab-size:2}</style></head><body><pre>${escaped}</pre></body></html>`;
            const fs = require('node:fs');
            const os = require('node:os');
            const path = require('node:path');
            const tmpPath = path.join(os.tmpdir(), `codex-view-source-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.html`);
            fs.writeFileSync(tmpPath, page, 'utf8');
            win.once('closed', () => { try { fs.unlinkSync(tmpPath); } catch { } });
            await win.loadFile(tmpPath);
            bringWindowToFront(win);
        } catch (err) {
            console.error('[CodexBrowserMod] view-source fallback error:', err);
        }
    };
    win.loadURL(viewSourceUrl).then(() => {
        bringWindowToFront(win);
    }).catch((err) => {
        console.error('[CodexBrowserMod] view-source loadURL failed, using DOM fallback:', err);
        loadDomFallback();
    });
    return true;
}

/**
 * DevToolsManager conforming to PROJECT.md § M4: DevTools & Context Menu Contract.
 */
class DevToolsManager {
    /**
     * Opens DevTools in detached window mode for the target WebContents.
     */
    static openDetachedDevTools(webContents) {
        if (!webContents || (typeof webContents.isDestroyed === 'function' && webContents.isDestroyed())) {
            return;
        }
        if (typeof webContents.openDevTools === 'function') {
            webContents.openDevTools({ mode: 'detach' });
        }
    }
    /**
     * Closes DevTools for the target WebContents.
     */
    static closeDevTools(webContents) {
        if (!webContents || (typeof webContents.isDestroyed === 'function' && webContents.isDestroyed())) {
            return;
        }
        if (typeof webContents.closeDevTools === 'function') {
            webContents.closeDevTools();
        }
    }
    /**
     * Toggles DevTools in detached window mode.
     */
    static toggleDevTools(webContents) {
        if (!webContents || (typeof webContents.isDestroyed === 'function' && webContents.isDestroyed())) {
            return false;
        }
        if (typeof webContents.isDevToolsOpened === 'function' && webContents.isDevToolsOpened()) {
            DevToolsManager.closeDevTools(webContents);
            return false;
        }
        else {
            DevToolsManager.openDetachedDevTools(webContents);
            return true;
        }
    }
    /**
     * Opens detached DevTools and executes inspectElement at clicked coordinates.
     */
    static inspectElementAt(webContents, x, y) {
        if (!webContents || (typeof webContents.isDestroyed === 'function' && webContents.isDestroyed())) {
            return;
        }
        if (typeof webContents.isDevToolsOpened === 'function' && !webContents.isDevToolsOpened()) {
            DevToolsManager.openDetachedDevTools(webContents);
        }
        const safeX = typeof x === 'number' && !isNaN(x) ? x : 0;
        const safeY = typeof y === 'number' && !isNaN(y) ? y : 0;
        if (typeof webContents.inspectElement === 'function') {
            webContents.inspectElement(safeX, safeY);
        }
        if (webContents.devToolsWebContents && !webContents.devToolsWebContents.isDestroyed?.()) {
            webContents.devToolsWebContents.focus?.();
            if (typeof webContents.devToolsWebContents.emit === 'function') {
                webContents.devToolsWebContents.emit('focus');
            }
        }
    }
    /**
     * Handles keyboard shortcuts for DevTools toggling.
     */
    static handleShortcut(webContents, input, platform = typeof process !== 'undefined' && process.platform ? process.platform : 'linux') {
        return handleDevToolsShortcut(webContents, input, platform);
    }
    // Instance wrappers to satisfy interface contract when instantiated
    openDetachedDevTools(webContents) {
        DevToolsManager.openDetachedDevTools(webContents);
    }
    closeDevTools(webContents) {
        DevToolsManager.closeDevTools(webContents);
    }
    toggleDevTools(webContents) {
        return DevToolsManager.toggleDevTools(webContents);
    }
    inspectElementAt(webContents, x, y) {
        DevToolsManager.inspectElementAt(webContents, x, y);
    }
    handleShortcut(webContents, input, platform = typeof process !== 'undefined' && process.platform ? process.platform : 'linux') {
        return DevToolsManager.handleShortcut(webContents, input, platform);
    }
}
exports.DevToolsManager = DevToolsManager;
//# sourceMappingURL=shortcuts.js.map