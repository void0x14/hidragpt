"use strict";
/**
 * Codex Browser Mod - Anti-Detect & Stealth Configuration (Milestone 2)
 *
 * Provides:
 * - Camoufox & BrowserForge stealth launch options (CAMOU_CONFIG_*, user.js preferences)
 * - Fission compatibility configuration (fission.autostart: true, webContentIsolationStrategy: 0)
 * - Cloudflare Turnstile challenge detector & coordinate solver
 * - Synthetic stealth audit probe & scoring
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
exports.STEALTH_PROBE_JS = exports.VERIFY_TURNSTILE_CLEARED_JS = exports.FIND_TURNSTILE_CHECKBOX_JS = exports.TURNSTILE_CHECKBOX_DY_RATIO = exports.TURNSTILE_CHECKBOX_DX = void 0;
exports.getStealthLaunchOptions = getStealthLaunchOptions;
exports.generateUserJs = generateUserJs;
exports.writeProfileUserJs = writeProfileUserJs;
exports.resolveTurnstileWidget = resolveTurnstileWidget;
exports.scoreStealthChecks = scoreStealthChecks;
const fs = __importStar(require("node:fs"));
const path = __importStar(require("node:path"));
/**
 * Standard Turnstile widget geometry constants
 * Normal widget size is 300x65 px; checkbox center is at dx = 20.4, dy = 32.5 (height / 2)
 */
exports.TURNSTILE_CHECKBOX_DX = 20.4;
exports.TURNSTILE_CHECKBOX_DY_RATIO = 0.5;
/**
 * Generates stealth launch options for Camoufox engine
 */
function getStealthLaunchOptions(headless = true) {
    return {
        env: {
            CAMOU_CONFIG_OS: 'Linux',
            CAMOU_CONFIG_ANTIDETECT: '1',
            LIBGL_ALWAYS_SOFTWARE: '1',
            // Prevent ambient proxy leakage
            KAHIN_STEALTH_MODE: '1'
        },
        userPrefs: {
            // Fission configuration: autostart true + webContentIsolationStrategy 0
            // Keeps Fission active for WAF/Cloudflare checks while keeping subframes
            // in the same web process so Juggler retains DOM access.
            'fission.autostart': true,
            'fission.webContentIsolationStrategy': 0,
            'dom.webdriver.enabled': false,
            'privacy.resistFingerprinting': false,
            'media.peerconnection.enabled': true,
            'browser.cache.disk.enable': true,
            'browser.cache.memory.enable': true
        }
    };
}
/**
 * Serializes user preferences dictionary to Firefox user.js format
 */
function generateUserJs(prefs) {
    const lines = Object.entries(prefs).map(([key, value]) => {
        return `user_pref(${JSON.stringify(key)}, ${JSON.stringify(value)});`;
    });
    return lines.join('\n') + '\n';
}
/**
 * Writes user preferences to a profile directory's user.js file
 */
function writeProfileUserJs(profileDir, prefs) {
    const userJsPath = path.join(profileDir, 'user.js');
    const content = generateUserJs(prefs);
    fs.mkdirSync(profileDir, { recursive: true });
    fs.writeFileSync(userJsPath, content, 'utf8');
    return userJsPath;
}
/**
 * Resolves Cloudflare Turnstile widget from HTML and calculates the checkbox click target
 * Handles edge cases, subdomains, and large HTML strings efficiently
 */
function resolveTurnstileWidget(pageHtml, widgetIframeBounds = { x: 100, y: 150, width: 300, height: 65 }) {
    if (!pageHtml || typeof pageHtml !== 'string') {
        return { found: false };
    }
    // Fast check: look for Cloudflare challenge markers
    // Supports challenges.cloudflare.com, subdomains, cf-chl-widget, and cf-turnstile-wrapper
    const hasMarker = pageHtml.includes('challenges.cloudflare.com') ||
        pageHtml.includes('cf-chl-widget') ||
        pageHtml.includes('challenges.cloudflare') ||
        pageHtml.includes('cf-turnstile');
    if (!hasMarker) {
        return { found: false };
    }
    // Checkbox center coordinate calculation:
    // x = widget.x + TURNSTILE_CHECKBOX_DX (20.4)
    // y = widget.y + (widget.height / 2)
    const clickX = Math.round(widgetIframeBounds.x + exports.TURNSTILE_CHECKBOX_DX);
    const clickY = Math.round(widgetIframeBounds.y + (widgetIframeBounds.height * exports.TURNSTILE_CHECKBOX_DY_RATIO));
    return {
        found: true,
        clickTarget: {
            x: clickX,
            y: clickY
        },
        widgetBounds: { ...widgetIframeBounds }
    };
}
/**
 * JavaScript snippet to run inside the Turnstile challenge frame to find the checkbox,
 * traversing both open and closed shadow roots
 */
