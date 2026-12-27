"use strict";
/**
 * Codex Browser Mod - CDP-to-Juggler Protocol Translator (Milestone 2)
 *
 * Translates standard Chrome DevTools Protocol (CDP) commands into Camoufox Juggler commands.
 * Reference: cdp-kahin-mcp/kahin/the_twins/mirage.py (execute_cdp)
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.clampCoordinate = clampCoordinate;
exports.translateCdpToJuggler = translateCdpToJuggler;
/**
 * Normalizes and clamps mouse/pointer coordinates to prevent Camoufox deadlock.
 * Coordinate (0, 0) causes a 30-second hang on Camoufox Juggler.
 */
function clampCoordinate(coord, min = 1.0) {
    if (coord === undefined || coord === null || isNaN(coord)) {
        return min;
    }
    return Math.max(min, coord);
}
/**
 * Translates a CDP method call and its parameters to Juggler wire protocol format.
 */
function translateCdpToJuggler(method, params = {}, sessionId) {
    const p = params || {};
    // 1. Handshake methods: Juggler is inherently event-driven and does not require
    // explicit client activation handshakes. Return empty object immediately.
    if (method.endsWith('.enable') ||
        method.endsWith('.disable') ||
        method.startsWith('DOM.') ||
        method === 'Accessibility.enable' ||
        method === 'Accessibility.disable') {
        return {};
    }
    const [domain, command] = method.split('.');
    // 2. Input domain mapping
    if (domain === 'Input') {
        if (command === 'insertText') {
            return {
                method: 'Page.insertText',
                params: { text: p.text || '' },
                sessionId
            };
        }
        if (command === 'dispatchKeyEvent') {
            const typeMap = {
                keyDown: 'keydown',
                keyUp: 'keyup',
                rawKeyDown: 'rawkeydown',
                char: 'char'
            };
            const keyType = typeMap[p.type] || (typeof p.type === 'string' ? p.type.toLowerCase() : p.type);
            const keyCode = p.windowsVirtualKeyCode || p.keyCode || (p.key && p.key.length === 1 ? p.key.charCodeAt(0) : 0);
            const keyParams = {
                type: keyType,
                key: p.key || '',
                keyCode: keyCode,
                location: p.location || 0,
                code: p.code || '',
                repeat: !!p.autoRepeat
            };
            if (p.text !== undefined) {
                keyParams.text = p.text;
            }
            return {
                method: 'Page.dispatchKeyEvent',
                params: keyParams,
                sessionId
            };
        }
        if (command === 'dispatchMouseEvent') {
            if (p.type === 'mouseWheel') {
                return {
                    method: 'Page.dispatchWheelEvent',
                    params: {
                        x: clampCoordinate(p.x, 1.0),
                        y: clampCoordinate(p.y, 1.0),
                        deltaX: p.deltaX || 0,
                        deltaY: p.deltaY || 0,
                        deltaZ: 0.0,
                        modifiers: p.modifiers || 0
                    },
                    sessionId
                };
            }
            const typeMap = {
                mousePressed: 'mousedown',
                mouseReleased: 'mouseup',
                mouseMoved: 'mousemove'
            };
            const buttonMap = {
                left: 0,
                middle: 1,
                right: 2,
                back: 3,
                forward: 4
            };
            // Clamp coordinates to at least (1.0, 1.0) to prevent Camoufox deadlock
            const safeX = clampCoordinate(p.x, 1.0);
            const safeY = clampCoordinate(p.y, 1.0);
            const eventType = typeMap[p.type] || p.type;
            let buttonNum = 0;
            if (p.button !== undefined && buttonMap[p.button] !== undefined) {
                buttonNum = buttonMap[p.button];
            }
            else if (p.type === 'mouseMoved') {
                buttonNum = 0;
            }
            else {
                buttonNum = 0; // Default to left button (0) for click events
            }
            const buttons = p.buttons !== undefined ? p.buttons : (eventType === 'mousedown' ? 1 : 0);
            const resultParams = {
                type: eventType,
                x: safeX,
                y: safeY,
                button: buttonNum,
                buttons: buttons,
                modifiers: p.modifiers || 0
            };
            if (p.clickCount !== undefined) {
                resultParams.clickCount = p.clickCount;
            }
            else if (eventType === 'mousedown' || eventType === 'mouseup') {
                resultParams.clickCount = 1;
            }
            return {
                method: 'Page.dispatchMouseEvent',
                params: resultParams,
                sessionId
            };
        }
    }
    // 3. Emulation domain mapping
    if (domain === 'Emulation') {
        if (command === 'setDeviceMetricsOverride') {
            return {
                method: 'Browser.setDefaultViewport',
                params: {
                    viewportSize: { width: p.width, height: p.height },
                    deviceScaleFactor: p.deviceScaleFactor || 1
                }
            };
        }
        if (command === 'setUserAgentOverride') {
            return {
                method: 'Browser.setUserAgentOverride',
                params: { userAgent: p.userAgent }
            };
        }
        if (command === 'setLocaleOverride') {
            return {
                method: 'Browser.setLocaleOverride',
                params: { locale: p.locale }
            };
        }
        if (command === 'setTimezoneOverride') {
            return {
                method: 'Browser.setTimezoneOverride',
                params: { timezoneId: p.timezoneId }
            };
        }
        if (command === 'setGeolocationOverride') {
            return {
                method: 'Browser.setGeolocationOverride',
                params: {
                    geolocation: p.latitude !== undefined ? {
                        latitude: p.latitude,
                        longitude: p.longitude,
                        accuracy: p.accuracy
                    } : null
                }
            };
        }
        if (command === 'setTouchEmulationEnabled') {
            return {
                method: 'Browser.setTouchOverride',
                params: { hasTouch: !!p.enabled }
            };
        }
        if (command === 'setEmulatedMedia') {
            return {
                method: 'Page.setEmulatedMedia',
                params: { type: p.media || 'screen' },
                sessionId
            };
        }
    }
    // 4. Target domain mapping
    if (domain === 'Target') {
        if (command === 'createTarget') {
            return {
                method: 'Browser.newPage',
                params: { url: p.url || 'about:blank' }
            };
        }
        if (command === 'closeTarget') {
            return {
                method: 'Browser.removePage',
                params: { pageId: p.targetId || p.pageId }
            };
        }
        if (command === 'activateTarget') {
            return {
                method: 'Page.bringToFront',
                params: {},
                sessionId: p.targetId
            };
        }
        if (command === 'attachToTarget') {
            return {
                method: 'Page.bringToFront',
                params: {},
                sessionId: p.targetId
            };
        }
        if (command === 'setAutoAttach' || command === 'detachFromTarget') {
            // Juggler automatically attaches and routes targets
            return {};
        }
    }
    // 5. Network domain mapping
    if (domain === 'Network') {
        if (command === 'clearBrowserCookies') {
            return { method: 'Browser.clearCookies', params: {} };
        }
        if (command === 'clearBrowserCache') {
            return { method: 'Browser.clearCache', params: {} };
        }
        if (command === 'setCacheDisabled') {
            return {
                method: 'Page.setCacheDisabled',
                params: { cacheDisabled: !!p.cacheDisabled },
                sessionId
            };
        }
        if (command === 'getResponseBody') {
            return {
                method: 'Network.getResponseBody',
                params: { requestId: p.requestId },
                sessionId
            };
        }
        if (command === 'continueInterceptedRequest') {
            return {
                method: 'Network.resumeInterceptedRequest',
                params: p,
                sessionId
            };
        }
        if (command === 'setRequestInterception') {
            return {
                method: 'Network.setRequestInterception',
                params: { enabled: !!p.enabled },
                sessionId
            };
        }
    }
    // 6. Page domain mapping & layout metrics polyfill
    if (domain === 'Page') {
        if (command === 'getLayoutMetrics') {
            // Page.getLayoutMetrics does not exist natively in Juggler.
            // Polyfilled via synthetic JavaScript evaluation measuring the DOM geometry.
            return {
                method: 'Runtime.evaluate',
                params: {
                    expression: `({
            contentSize: {
              width: Math.max(document.documentElement.scrollWidth || 0, document.body?.scrollWidth || 0, window.innerWidth || 0),
              height: Math.max(document.documentElement.scrollHeight || 0, document.body?.scrollHeight || 0, window.innerHeight || 0)
            },
            layoutViewport: {
              pageX: window.scrollX || 0,
              pageY: window.scrollY || 0,
              clientWidth: document.documentElement.clientWidth || window.innerWidth || 0,
              clientHeight: document.documentElement.clientHeight || window.innerHeight || 0
            },
            visualViewport: {
              offsetX: 0,
              offsetY: 0,
              pageX: window.scrollX || 0,
              pageY: window.scrollY || 0,
              clientWidth: window.innerWidth || 0,
              clientHeight: window.innerHeight || 0,
              scale: 1,
              zoom: window.devicePixelRatio || 1
            }
          })`,
                    returnByValue: true
                },
                sessionId
            };
        }
        if (command === 'captureScreenshot') {
            return {
                method: 'Page.captureScreenshot',
                params: p,
                sessionId
            };
        }
        if (command === 'stopLoading') {
            return {
                method: 'Runtime.evaluate',
                params: { expression: 'window.stop()' },
                sessionId
            };
        }
    }
    // Fallback: pass-through if already in Juggler syntax or unknown domain
    return { method, params: p, sessionId };
}
//# sourceMappingURL=cdp_translator.js.map