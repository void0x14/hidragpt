"use strict";
/**
 * Codex Browser Mod - Milestone 3: Humanized Interaction
 * Preload Script Sanitizer & Hardware Cursor Unsuppression (Feature F10)
 *
 * Neutralizes cursor suppression in ChatGPT Desktop browser-page-preload.js:
 * - Detects and replaces `cursor: none !important` with `cursor: auto !important`.
 * - Preserves user-select and accompanying CSS rules.
 * - Handles various whitespace and case variations safely.
 * - Leaves standard cursor declarations (pointer, default, etc.) unaffected.
 * - Optimized for linear-time scanning across large minified bundles (>5MB).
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
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.patchPreloadScript = patchPreloadScript;
exports.hasCursorSuppression = hasCursorSuppression;
exports.patchPreloadFile = patchPreloadFile;
const fs = __importStar(require("fs"));
/**
 * Regular expression matching `cursor: none !important` with flexible whitespace
 * and case insensitivity.
 */
const CURSOR_NONE_REGEX = /cursor\s*:\s*none\s*!important/gi;
/**
 * Sanitizes preload script source code, replacing cursor suppression styles
 * with visible hardware cursor rules.
 */
function patchPreloadScript(sourceCode) {
    if (!sourceCode || typeof sourceCode !== 'string') {
        return sourceCode || '';
    }
    // Fast-path: check if cursor: none appears before regex replacement
    if (!sourceCode.toLowerCase().includes('cursor')) {
        return sourceCode;
    }
    return sourceCode.replace(CURSOR_NONE_REGEX, 'cursor: auto !important');
}
/**
 * Inspects whether a preload script contains active cursor: none suppression rules.
 */
function hasCursorSuppression(sourceCode) {
    if (!sourceCode)
        return false;
    CURSOR_NONE_REGEX.lastIndex = 0;
    return CURSOR_NONE_REGEX.test(sourceCode);
}
/**
 * Reads, patches, and writes a preload script file in-place if suppression is detected.
 * Returns true if modifications were applied, false if already clean.
 */
async function patchPreloadFile(filePath) {
    if (!fs.existsSync(filePath)) {
        return false;
    }
    const content = await fs.promises.readFile(filePath, 'utf8');
    if (!hasCursorSuppression(content)) {
        return false;
    }
    const patched = patchPreloadScript(content);
    await fs.promises.writeFile(filePath, patched, 'utf8');
    return true;
}
//# sourceMappingURL=preload_patch.js.map