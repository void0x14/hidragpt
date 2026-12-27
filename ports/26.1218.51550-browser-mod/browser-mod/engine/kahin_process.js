"use strict";
/**
 * Codex Browser Mod - Kahin / Camoufox Process Manager (Milestone 2)
 *
 * Manages the lifecycle of the Camoufox engine via the native Zig sidecar:
 * - Spawns kahin-sidecar with child Camoufox process
 * - Cleans environment and strips ambient proxies
 * - Configures user.js with anti-detect & Fission isolation strategy 0
 * - PR_SET_PDEATHSIG=SIGKILL emulation and graceful signal handling
 * - Clean profile directory lifecycle and prevention of stale .parentlock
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
exports.kahinProcessManager = exports.KahinProcessManager = exports.DEFAULT_CAMOUFOX_BIN = exports.DEFAULT_SIDECAR_BIN = void 0;
const child_process = __importStar(require("node:child_process"));
const fs = __importStar(require("node:fs"));
const os = __importStar(require("node:os"));
const path = __importStar(require("node:path"));
const juggler_client_1 = require("./juggler_client");
const anti_detect_1 = require("./anti_detect");
exports.DEFAULT_SIDECAR_BIN = process.env.KAHIN_SIDECAR_BIN ||
    path.join(os.homedir(), 'Documents', 'mcp-projelerim', 'cdp-kahin-mcp', 'camoufox-harness', 'vendor', 'bin', 'kahin-sidecar');
exports.DEFAULT_CAMOUFOX_BIN = process.env.CAMOUFOX_BIN ||
    path.join(os.homedir(), '.local', 'share', 'kahin', 'engines', 'current', 'camoufox-bin');
class KahinProcessManager {
    static instance;
    childProcess = null;
    client = null;
    profileDir = null;
    isEphemeralProfile = false;
    startingPromise = null;
    isExiting = false;
    isPageReady = false;
    constructor() {
        this.registerExitHandlers();
    }
    static getInstance() {
        if (!KahinProcessManager.instance) {
            KahinProcessManager.instance = new KahinProcessManager();
        }
        return KahinProcessManager.instance;
    }
    /**
     * Start the Camoufox engine process via kahin-sidecar
     */
    async start(options = {}) {
        if (this.childProcess && this.isAlive() && this.isPageReady) {
            return {
                sidecarPid: this.childProcess.pid || 0,
                engineReady: true,
                profileDir: this.profileDir || ''
            };
        }
        if (this.startingPromise) {
            return this.startingPromise;
        }
        this.startingPromise = this.doStart(options);
        try {
            return await this.startingPromise;
        }
        finally {
            this.startingPromise = null;
        }
    }
    async doStart(options) {
        const sidecarBin = options.sidecarBin || exports.DEFAULT_SIDECAR_BIN;
        const camoufoxBin = options.camoufoxBin || exports.DEFAULT_CAMOUFOX_BIN;
        const isLiveEnvironment = Boolean(process.versions?.electron) || Boolean(process.env.FORCE_LIVE_KAHIN);
        const defaultHeadless = !isLiveEnvironment && (process.env.NODE_ENV === 'test' || !process.env.DISPLAY);
        const headless = options.headless !== undefined ? options.headless : defaultHeadless;
        // 1. Prepare profile directory
        if (options.profileDir) {
            this.profileDir = options.profileDir;
            this.isEphemeralProfile = false;
        }
        else {
            const tempDir = os.tmpdir();
            this.profileDir = path.join(tempDir, `kahin-profile-${Date.now()}-${Math.floor(Math.random() * 10000)}`);
            this.isEphemeralProfile = true;
        }
        fs.mkdirSync(this.profileDir, { recursive: true });
        // Clean any residual lock files
        this.cleanStaleProfileLocks(this.profileDir);
        // 2. Write user.js with stealth & Fission preferences
        const stealthConfig = (0, anti_detect_1.getStealthLaunchOptions)(headless);
        const combinedPrefs = {
            ...stealthConfig.userPrefs,
            ...(options.extraUserPrefs || {})
        };
        (0, anti_detect_1.writeProfileUserJs)(this.profileDir, combinedPrefs);
        // 3. Build environment
        const env = {
            ...process.env,
            ...stealthConfig.env,
            ...(options.extraEnv || {})
        };
        // Strip ambient OS proxy env vars to prevent proxy leakage
        for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy']) {
            delete env[key];
        }
        // Ensure DISPLAY and XAUTHORITY are reliably set on Linux
        if (process.platform === 'linux') {
            env.DISPLAY = env.DISPLAY || process.env.DISPLAY || ':0';
            if (!env.XAUTHORITY) {
                const xauthPath = path.join(os.homedir(), '.Xauthority');
                if (fs.existsSync(xauthPath)) {
                    env.XAUTHORITY = xauthPath;
                }
            }
        }
        // 4. Build CLI arguments for kahin-sidecar
        const args = [camoufoxBin];
        if (!headless) {
            args.push('--visible');
        }
        args.push(this.profileDir);
        // 5. Spawn sidecar child process
        const child = child_process.spawn(sidecarBin, args, {
            env,
            stdio: ['pipe', 'pipe', 'pipe']
        });
        this.childProcess = child;
        // 6. Connect Juggler client to stdio
        this.client = new juggler_client_1.JugglerClient();
        if (child.stdout && child.stdin) {
            this.client.attach(child.stdout, child.stdin);
        }
        child.on('error', (err) => {
            console.error('[KahinProcessManager] Sidecar child error:', err);
        });
        child.on('exit', (code, signal) => {
            console.log(`[KahinProcessManager] Sidecar child exited (code: ${code}, signal: ${signal})`);
            this.cleanupAfterExit();
        });
        // 7. Initialize default page session in Camoufox so commands (Page.navigate, Page.captureScreenshot, etc.) succeed
        if (this.client) {
            try {
                await this.client.send('Browser.newPage', {}, undefined, 10000);
                this.isPageReady = true;
                console.log('[KahinProcessManager] Initial page session established in Camoufox');
            }
            catch (err) {
                console.warn('[KahinProcessManager] Note: initial Browser.newPage deferred:', err?.message || err);
            }
            if (options.initialUrl && options.initialUrl !== 'about:blank') {
                try {
                    await this.client.send('Page.navigate', { url: options.initialUrl }, undefined, 10000);
                    console.log(`[KahinProcessManager] Navigated Camoufox to ${options.initialUrl}`);
                }
                catch (err) {
                    console.warn('[KahinProcessManager] Navigation to initialUrl deferred:', err?.message || err);
                }
            }
        }
        // 8. Bring visible window forward on X11
        if (!headless && (process.env.DISPLAY || process.platform === 'linux')) {
            setTimeout(() => {
                this.bringWindowToFront(options.bounds);
            }, 500);
        }
        // 9. Verify process readiness
        const pid = child.pid || 0;
        return {
            sidecarPid: pid,
            engineReady: pid > 0,
            profileDir: this.profileDir
        };
    }
    /**
     * Stop the running Camoufox process cleanly
     */
    async stop() {
        this.isPageReady = false;
        if (this.client) {
            try {
                await this.client.send('Browser.close', {}, undefined, 2000).catch(() => { });
            }
            catch {
                // Ignore errors during shutdown
            }
            this.client.destroy('Engine stopped');
            this.client = null;
        }
        if (this.childProcess) {
            const pid = this.childProcess.pid;
            if (pid && !this.childProcess.killed) {
                try {
                    this.childProcess.kill('SIGTERM');
                }
                catch { }
                // Grace period before SIGKILL
                await new Promise((resolve) => setTimeout(resolve, 300));
                try {
                    if (this.childProcess && !this.childProcess.killed) {
                        this.childProcess.kill('SIGKILL');
                    }
                }
                catch { }
            }
            this.childProcess = null;
        }
        this.cleanupProfile();
    }
    /**
     * Clean stale .parentlock files
     */
    cleanStaleProfileLocks(dir) {
        try {
            const lock1 = path.join(dir, '.parentlock');
            const lock2 = path.join(dir, 'parent.lock');
            if (fs.existsSync(lock1))
                fs.unlinkSync(lock1);
            if (fs.existsSync(lock2))
                fs.unlinkSync(lock2);
        }
        catch {
            // Best-effort cleanup
        }
    }
    /**
     * Remove ephemeral profile directory
     */
    cleanupProfile() {
        if (this.isEphemeralProfile && this.profileDir && fs.existsSync(this.profileDir)) {
            try {
                fs.rmSync(this.profileDir, { recursive: true, force: true });
            }
            catch {
                // Best-effort directory removal
            }
            this.profileDir = null;
        }
    }
    cleanupAfterExit() {
        this.isPageReady = false;
        if (this.client) {
            this.client.destroy('Process exited');
            this.client = null;
        }
        this.childProcess = null;
        this.cleanupProfile();
    }
    /**
     * Ensure process is running; start if not
     */
    async ensureRunning(options = {}) {
        if (this.startingPromise) {
            return await this.startingPromise;
        }
        if (this.isAlive() && this.client && this.isPageReady) {
            if (options.initialUrl) {
                await this.navigateTo(options.initialUrl);
            }
            if (options.headless === false) {
                this.bringWindowToFront(options.bounds);
            }
            return {
                sidecarPid: this.childProcess?.pid || 0,
                engineReady: true,
                profileDir: this.profileDir || ''
            };
        }
        return await this.start(options);
    }
    /**
     * Navigate active page in Camoufox to target URL
     */
    async navigateTo(url) {
        if (!url || url === 'about:blank')
            return;
        if (this.client) {
            try {
                await this.client.send('Page.navigate', { url }, undefined, 10000);
            }
            catch (err) {
                console.warn('[KahinProcessManager] navigateTo error:', err);
            }
        }
    }
    /**
     * Resolve the active Camoufox main browser window ID on Linux X11
     */
    getCamoufoxWindowId(display = process.env.DISPLAY || ':0') {
        if (process.platform !== 'linux')
            return null;
        try {
            const cmdFind = 'xdotool search --class Camoufox 2>/dev/null || xdotool search --class firefox 2>/dev/null';
            const out = child_process.execSync(cmdFind, { encoding: 'utf8', env: { ...process.env, DISPLAY: display } }).trim();
            const ids = out.split('\n').filter(Boolean);
            if (ids.length === 0)
                return null;
            // Scan in reverse order to find the Navigator browser window
            for (let i = ids.length - 1; i >= 0; i--) {
                const id = ids[i];
                try {
                    const wmClass = child_process.execSync(`xprop -id ${id} WM_CLASS 2>/dev/null`, {
                        encoding: 'utf8',
                        env: { ...process.env, DISPLAY: display }
                    });
                    if (wmClass.includes('Navigator')) {
                        return id;
                    }
                }
                catch { }
            }
            return ids[ids.length - 1];
        }
        catch {
            return null;
        }
    }
    /**
     * Search and activate Camoufox window on Linux X11 using xdotool
     */
    bringWindowToFront(bounds) {
        if (process.platform !== 'linux')
            return false;
        try {
            const display = process.env.DISPLAY || ':0';
            const winId = this.getCamoufoxWindowId(display);
            if (!winId)
                return false;
            let targetBounds = bounds;
            if (!targetBounds) {
                try {
                    const chatGptWin = child_process.execSync('xdotool search --onlyvisible --class ChatGPT 2>/dev/null || xdotool search --onlyvisible --name ChatGPT 2>/dev/null', { encoding: 'utf8', env: { ...process.env, DISPLAY: display } }).trim().split('\n').filter(Boolean)[0];
                    if (chatGptWin) {
                        const geomOut = child_process.execSync(`xdotool getwindowgeometry ${chatGptWin} 2>/dev/null`, { encoding: 'utf8', env: { ...process.env, DISPLAY: display } });
                        const posMatch = geomOut.match(/Position:\s*(-?\d+),(-?\d+)/);
                        const sizeMatch = geomOut.match(/Geometry:\s*(\d+)x(\d+)/);
                        if (posMatch && sizeMatch) {
                            targetBounds = {
                                x: Math.max(0, parseInt(posMatch[1], 10)),
                                y: Math.max(0, parseInt(posMatch[2], 10)),
                                width: Math.max(800, parseInt(sizeMatch[1], 10)),
                                height: Math.max(600, parseInt(sizeMatch[2], 10))
                            };
                        }
                    }
                }
                catch { }
            }
            if (targetBounds && targetBounds.width > 0 && targetBounds.height > 0) {
                try {
                    child_process.execSync(`xdotool windowmove ${winId} ${targetBounds.x} ${targetBounds.y} windowsize ${winId} ${targetBounds.width} ${targetBounds.height} 2>/dev/null`, { env: { ...process.env, DISPLAY: display } });
                }
                catch { }
            }
            child_process.execSync(`xdotool windowmap ${winId} 2>/dev/null; xdotool windowraise ${winId} 2>/dev/null; xdotool windowactivate ${winId} 2>/dev/null`, { env: { ...process.env, DISPLAY: display } });
            return true;
        }
        catch {
            return false;
        }
    }
    /**
     * Hide / minimize Camoufox window on Linux X11
     */
    hideWindow() {
        if (process.platform !== 'linux')
            return;
        try {
            const display = process.env.DISPLAY || ':0';
            const cmdFind = 'xdotool search --class Camoufox 2>/dev/null || xdotool search --class firefox 2>/dev/null';
            const out = child_process.execSync(cmdFind, { encoding: 'utf8', env: { ...process.env, DISPLAY: display } }).trim();
            const ids = out.split('\n').filter(Boolean);
            for (const winId of ids) {
                try {
                    child_process.execSync(`xdotool windowminimize ${winId} 2>/dev/null`, {
                        env: { ...process.env, DISPLAY: display }
                    });
                }
                catch { }
            }
        }
        catch { }
    }
    /**
     * Focus ChatGPT main window
     */
    focusChatGptWindow() {
        if (process.platform !== 'linux')
            return;
        try {
            const display = process.env.DISPLAY || ':0';
            const cmd = 'xdotool search --onlyvisible --class ChatGPT 2>/dev/null || xdotool search --onlyvisible --name ChatGPT 2>/dev/null';
            const out = child_process.execSync(cmd, { encoding: 'utf8', env: { ...process.env, DISPLAY: display } }).trim();
            const ids = out.split('\n').filter(Boolean);
            if (ids.length > 0) {
                child_process.execSync(`xdotool windowraise ${ids[0]} 2>/dev/null; xdotool windowactivate ${ids[0]} 2>/dev/null`, {
                    env: { ...process.env, DISPLAY: display }
                });
            }
        }
        catch { }
    }
    /**
     * Trigger native Firefox Developer Tools inside Camoufox via F12
     */
    triggerFirefoxDevTools() {
        if (process.platform !== 'linux')
            return false;
        try {
            const display = process.env.DISPLAY || ':0';
            const winId = this.getCamoufoxWindowId(display);
            if (!winId)
                return false;
            child_process.execSync(`xdotool windowmap ${winId} 2>/dev/null; xdotool windowraise ${winId} 2>/dev/null; xdotool windowactivate ${winId} 2>/dev/null; sleep 0.1; xdotool key --window ${winId} F12 2>/dev/null || xdotool key --window ${winId} ctrl+shift+i 2>/dev/null`, { env: { ...process.env, DISPLAY: display } });
            return true;
        }
        catch {
            return false;
        }
    }
    isAlive() {
        return !!this.childProcess && !this.childProcess.killed && this.childProcess.exitCode === null;
    }
    getClient() {
        return this.client;
    }
    getPid() {
        return this.childProcess?.pid || null;
    }
    registerExitHandlers() {
        const handleExit = () => {
            if (this.isExiting)
                return;
            this.isExiting = true;
            if (this.childProcess && !this.childProcess.killed) {
                try {
                    this.childProcess.kill('SIGKILL');
                }
                catch { }
            }
            this.cleanupProfile();
        };
        process.once('exit', handleExit);
        process.once('SIGINT', handleExit);
        process.once('SIGTERM', handleExit);
    }
}
exports.KahinProcessManager = KahinProcessManager;
exports.kahinProcessManager = KahinProcessManager.getInstance();
//# sourceMappingURL=kahin_process.js.map