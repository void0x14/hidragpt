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