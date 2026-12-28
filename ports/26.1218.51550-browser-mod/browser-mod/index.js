"use strict";
/**
 * Codex Browser Mod - Main Mod Entry Point
 * ChatGPT Desktop (Codex Electron App) Browser Modification
 *
 * Integrates:
 * - M1: Hook Architecture Core (src/hooks)
 * - M2: Kahin / Camoufox Engine & Protocol Bridge (src/engine)
 * - M2: Toolbar Engine Toggle (src/ui)
 * - M3: Humanized Interaction & Co-Browsing (src/interaction)
 * - M4: DevTools Shortcuts & Context Menu (src/devtools)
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
exports.MOD_VERSION = exports.MOD_NAME = void 0;
exports.registerDefaultPlugins = registerDefaultPlugins;
exports.initBrowserMod = initBrowserMod;
exports.getModStatus = getModStatus;
exports.logModEvent = logModEvent;
__exportStar(require("./hooks"), exports);
__exportStar(require("./engine"), exports);
__exportStar(require("./ui"), exports);
__exportStar(require("./interaction"), exports);
__exportStar(require("./devtools"), exports);
exports.MOD_NAME = 'codex-browser-mod';
exports.MOD_VERSION = '1.0.0';
const hooks_1 = require("./hooks");
const engine_1 = require("./engine");
const interaction_1 = require("./interaction");
const devtools_1 = require("./devtools");
/**
 * Register all built-in mod plugins (Kahin Engine, Humanized Interaction, DevTools)
 * with the centralized HookRegistry.
 */
function registerDefaultPlugins() {
    if (!hooks_1.hookRegistry.getPlugin(engine_1.kahinEnginePlugin.name)) {
        hooks_1.hookRegistry.registerPlugin(engine_1.kahinEnginePlugin);
    }
    if (!hooks_1.hookRegistry.getPlugin(interaction_1.humanizedInteractionPlugin.name)) {
        hooks_1.hookRegistry.registerPlugin(interaction_1.humanizedInteractionPlugin);
    }
    if (!hooks_1.hookRegistry.getPlugin(devtools_1.devToolsPlugin.name)) {
        hooks_1.hookRegistry.registerPlugin(devtools_1.devToolsPlugin);
    }
}
/**
 * Initialize the browser mod with Electron application context.
 * Automatically ensures all default plugins are registered and initialized.
 */
function initBrowserMod(context = {}) {
    // If running in Electron context or default plugins are missing, ensure they are registered
    if (context && (context.electron || context.app || context.ipcMain || context.autoRegisterPlugins)) {
        registerDefaultPlugins();
    }
    (0, hooks_1.initBrowserMod)(context);
    try { require("./bitwarden/index.js").initBitwarden(context); } catch (e) { console.error("[HidraBW] init error:", e); }
    try { require("./diag/index.js").initDiag(context); } catch (e) { console.error("[DotDiag] init error:", e); }
}
// Automatically register default plugins on module execution / load
registerDefaultPlugins();
/**
 * Get current status and runtime telemetry of the browser mod
 */
function getModStatus() {
    return hooks_1.hookRegistry.getState();
}
/**
 * Diagnostic logger for mod initialization and lifecycle events
 */
function logModEvent(event, payload = {}) {
    const timestamp = new Date().toISOString();
    console.log(`[CodexBrowserMod][${timestamp}] ${event}`, payload);
}
//# sourceMappingURL=index.js.map