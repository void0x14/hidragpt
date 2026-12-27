"use strict";
/**
 * Codex Browser Mod - Juggler Protocol Wire Client (Milestone 2)
 *
 * Manages communication with Camoufox / kahin-sidecar over Juggler wire protocol:
 * - Framing: Null-byte delimited JSON (\x00) for raw pipes; JSONL for sidecar stdio
 * - Session tracking: Target IDs mapped to Juggler sessionIds
 * - Request-response correlation with monotonic message IDs
 * - Deadlock prevention guard for (0,0) coordinates
 * - Screencast frame ACK tracking
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.JugglerClient = void 0;
const node_events_1 = require("node:events");
class JugglerClient extends node_events_1.EventEmitter {
    nextId = 1;
    pendingRequests = new Map();
    activeSessions = new Map(); // targetId -> sessionId
    currentTargetId = null;
    unacknowledgedScreencastFrames = 0;
    activeScreencastId = null;
    inputStream = null;
    outputStream = null;
    buffer = '';
    isDestroyed = false;
    constructor() {
        super();
    }
    /**
     * Encodes a JSON payload into Juggler wire format (null-byte terminated)
     */
    static encodeWireFrame(payload) {
        const jsonStr = JSON.stringify(payload);
        const buf = Buffer.alloc(jsonStr.length + 1);
        buf.write(jsonStr, 0, 'utf8');
        buf.writeUInt8(0x00, jsonStr.length);
        return buf;
    }
    /**
     * Decodes a Juggler wire buffer into a JavaScript object
     */
    static decodeWireFrame(buffer) {
        if (buffer.length === 0) {
            throw new Error('Empty wire frame');
        }
        if (buffer[buffer.length - 1] !== 0x00) {
            throw new Error('Juggler framing error: payload must be null-byte terminated');
        }
        const jsonStr = buffer.toString('utf8', 0, buffer.length - 1);
        return JSON.parse(jsonStr);
    }
    /**
     * Attach client to readable and writable streams (e.g. child process stdout/stdin)
     */
    attach(input, output) {
        this.inputStream = input;
        this.outputStream = output;
        this.inputStream.on('data', (chunk) => {
            this.handleIncomingData(chunk);
        });
        this.inputStream.on('error', (err) => {
            this.emit('error', err);
        });
        this.inputStream.on('close', () => {
            this.handleClose('input stream closed');
        });
    }
    /**
     * Send a Juggler command and await its matching response
     */
    async send(method, params = {}, sessionId, timeoutMs = 30000) {
        if (this.isDestroyed) {
            throw new Error('JugglerClient is destroyed or disconnected');
        }
        // Camoufox (0,0) coordinate deadlock guard:
        // Dispathing Page.dispatchMouseEvent with x=0, y=0 causes a 30s hang in Camoufox.
        if (method === 'Page.dispatchMouseEvent' && params) {
            const { x, y } = params;
            if (x === 0 && y === 0) {
                throw new Error('JUGGLER_DEADLOCK_DETECTED: Coordinate (0, 0) dispatched to Camoufox causing 30s hang');
            }
        }
        // Auto-track screencast frame ACKs
        if (method === 'Page.screencastFrameAck') {
            if (this.unacknowledgedScreencastFrames > 0) {
                this.unacknowledgedScreencastFrames--;
            }
        }
        const id = this.nextId++;
        const message = {
            id,
            method,
            params,
            ...(sessionId ? { sessionId } : {})
        };
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pendingRequests.delete(id);
                reject(new Error(`Juggler command "${method}" (id: ${id}) timed out after ${timeoutMs}ms`));
            }, timeoutMs);
            this.pendingRequests.set(id, { id, method, resolve, reject, timer });
            if (this.outputStream && !this.outputStream.destroyed) {
                // Line-delimited JSON for sidecar stdio transport
                const payload = JSON.stringify(message) + '\n';
                this.outputStream.write(payload, 'utf8');
            }
            else {
                // If no stream attached (e.g. running in virtual test harness), emit as outgoing
                this.emit('outgoing-message', message);
            }
        });
    }
    /**
     * Manually feeds an incoming wire frame or JSONL chunk into the client
     */
    handleIncomingData(chunk) {
        const str = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        this.buffer += str;
        // Check for null-byte or newline delimiters
        let delimiterIndex;
        while ((delimiterIndex = this.buffer.indexOf('\n')) !== -1 ||
            (delimiterIndex = this.buffer.indexOf('\0')) !== -1) {
            const line = this.buffer.slice(0, delimiterIndex).trim();
            this.buffer = this.buffer.slice(delimiterIndex + 1);
            if (line.length > 0) {
                try {
                    const msg = JSON.parse(line);
                    this.handleMessage(msg);
                }
                catch (err) {
                    this.emit('parse-error', err, line);
                }
            }
        }
    }
    /**
     * Handles a parsed Juggler message
     */
    handleMessage(msg) {
        // 1. Correlate response to pending request
        if (typeof msg.id === 'number') {
            const pending = this.pendingRequests.get(msg.id);
            if (pending) {
                this.pendingRequests.delete(msg.id);
                clearTimeout(pending.timer);
                if (msg.error) {
                    pending.reject(new Error(msg.error.message || `Juggler command error code: ${msg.error.code}`));
                }
                else {
                    pending.resolve(msg.result || {});
                }
                return;
            }
        }
        // 2. Target lifecycle events
        if (msg.method === 'Browser.attachedToTarget') {
            const targetInfo = msg.params?.targetInfo || {};
            const targetId = targetInfo.targetId || msg.params?.targetId;
            const sessionId = msg.params?.sessionId || msg.sessionId;
            if (targetId && sessionId) {
                this.activeSessions.set(targetId, sessionId);
                if (!this.currentTargetId) {
                    this.currentTargetId = targetId;
                }
            }
        }
        else if (msg.method === 'Browser.detachedFromTarget') {
            const targetId = msg.params?.targetId;
            if (targetId) {
                this.activeSessions.delete(targetId);
                if (this.currentTargetId === targetId) {
                    this.currentTargetId = this.activeSessions.keys().next().value || null;
                }
            }
        }
        // 3. Screencast tracking
        if (msg.method === 'Page.screencastFrame') {
            this.unacknowledgedScreencastFrames++;
            if (msg.params?.screencastId) {
                this.activeScreencastId = msg.params.screencastId;
            }
        }
        // 4. Emit event for domain listeners
        if (msg.method) {
            this.emit('event', msg);
            this.emit(msg.method, msg.params, msg.sessionId);
        }
    }
    /**
     * Get active Juggler session ID for a target
     */
    getSessionId(targetId) {
        return this.activeSessions.get(targetId);
    }
    /**
     * Get unacknowledged screencast frame count
     */
    getUnacknowledgedScreencastFrames() {
        return this.unacknowledgedScreencastFrames;
    }
    /**
     * Close client and cancel any pending requests
     */
    destroy(reason = 'Client destroyed') {
        if (this.isDestroyed)
            return;
        this.isDestroyed = true;
        for (const [, pending] of this.pendingRequests) {
            clearTimeout(pending.timer);
            pending.reject(new Error(`Connection closed: ${reason}`));
        }
        this.pendingRequests.clear();
        this.activeSessions.clear();
        this.removeAllListeners();
    }
    handleClose(reason) {
        this.destroy(reason);
        this.emit('close', reason);
    }
}
exports.JugglerClient = JugglerClient;
//# sourceMappingURL=juggler_client.js.map