"use strict";
/**
 * Codex Browser Mod - Milestone 3: Humanized Interaction & Co-Browsing Engine
 * Entry Point & ModPlugin Export (Requirement R2, Features F08, F09, F10, F11)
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
exports.humanizedInteractionPlugin = exports.Humanizer = void 0;
exports.streamCursorTrajectory = streamCursorTrajectory;
const bezier_1 = require("./bezier");
const smooth_scroll_1 = require("./smooth_scroll");
const co_browsing_1 = require("./co_browsing");
__exportStar(require("./bezier"), exports);
__exportStar(require("./smooth_scroll"), exports);
__exportStar(require("./co_browsing"), exports);
__exportStar(require("./preload_patch"), exports);
/**
 * Humanizer class conforming to PROJECT.md § M3 Interface Contract.
 */
class Humanizer {
    static lastCoordinates = new Map();
    static generateTrajectory(from, to, options) {
        return (0, bezier_1.generateBezierTrajectory)(from.x, from.y, to.x, to.y, options);
    }
    static async dispatchSmoothScroll(webContents, deltaY, durationMs) {
        const frameDelay = durationMs && durationMs > 0 ? Math.round(durationMs / 25) : 0;
        await (0, smooth_scroll_1.dispatchSmoothScroll)(webContents, deltaY, {
            frameDelayMs: frameDelay,
            signal: co_browsing_1.defaultCoBrowsingController.createMovementSignal() ?? undefined
        });
    }
    static async dispatchHumanMouseMove(webContents, target, options = {}) {
        if (!webContents || (typeof webContents.isDestroyed === 'function' && webContents.isDestroyed())) {
            return;
        }
        if (co_browsing_1.defaultCoBrowsingController.isUserInteracting()) {
            return;
        }
        const startX = options.startX ?? 100;
        const startY = options.startY ?? 100;
        const trajectory = (0, bezier_1.generateBezierTrajectory)(startX, startY, target.x, target.y, options);
        const signal = co_browsing_1.defaultCoBrowsingController.createMovementSignal();
        for (const pt of trajectory) {
            if (signal?.aborted || co_browsing_1.defaultCoBrowsingController.isUserInteracting()) {
                break;
            }
            if (typeof webContents.sendInputEvent === 'function') {
                webContents.sendInputEvent({
                    type: 'mouseMove',
                    x: pt.x,
                    y: pt.y
                });
            }
        }
    }
}
exports.Humanizer = Humanizer;
// Track last cursor positions per tabId for momentum continuity
const tabPositions = new Map();
const tabTangents = new Map();
/**
 * humanizedInteractionPlugin conforming to ModPlugin from src/hooks/types.ts
 */
exports.humanizedInteractionPlugin = {
    name: 'humanized-interaction',
    version: '1.0.0',
    init(_context) {
        console.log('[CodexBrowserMod:Interaction] Humanized Interaction Plugin initialized.');
    },
    /**
     * Intercepts agent mouse movements to generate natural Bézier curves
     * and yields immediately if the human user has taken control.
     */
    async onMoveMouse(tabId, targetX, targetY, options = {}) {
        // If human is actively moving the mouse, yield agent control immediately
        if (co_browsing_1.defaultCoBrowsingController.isUserInteracting()) {
            return;
        }
        const currentPos = tabPositions.get(tabId) || { x: 100, y: 100 };
        const prevTangent = tabTangents.get(tabId);
        const trajOptions = {
            ...options,
            entryDir: options.entryDir || prevTangent
        };
        const trajectory = (0, bezier_1.generateBezierTrajectory)(currentPos.x, currentPos.y, targetX, targetY, trajOptions);
        const signal = co_browsing_1.defaultCoBrowsingController.createMovementSignal();
        const delays = (0, bezier_1.generateStepDelays)(trajectory.length, options.speed ? 4.0 / options.speed : 4.0, options.jitter ?? 2.0);
        for (let i = 0; i < trajectory.length; i++) {
            if (signal?.aborted || co_browsing_1.defaultCoBrowsingController.isUserInteracting()) {
                break;
            }
            const pt = trajectory[i];
            tabPositions.set(tabId, pt);
            if (options.waitForArrival && delays[i] && delays[i] > 0) {
                await new Promise(resolve => setTimeout(resolve, delays[i]));
            }
        }
        const finalPt = trajectory[trajectory.length - 1];
        tabPositions.set(tabId, finalPt);
        if (trajectory.length >= 2) {
            const p1 = trajectory[trajectory.length - 2];
            const p2 = trajectory[trajectory.length - 1];
            tabTangents.set(tabId, [p2.x - p1.x, p2.y - p1.y]);
        }
    },
    /**
     * Detects user hardware mouse interactions (movement, clicks, scroll)
     * to immediately yield precedence to human driver.
     */
    onBeforeMouseEvent(event, _webContents) {
        co_browsing_1.defaultCoBrowsingController.onUserActivityDetected();
    },
    /**
     * Detects user hardware keystrokes to yield precedence to human driver.
     */
    onBeforeInputEvent(event, input, _webContents) {
        if (input && (input.type === 'keyDown' || input.type === 'char')) {
            co_browsing_1.defaultCoBrowsingController.onUserActivityDetected();
        }
        // Return false / undefined so we do not block shortcuts or DevTools handlers
        return false;
    }
};
/**
 * Streams Bézier trajectory points directly to Browser Host setBrowserUseCursor instances
 * so the renderer's visual cursor smoothly traces the curve in real time.
 */
