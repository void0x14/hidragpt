"use strict";
/**
 * Codex Browser Mod - Milestone 3: Humanized Interaction
 * Bézier Mouse Movement Generator (Feature F08)
 *
 * Pure TypeScript port of cdp-kahin-mcp (kahin/humanize.py):
 * - Momentum-aware cubic Bézier curves with distance-adaptive steps (10..120).
 * - Ease-in-out velocity profile: easeInOutSine(t) = 0.5 - 0.5 * cos(pi * t).
 * - Momentum direction blending (entryDir) connecting consecutive gestures.
 * - Tapered organic lateral wobble (sinusoidal wave + Gaussian-like noise).
 * - Strict monotonic progress along segment axis to avoid artificial loops.
 * - Natural target overshoot with smooth settling correction.
 * - Strict coordinate clamping (>= 1.0) to prevent Camoufox (0, 0) deadlock.
 * - Variable step delays (faster mid-path, slower near endpoints).
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.stepDelays = void 0;
exports.easeInOutSine = easeInOutSine;
exports.blendDirection = blendDirection;
exports.generateBezierTrajectory = generateBezierTrajectory;
exports.generateStepDelays = generateStepDelays;
exports.jitteredDelay = jitteredDelay;
exports.typingCadence = typingCadence;
const DEFAULT_JITTER = 2.0;
const JITTER_MAX = 20.0;
const STEPS_MIN = 2;
const STEPS_MAX = 200;
const AUTO_STEP_PIXELS = 5.0; // ~1 dispatched point per 5px of travel
const AUTO_STEPS_MIN = 10;
const AUTO_STEPS_MAX = 120;
const COORD_MIN = 1.0;
/**
 * Deterministic pseudo-random number generator (Mulberry32).
 * Used when an optional seed is provided; falls back to Math.random.
 */
