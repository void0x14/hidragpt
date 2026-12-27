"use strict";
/**
 * DevTools & Context Menu Module Entry Point (Milestone 4)
 * ChatGPT Desktop (Codex Electron App) Browser Mod
 *
 * Implements Requirement R3 (Features F12, F13, F14, F15) and exports devToolsPlugin.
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
exports.devToolsPlugin = void 0;
exports.registerDevToolsPlugin = registerDevToolsPlugin;
const hooks_1 = require("../hooks");
const shortcuts_1 = require("./shortcuts");
const context_menu_1 = require("./context_menu");
__exportStar(require("./shortcuts"), exports);
__exportStar(require("./context_menu"), exports);
/**
 * devToolsPlugin conforming to ModPlugin interface (M1 ↔ M4 contract).
 */
exports.devToolsPlugin = {
    name: 'devtools',
    version: '1.0.0',
    init: (_context) => {
        // Initialization hook for devtools plugin
    },
    onBeforeInputEvent: (event, input, webContents) => {
        const handled = (0, shortcuts_1.handleDevToolsShortcut)(webContents, input);
        if (handled) {
            if (event && typeof event.preventDefault === 'function') {
                event.preventDefault();
            }
            return true;
        }
        return false;
    },
    onContextMenu: (params, webContents, menuTemplate) => {
        (0, context_menu_1.contributeContextMenu)(params, webContents, menuTemplate);
    }
};
/**
 * Registers the devToolsPlugin with the centralized HookRegistry.
 */
function registerDevToolsPlugin() {
    hooks_1.hookRegistry.registerPlugin(exports.devToolsPlugin);
}
exports.default = exports.devToolsPlugin;
//# sourceMappingURL=index.js.map