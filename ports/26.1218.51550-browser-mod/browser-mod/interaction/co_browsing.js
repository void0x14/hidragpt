"use strict";
/**
 * Codex Browser Mod - Milestone 3: Humanized Interaction
 * Co-Browsing Controller & Precedence Engine (Feature F11)
 *
 * Manages human-agent co-browsing interaction precedence:
 * - Detects user hardware input via before-mouse-event and before-input-event.
 * - Immediately yields agent control via AbortController/AbortSignal on user action.
 * - Maintains 2.8s debounced recovery cooldown before agent resumed interaction.
 * - Guarantees zero cursor conflicts and human primacy.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.defaultCoBrowsingController = exports.CoBrowsingManager = exports.CoBrowsingController = void 0;
class CoBrowsingController {
    userIntervening = false;
    cooldownTimer = null;
    activeAbortController = null;
    yieldEventsCount = 0;
    onYieldChange;
    cooldownDurationMs;
    constructor(onYieldChange, cooldownDurationMs = 2800) {
        this.onYieldChange = onYieldChange;
        this.cooldownDurationMs = cooldownDurationMs;
    }
    /**
     * Called whenever user hardware activity is intercepted.
     * Immediately aborts active agent tasks and resets the recovery cooldown timer.
     */
    onUserActivityDetected() {
        this.userIntervening = true;
        this.yieldEventsCount++;
        if (this.activeAbortController) {
            this.activeAbortController.abort();
            this.activeAbortController = null;
        }
        if (this.onYieldChange) {
            try {
                this.onYieldChange(true);
            }
            catch (err) {
                console.error('[CodexBrowserMod] Error in co-browsing yield callback:', err);
            }
        }
        if (this.cooldownTimer) {
            clearTimeout(this.cooldownTimer);
        }
        this.cooldownTimer = setTimeout(() => {
            this.userIntervening = false;
            this.cooldownTimer = null;
            if (this.onYieldChange) {
                try {
                    this.onYieldChange(false);
                }
                catch (err) {
                    console.error('[CodexBrowserMod] Error in co-browsing restore callback:', err);
                }
            }
        }, this.cooldownDurationMs);
    }
    /**
     * Checks whether the user is currently interacting or within cooldown.
     */
    isUserInteracting() {
        return this.userIntervening;
    }
    /**
     * Alias for isUserInteracting()
     */
    isIntervening() {
        return this.userIntervening;
    }
    /**
     * Manually pause agent interaction for a specified duration in milliseconds.
     */
    pauseAgentInteraction(durationMs) {
        if (durationMs && durationMs > 0) {
            const prevCooldown = this.cooldownDurationMs;
            this.cooldownDurationMs = durationMs;
            this.onUserActivityDetected();
            this.cooldownDurationMs = prevCooldown;
        }
        else {
            this.onUserActivityDetected();
        }
    }
    /**
     * Creates an AbortSignal for an autonomous agent movement or scroll gesture.
     * If a human user is currently intervening, returns null to block agent initiation.
     */
    createMovementSignal() {
        if (this.userIntervening) {
            return null;
        }
        this.activeAbortController = new AbortController();
        return this.activeAbortController.signal;
    }
    /**
     * Resets all controller state to idle and cancels pending cooldown timers.
     */
    reset() {
        if (this.cooldownTimer) {
            clearTimeout(this.cooldownTimer);
            this.cooldownTimer = null;
        }
        if (this.activeAbortController) {
            this.activeAbortController.abort();
            this.activeAbortController = null;
        }
        this.userIntervening = false;
        this.yieldEventsCount = 0;
    }
    /**
     * Attaches listeners to an Electron WebContents instance to intercept
     * hardware mouse and keyboard interactions before DOM propagation.
     */
    attachToWebContents(webContents) {
        if (!webContents || typeof webContents.on !== 'function') {
            return () => { };
        }
        const mouseListener = (_event, mouseEvent) => {
            if (!mouseEvent)
                return;
            const type = mouseEvent.type;
            if (type === 'mouseDown' || type === 'mouseWheel' || type === 'mouseMove' || type === 'mouseUp') {
                this.onUserActivityDetected();
            }
        };
        const inputListener = (_event, input) => {
            if (!input)
                return;
            if (input.type === 'keyDown' || input.type === 'char') {
                this.onUserActivityDetected();
            }
        };
        webContents.on('before-mouse-event', mouseListener);
        webContents.on('before-input-event', inputListener);
        return () => {
            if (typeof webContents.removeListener === 'function') {
                webContents.removeListener('before-mouse-event', mouseListener);
                webContents.removeListener('before-input-event', inputListener);
            }
        };
    }
}
exports.CoBrowsingController = CoBrowsingController;
/**
 * CoBrowsingManager alias for backward compatibility with Survey 3 specifications.
 */
class CoBrowsingManager extends CoBrowsingController {
    constructor(webContents, notifyAgentYield) {
        super(notifyAgentYield);
        if (webContents) {
            this.attachToWebContents(webContents);
        }
    }
    triggerOverride() {
        this.onUserActivityDetected();
    }
}
exports.CoBrowsingManager = CoBrowsingManager;
// Global default instance
exports.defaultCoBrowsingController = new CoBrowsingController();
//# sourceMappingURL=co_browsing.js.map