function createRng(seed) {
    if (seed === undefined || seed === null) {
        return Math.random;
    }
    let s = Math.floor(seed) >>> 0;
    return function mulberry32() {
        s = (s + 0x6d2b79f5) >>> 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
/**
 * Gaussian distribution approximation using Box-Muller transform
 */
function randomGaussian(rng, mean = 0.0, stdDev = 1.0) {
    const u1 = Math.max(1e-15, rng());
    const u2 = rng();
    const z0 = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
    return mean + z0 * stdDev;
}
/**
 * 0..1 ease-in-out sinusoidal curve with zero velocity at endpoints.
 */
function easeInOutSine(t) {
    const clamped = Math.max(0.0, Math.min(1.0, t));
    return 0.5 - 0.5 * Math.cos(Math.PI * clamped);
}
/**
 * Blends the straight-line gesture direction toward the previous movement direction.
 * Returns a normalized 2D unit vector.
 */
function blendDirection(dx, dy, entryDir, maxBlend = 0.45) {
    const len = Math.hypot(dx, dy);
    if (len <= 1e-9) {
        return [1.0, 0.0];
    }
    const ux = dx / len;
    const uy = dy / len;
    if (!entryDir) {
        return [ux, uy];
    }
    const [ex, ey] = entryDir;
    const elen = Math.hypot(ex, ey);
    if (elen <= 1e-9) {
        return [ux, uy];
    }
    const nex = ex / elen;
    const ney = ey / elen;
    const dot = Math.max(-1.0, Math.min(1.0, ux * nex + uy * ney));
    if (dot <= 0.0) {
        // Deliberate sharp turn or direction change: do not blend momentum
        return [ux, uy];
    }
    const blend = maxBlend * dot;
    const bx = nex * blend + ux * (1.0 - blend);
    const by = ney * blend + uy * (1.0 - blend);
    const blen = Math.hypot(bx, by) || 1.0;
    return [bx / blen, by / blen];
}
/**
 * Generates human-like Bézier mouse trajectory coordinates.
 */
function generateBezierTrajectory(x0, y0, x1, y1, options = {}) {
    const rng = createRng(options.seed);
    // CRITICAL: Clamping coordinates to >= 1.0 to prevent Camoufox (0, 0) hang
    const safeX0 = Math.max(COORD_MIN, x0);
    const safeY0 = Math.max(COORD_MIN, y0);
    const safeX1 = Math.max(COORD_MIN, x1);
    const safeY1 = Math.max(COORD_MIN, y1);
    const dx = safeX1 - safeX0;
    const dy = safeY1 - safeY0;
    const distance = Math.hypot(dx, dy);
    // Clamp jitter between 0.0 and 20.0
    const rawJitter = options.jitter ?? DEFAULT_JITTER;
    const jitter = Math.max(0.0, Math.min(Number(rawJitter) || 0.0, JITTER_MAX));
    // Determine point count
    let count;
    if (options.steps === undefined || options.steps === null || options.steps <= 0) {
        const auto = Math.round(distance / AUTO_STEP_PIXELS);
        count = Math.max(AUTO_STEPS_MIN, Math.min(auto, AUTO_STEPS_MAX));
    }
    else {
        count = Math.max(STEPS_MIN, Math.min(Math.round(options.steps), STEPS_MAX));
    }
    // Handle stationary / zero-distance trajectory
    if (distance <= 1e-6) {
        const pts = [];
        const numPoints = Math.max(2, count);
        for (let i = 0; i < numPoints; i++) {
            pts.push({ x: safeX0, y: safeY0 });
        }
        return pts;
    }
    const [ux, uy] = blendDirection(dx, dy, options.entryDir);
    const px = -uy;
    const py = ux; // Perpendicular vector for lateral curvature
    // Gentle single-direction bend bounded to a small corridor
    const bendScale = Math.min(0.12 * distance, jitter * 6.0 + 2.0);
    const bendA = (rng() * 2.0 - 1.0) * bendScale;
    const bendB = bendA * 0.6 + (rng() * 2.0 - 1.0) * bendScale * 0.4;
    const wobFreq = 0.6 + rng() * 1.2;
    const wobPhase = rng() * 2.0 * Math.PI;
    const wobAmp = jitter * 1.5;
    const doOvershoot = options.overshoot !== false && distance > 40.0 && rng() < 0.3;
    const overPx = doOvershoot ? 1.5 + rng() * 2.5 : 0.0;
    const settleFrom = Math.max(1, count - 3);
    const points = [];
    let prevS = 0.0;
    for (let i = 0; i < count; i++) {
        const t = i / (count - 1);
        const u = easeInOutSine(t);
        const inv = 1.0 - u;
        // Cubic Bézier control points
        const c1x = safeX0 + (ux * distance) / 3.0 + px * bendA;
        const c1y = safeY0 + (uy * distance) / 3.0 + py * bendA;
        const c2x = safeX0 + (ux * 2.0 * distance) / 3.0 + px * bendB;
        const c2y = safeY0 + (uy * 2.0 * distance) / 3.0 + py * bendB;
        const bx = inv * inv * inv * safeX0 +
            3.0 * inv * inv * u * c1x +
            3.0 * inv * u * u * c2x +
            u * u * u * safeX1;
        const by = inv * inv * inv * safeY0 +
            3.0 * inv * inv * u * c1y +
            3.0 * inv * u * u * c2y +
            u * u * u * safeY1;
        // Projection along segment axis, strictly monotonic
        let s = (bx - safeX0) * ux + (by - safeY0) * uy;
        if (i > 0) {
            s = Math.max(s, prevS);
        }
        if (i === count - 1) {
            s = distance; // Exact finish
        }
        prevS = s;
        // Lateral deviation: base curve offset + tapered organic sinusoidal wobble + shaped noise
        let lateral = (bx - safeX0) * px + (by - safeY0) * py;
        const taper = 0.15 + Math.pow(Math.sin(Math.PI * t), 0.8);
        const wobble = Math.sin(2.0 * Math.PI * wobFreq * t + wobPhase) * wobAmp;
        const noise = randomGaussian(rng, 0.0, jitter * 0.35);
        lateral += (wobble + noise) * taper;
        // Natural overshoot and settle
        if (doOvershoot && i >= settleFrom) {
            if (i === settleFrom) {
                s = distance + overPx;
            }
            else if (i === count - 1) {
                s = distance;
            }
            else {
                const back = (i - settleFrom) / Math.max(1, count - 1 - settleFrom);
                s = distance + overPx * (1.0 - easeInOutSine(back));
            }
        }
        const sx = Math.max(COORD_MIN, Math.round((safeX0 + ux * s + px * lateral) * 100) / 100);
        const sy = Math.max(COORD_MIN, Math.round((safeY0 + uy * s + py * lateral) * 100) / 100);
        points.push({ x: sx, y: sy });
    }
    // Ensure exact, clamped endpoints
    points[0] = { x: safeX0, y: safeY0 };
    points[points.length - 1] = { x: safeX1, y: safeY1 };
    return points;
}
/**
 * Calculates humanized per-point dispatch delays in milliseconds.
 * Slow near trajectory endpoints, faster in mid-path.
 */
function generateStepDelays(count, baseMs = 4.0, jitterMs = 2.0, seed) {
    if (count <= 0)
        return [];
    const safeCount = Math.max(0, Math.min(Math.round(count), 1000));
    const base = Math.max(0.1, Number(baseMs) || 4.0);
    const jitter = Math.max(0.0, Number(jitterMs) || 0.0);
    const rng = createRng(seed);
    if (safeCount === 1) {
        const singleDelay = Math.round(base * 100) / 100;
        return [Math.max(0.5, Math.min(singleDelay, base * 4.0))];
    }
    const delays = [];
    for (let i = 0; i < safeCount; i++) {
        const t = safeCount > 1 ? i / (safeCount - 1) : 0.0;
        const speed = Math.pow(Math.sin(Math.PI * t), 0.7); // 0 at ends, 1 at peak
        const randomJitter = (rng() * 2.0 - 1.0) * jitter;
        const delay = base * (1.7 - 0.9 * speed) + randomJitter;
        const clamped = Math.max(0.5, Math.min(delay, base * 4.0));
        delays.push(Math.round(clamped * 100) / 100);
    }
    return delays;
}
// Alias for exact Python parity
exports.stepDelays = generateStepDelays;
/**
 * Calculates a jittered single delay bounded to [0.25 * base, 4.0 * base]
 */
function jitteredDelay(baseMs, jitterMs, seed) {
    const base = Math.max(0.0, Number(baseMs) || 0.0);
    const jitter = Math.max(0.0, Number(jitterMs) || 0.0);
    const rng = createRng(seed);
    const delay = base + (rng() * 2.0 - 1.0) * jitter;
    return Math.round(Math.max(base * 0.25, Math.min(delay, base * 4.0)) * 10) / 10;
}
/**
 * Calculates variable delays for typing cadence mimicking natural human pauses.
 */
function typingCadence(length, baseMs = 45.0, jitterMs = 25.0, seed) {
    const safeLength = Math.max(0, Math.min(Math.round(length), 10000));
    const base = Math.max(0.0, Number(baseMs) || 45.0);
    const jitter = Math.max(0.0, Number(jitterMs) || 25.0);
    const rng = createRng(seed);
    const delays = [];
    for (let i = 0; i < safeLength; i++) {
        const burst = Math.floor(rng() * 4) + 4; // every 4-7 characters
        const extra = i > 0 && i % burst === 0 ? rng() * 90.0 : 0.0;
        const delay = base + (rng() * 2.0 - 1.0) * jitter + extra;
        const clamped = Math.min(Math.max(delay, 5.0), base + jitter + 90.0);
        delays.push(Math.round(clamped * 10) / 10);
    }
    return delays;
}
//# sourceMappingURL=bezier.js.map