async function streamCursorTrajectory(hosts, session, tab, moveSequence, params) {
    const tabId = tab?.browserTabId || params.tabId || 'default';
    const targetX = Math.round(params.x);
    const targetY = Math.round(params.y);
    // If human is actively touching mouse, yield immediately and snap to destination
    if (co_browsing_1.defaultCoBrowsingController.isUserInteracting()) {
        let result = false;
        for (const a of hosts) {
            if (a && typeof a.setBrowserUseCursor === 'function') {
                result = a.setBrowserUseCursor({
                    moveSequence,
                    sessionConversationId: session?.conversationId,
                    tabId: tab?.cdpTabId,
                    turnId: session?.turnId,
                    x: targetX,
                    y: targetY
                }, tab?.browserTabId) || result;
            }
        }
        return result;
    }
    const currentPos = tabPositions.get(tabId) || { x: 100, y: 100 };
    const prevTangent = tabTangents.get(tabId);
    const trajectory = (0, bezier_1.generateBezierTrajectory)(currentPos.x, currentPos.y, targetX, targetY, {
        entryDir: prevTangent,
        speed: params.speed,
        jitter: params.jitter
    });
    let anyHostUpdated = false;
    const signal = co_browsing_1.defaultCoBrowsingController.createMovementSignal();
    const stepDelayMs = 12; // smooth 80fps visual animation in renderer
    for (let i = 0; i < trajectory.length; i++) {
        // If user takes control during movement, break immediately!
        if (signal?.aborted || co_browsing_1.defaultCoBrowsingController.isUserInteracting()) {
            break;
        }
        const pt = trajectory[i];
        const px = Math.round(pt.x);
        const py = Math.round(pt.y);
        tabPositions.set(tabId, { x: px, y: py });
        for (const a of hosts) {
            if (a && typeof a.setBrowserUseCursor === 'function') {
                anyHostUpdated = a.setBrowserUseCursor({
                    moveSequence,
                    sessionConversationId: session?.conversationId,
                    tabId: tab?.cdpTabId,
                    turnId: session?.turnId,
                    x: px,
                    y: py
                }, tab?.browserTabId) || anyHostUpdated;
            }
        }
        if (i < trajectory.length - 1) {
            await new Promise(r => setTimeout(r, stepDelayMs));
        }
    }
    // Ensure final target coordinate is set
    for (const a of hosts) {
        if (a && typeof a.setBrowserUseCursor === 'function') {
            anyHostUpdated = a.setBrowserUseCursor({
                moveSequence,
                sessionConversationId: session?.conversationId,
                tabId: tab?.cdpTabId,
                turnId: session?.turnId,
                x: targetX,
                y: targetY
            }, tab?.browserTabId) || anyHostUpdated;
        }
    }
    tabPositions.set(tabId, { x: targetX, y: targetY });
    if (trajectory.length >= 2) {
        const p1 = trajectory[trajectory.length - 2];
        const p2 = trajectory[trajectory.length - 1];
        tabTangents.set(tabId, [p2.x - p1.x, p2.y - p1.y]);
    }
    return anyHostUpdated;
}
//# sourceMappingURL=index.js.map