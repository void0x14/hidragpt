"use strict";
/**
 * Codex Browser Mod - Milestone 3: Humanized Interaction
 * Progressive Smooth Scrolling Engine (Feature F09)
 *
 * Progressive wheel simulation without freezing DOM or Electron event loop:
 * - Decomposes large scroll deltas into progressive wheel dispatch steps.
 * - Applies cubic ease-out velocity curve: progress(t) = 1 - (1 - t)^3.
 * - Prevents abrupt jumps and mimics natural trackpad/inertial wheel physics.
 * - Immediate cancellation on AbortSignal for human co-browsing yield.
 * - Non-blocking async execution preserving renderer frame rate.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.executeSmoothScroll = executeSmoothScroll;
exports.dispatchSmoothScroll = dispatchSmoothScroll;
/**
 * Dispatches progressive wheel delta steps using cubic ease-out progression.
 * Returns the recorded list of incremental wheel deltas dispatched.
 */
async function executeSmoothScroll(dispatchWheel, totalDeltaY, signal, customSteps, frameDelayMs = 0) {
    // If signal is pre-aborted, exit immediately with zero dispatches
    if (signal?.aborted) {
        return [];
    }
    // Zero scroll delta is a no-op
    if (!totalDeltaY || Math.abs(totalDeltaY) === 0) {
        return [];
    }
    // Calculate frame count bounded to safe limits [15..40] unless customSteps specified
    const frames = customSteps && customSteps > 0
        ? Math.max(1, Math.min(Math.round(customSteps), 200))
        : Math.max(15, Math.min(Math.round(Math.abs(totalDeltaY) / 12), 40));
    let dispatched = 0;
    const dispatchedSteps = [];
    for (let i = 1; i <= frames; i++) {
        if (signal?.aborted) {
            break;
        }
        const t = i / frames;
        // Cubic ease-out: 1 - (1 - t)^3 (decelerating toward finish)
        const progress = 1.0 - Math.pow(1.0 - t, 3);
        const targetAtStep = Math.round(totalDeltaY * progress);
        const stepDelta = targetAtStep - dispatched;
        dispatched = targetAtStep;
        if (stepDelta !== 0) {
            await dispatchWheel(0, stepDelta);
            dispatchedSteps.push(stepDelta);
        }
        if (frameDelayMs > 0 && i < frames) {
            await new Promise(resolve => setTimeout(resolve, frameDelayMs));
        }
    }
    return dispatchedSteps;
}
/**
 * High-level helper to smoothly scroll an Electron WebContents instance.
 */
async function dispatchSmoothScroll(webContents, deltaY, options = {}) {
    if (!webContents || (typeof webContents.isDestroyed === 'function' && webContents.isDestroyed())) {
        return [];
    }
    const cursorX = options.x ?? 100;
    const cursorY = options.y ?? 100;
    return await executeSmoothScroll(async (_dx, dy) => {
        if (typeof webContents.isDestroyed === 'function' && webContents.isDestroyed()) {
            return;
        }
        if (typeof webContents.sendInputEvent === 'function') {
            webContents.sendInputEvent({
                type: 'mouseWheel',
                x: cursorX,
                y: cursorY,
                deltaX: 0,
                deltaY: -dy, // standard Electron wheel inverted coordinate convention
                wheelTicksX: 0,
                wheelTicksY: -Math.sign(dy),
                canScroll: true
            });
        }
    }, deltaY, options.signal, options.customSteps, options.frameDelayMs ?? 0);
}
//# sourceMappingURL=smooth_scroll.js.map