exports.FIND_TURNSTILE_CHECKBOX_JS = `
(() => {
  function findCheckbox(root) {
    if (!root) return null;
    const direct = root.querySelector && root.querySelector('input[type=checkbox]');
    if (direct) return direct;
    const children = root.querySelectorAll ? root.querySelectorAll('*') : [];
    for (const el of children) {
      const sr = el.shadowRootUnl || el.openOrClosedShadowRoot || el.fakeShadowRoot || el.shadowRoot;
      if (sr) {
        const found = findCheckbox(sr);
        if (found) return found;
      }
    }
    return null;
  }

  const cb = findCheckbox(document);
  if (!cb) return { found: false };
  const rect = cb.getBoundingClientRect();
  return {
    found: true,
    checked: cb.checked,
    x: rect.x + rect.width / 2,
    y: rect.y + rect.height / 2,
    width: rect.width,
    height: rect.height
  };
})()
`;
/**
 * JavaScript snippet to verify Turnstile challenge clearance on the host page
 */
exports.VERIFY_TURNSTILE_CLEARED_JS = `
(() => {
  const title = String(document.title || '').toLowerCase();
  if (title.includes('just a moment')) {
    return { cleared: false, reason: 'title_challenge_pending' };
  }
  const html = String(document.documentElement ? document.documentElement.innerHTML : '').slice(0, 60000).toLowerCase();
  if (html.includes('please complete the captcha')) {
    return { cleared: false, reason: 'captcha_pending' };
  }
  const tokenInput = document.querySelector('input[name="cf-turnstile-response"], input[name="g-recaptcha-response"]');
  const token = (tokenInput && tokenInput.value) || (window.__turnstile_token || '');
  if (token && token.length > 20) {
    return { cleared: true, token: token };
  }
  return { cleared: true };
})()
`;
/**
 * Full 14-check stealth audit script executed inside the page
 */
exports.STEALTH_PROBE_JS = `
((r) => ({
  checks: [
    r("webdriver", navigator.webdriver === undefined || navigator.webdriver === false, navigator.webdriver),
    ((found) => r("cdp-markers", found.length === 0, found.join(",")))((["cdc_", "__selenium", "__webdriver_evaluate", "__playwright", "__pw_", "__lastWatcher"]).filter((m) => Object.getOwnPropertyNames(window).some((p) => p.includes(m)))),
    r("binding-hidden", typeof window.__kahin_dom_stream_v1 === "undefined" || window.__kahin_dom_stream_v1 === null, typeof window.__kahin_dom_stream_v1),
    r("plugins", (navigator.plugins && navigator.plugins.length) > 0, navigator.plugins && navigator.plugins.length),
    r("languages", Array.isArray(navigator.languages) && navigator.languages.length > 0, navigator.languages && navigator.languages.join(",")),
    r("platform", typeof navigator.platform === "string" && navigator.platform.length > 0, navigator.platform),
    r("oscpu", typeof navigator.oscpu === "string" && navigator.oscpu.length > 0, navigator.oscpu),
    ((tz) => r("timezone-sane", typeof tz === "string" && tz.length > 0 && (tz === "UTC" || tz.includes("/")), tz))((() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (e) { return ""; } })()),
    r("screen-sane", screen && screen.width > 0 && screen.height > 0 && window.innerWidth > 0 && window.innerHeight > 0, screen.width + "x" + screen.height),
    ((text) => r("prototype-integrity", text.includes("[native code]"), "native toString"))((() => { try { return Element.prototype.getBoundingClientRect.toString(); } catch (e) { return ""; } })()),
    r("permissions-api", typeof navigator.permissions !== "undefined", typeof navigator.permissions),
    ((ok) => r("webgl", ok, ok ? "webgl api present" : "webgl api missing"))((() => { try { return typeof WebGLRenderingContext !== "undefined" && typeof document.createElement("canvas").getContext === "function"; } catch (e) { return false; } })()),
    r("audio", typeof (window.AudioContext || window.webkitAudioContext) !== "undefined", "AudioContext present"),
    r("hardware-concurrency", typeof navigator.hardwareConcurrency === "number" && navigator.hardwareConcurrency > 0, navigator.hardwareConcurrency),
  ],
}))((check, passed, detail) => ({check, passed: !!passed, detail: String(detail == null ? "" : detail).slice(0, 200)}))
`;
/**
 * Scores stealth audit results
 */
function scoreStealthChecks(checks) {
    const total = checks.length;
    const passed = checks.filter(c => !!c.passed).length;
    return {
        passed,
        total,
        ratio: total > 0 ? passed / total : 0,
        checks
    };
}
//# sourceMappingURL=anti_detect.js.map