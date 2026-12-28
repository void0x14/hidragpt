const std = @import("std");
const linux = std.os.linux;

// ─── Strict Bit-Packed Layout (Zero Padding, Zero Heap, L1d-Resident) ─────────
// AMD Ryzen 5 3600 (Zen 2): 1-core L1d = 32 KiB = 262,144 bits.
// Ring buffer = 256 slots * 1024 bits = 262,144 bits exact.

pub const EventKind = enum(u3) {
    web_http = 0,
    web_err = 1,
    proxy_ok = 2,
    proxy_err = 3,
    ws_upgrade = 4,
    console_err = 5,
    render_gone = 6,
    exec_evt = 7,
};

pub const HttpMethod = enum(u3) {
    GET = 0,
    POST = 1,
    PUT = 2,
    PATCH = 3,
    DELETE = 4,
    HEAD = 5,
    OPTIONS = 6,
    CONNECT = 7,
};

pub const EventHeader = packed struct(u64) {
    ts_ms: u42, // Unix epoch ms (valid until ~2109)
    status: u10, // HTTP status 0..1023 (0 = transport error)
    method: u3, // HttpMethod
    kind: u3, // EventKind
    truncated: u1,
    is_tls: u1,
    is_err: u1,
    reserved: u3,
};

pub const EventMeta = packed struct(u16) {
    url_len: u7, // 0..118
    err_len: u6, // 0..63 (url_len + err_len <= 118)
    src_id: u3, // 0=electron, 1=proxy, 2=codex, 3=dot, 4=cli, 5..7=user
};

pub const PAYLOAD_CAP: usize = 118;

pub const EventSlot = extern struct {
    hdr: EventHeader, // 8 bytes (64 bits)
    meta: EventMeta, // 2 bytes (16 bits)
    payload: [PAYLOAD_CAP]u8, // 118 bytes (944 bits)
};

pub const RING_SLOTS: usize = 256;
pub const RING_MASK: usize = RING_SLOTS - 1;
pub const RING_BYTES: usize = RING_SLOTS * @sizeOf(EventSlot);

comptime {
    if (@bitSizeOf(EventHeader) != 64) @compileError("EventHeader must be 64 bits");
    if (@bitSizeOf(EventMeta) != 16) @compileError("EventMeta must be 16 bits");
    if (@offsetOf(EventSlot, "meta") != 8) @compileError("EventSlot.meta offset mismatch");
    if (@offsetOf(EventSlot, "payload") != 10) @compileError("EventSlot.payload offset mismatch");
    if (@sizeOf(EventSlot) != 128) @compileError("EventSlot must be 128 bytes");
    if (@bitSizeOf(EventSlot) != 1024) @compileError("EventSlot must be 1024 bits");
    if (RING_BYTES != 32768) @compileError("Ring must be exact 32 KiB (262,144 bits)");
}

// ─── Fixed Static BSS Arenas (0 malloc, 0 dynamic allocator) ──────────────────
var g_ring: [RING_SLOTS]EventSlot align(64) = std.mem.zeroes([RING_SLOTS]EventSlot);
var g_write_idx: u64 = 0;
var g_used: u64 = 0;
var g_overwrites: u64 = 0;
var g_start_ms: u64 = 0;

var g_proxy_tunnels: u64 = 0;
var g_proxy_errors: u64 = 0;
var g_proxy_bytes_up: u64 = 0;
var g_proxy_bytes_dn: u64 = 0;

const MAX_TUNNELS: usize = 8;
const TUNNEL_BUF: usize = 4096;
const Tunnel = struct {
    active: bool,
    c_fd: i32,
    u_fd: i32,
    state: u2, // 0=reading_req, 1=relay, 2=local_reply
    req_len: u16,
    c2u_off: u16,
    c2u_len: u16,
    u2c_off: u16,
    u2c_len: u16,
    last_ms: u64,
    c2u: [TUNNEL_BUF]u8,
    u2c: [TUNNEL_BUF]u8,
};
var g_tunnels: [MAX_TUNNELS]Tunnel = std.mem.zeroes([MAX_TUNNELS]Tunnel);

const MAX_CTRL: usize = 4;
const CTRL_BUF: usize = 2048;
const CtrlClient = struct {
    active: bool,
    fd: i32,
    len: u16,
    buf: [CTRL_BUF]u8,
};
var g_ctrls: [MAX_CTRL]CtrlClient = std.mem.zeroes([MAX_CTRL]CtrlClient);

var g_out_buf: [65536]u8 = undefined;
var g_sock_path: [256]u8 = undefined;
var g_sock_path_len: usize = 0;
var g_ui_sock_path: [256]u8 = undefined;
var g_ui_sock_path_len: usize = 0;
var g_dns_ip: [4]u8 = .{ 127, 0, 0, 53 };
var g_stop: bool = false;

const PROXY_PORT: u16 = 18443;

// ─── Exported Bit-Packing Hot Kernels (for objdump / llvm-mca / perf) ────────
pub export fn ring_push_raw(
    ts_ms: u64,
    status: u16,
    method: u8,
    kind: u8,
    flags: u8,
    src_id: u8,
    url_ptr: [*]const u8,
    url_len_in: usize,
    err_ptr: [*]const u8,
    err_len_in: usize,
) callconv(.c) u32 {
    const slot_idx: usize = @intCast(g_write_idx & RING_MASK);
    if (g_used == RING_SLOTS) {
        g_overwrites +%= 1;
    } else {
        g_used += 1;
    }
    g_write_idx +%= 1;

    var trunc: u1 = 0;
    var ulen: usize = url_len_in;
    var elen: usize = err_len_in;
    if (ulen > PAYLOAD_CAP) {
        ulen = PAYLOAD_CAP;
        elen = 0;
        trunc = 1;
    } else if (ulen + elen > PAYLOAD_CAP) {
        elen = PAYLOAD_CAP - ulen;
        trunc = 1;
    }

    const slot = &g_ring[slot_idx];
    slot.hdr = .{
        .ts_ms = @truncate(ts_ms),
        .status = @truncate(if (status > 1023) 1023 else status),
        .method = @truncate(method & 7),
        .kind = @truncate(kind & 7),
        .truncated = trunc,
        .is_tls = @truncate((flags >> 0) & 1),
        .is_err = @truncate((flags >> 1) & 1),
        .reserved = 0,
    };
    slot.meta = .{
        .url_len = @truncate(ulen),
        .err_len = @truncate(elen),
        .src_id = @truncate(src_id & 7),
    };

    var i: usize = 0;
    while (i < ulen) : (i += 1) {
        const b = url_ptr[i];
        slot.payload[i] = if (b < 0x20 or b == 0x7f) ' ' else b;
    }
    var j: usize = 0;
    while (j < elen) : (j += 1) {
        const b = err_ptr[j];
        slot.payload[ulen + j] = if (b < 0x20 or b == 0x7f) ' ' else b;
    }
    return @intCast(slot_idx);
}

pub export fn ring_decode_hdr(slot_idx: u32, out_ts: *u64, out_status: *u16, out_meta: *u16) callconv(.c) void {
    const s = &g_ring[slot_idx & RING_MASK];
    out_ts.* = @as(u64, s.hdr.ts_ms);
    out_status.* = @as(u16, s.hdr.status);
    out_meta.* = @bitCast(s.meta);
}

// ─── Minimal Helpers (Zero Heap) ──────────────────────────────────────────────
fn nowMs() u64 {
    var ts: linux.timespec = undefined;
    _ = linux.clock_gettime(.REALTIME, &ts);
    return @as(u64, @intCast(ts.sec)) * 1000 + @as(u64, @intCast(@divTrunc(ts.nsec, 1_000_000)));
}

fn cStrLen(s: [*:0]const u8) usize {
    var i: usize = 0;
    while (s[i] != 0) : (i += 1) {}
    return i;
}

fn getEnv(environ: std.process.Environ.Block, key: []const u8) ?[]const u8 {
    for (environ.slice) |entry_opt| {
        const entry = entry_opt orelse break;
        const len = cStrLen(entry);
        const slice = entry[0..len];
        if (slice.len > key.len and slice[key.len] == '=' and std.mem.eql(u8, slice[0..key.len], key)) {
            return slice[key.len + 1 ..];
        }
    }
    return null;
}

fn writeAll(fd: i32, data: []const u8) bool {
    var off: usize = 0;
    var tries: usize = 0;
    while (off < data.len) {
        const rc = linux.write(fd, data[off..].ptr, data.len - off);
        const e = linux.errno(rc);
        if (e == .SUCCESS) {
            if (rc == 0) return false;
            off += rc;
            tries = 0;
        } else if (e == .INTR) {
            continue;
        } else if (e == .AGAIN and tries < 8) {
            tries += 1;
            var pfd = [1]linux.pollfd{.{ .fd = fd, .events = linux.POLL.OUT, .revents = 0 }};
            _ = linux.poll(&pfd, 1, 50);
        } else {
            return false;
        }
    }
    return true;
}

fn appendBytes(dst: []u8, pos: *usize, src: []const u8) void {
    const avail = dst.len - pos.*;
    const n = if (src.len > avail) avail else src.len;
    if (n > 0) {
        @memcpy(dst[pos.* .. pos.* + n], src[0..n]);
        pos.* += n;
    }
}

fn appendJsonEsc(dst: []u8, pos: *usize, src: []const u8) void {
    for (src) |b| {
        if (b == '"' or b == '\\') {
            appendBytes(dst, pos, "\\");
            appendBytes(dst, pos, &[_]u8{b});
        } else if (b < 0x20 or b == 0x7f) {
            appendBytes(dst, pos, " ");
        } else {
            appendBytes(dst, pos, &[_]u8{b});
        }
    }
}

fn appendU64(dst: []u8, pos: *usize, val: u64) void {
    var tmp: [24]u8 = undefined;
    var n: usize = 0;
    var v = val;
    if (v == 0) {
        appendBytes(dst, pos, "0");
        return;
    }
    while (v > 0) : (n += 1) {
        tmp[n] = @intCast('0' + (v % 10));
        v /= 10;
    }
    while (n > 0) {
        n -= 1;
        appendBytes(dst, pos, &[_]u8{tmp[n]});
    }
}

fn parseU64(s: []const u8) u64 {
    var v: u64 = 0;
    for (s) |b| {
        if (b < '0' or b > '9') break;
        v = v *% 10 +% (b - '0');
    }
    return v;
}

fn methodName(m: u3) []const u8 {
    return switch (m) {
        0 => "GET",
        1 => "POST",
        2 => "PUT",
        3 => "PATCH",
        4 => "DELETE",
        5 => "HEAD",
        6 => "OPTIONS",
        7 => "CONNECT",
    };
}

fn kindName(k: u3) []const u8 {
    return switch (k) {
        0 => "web_http",
        1 => "web_err",
        2 => "proxy_ok",
        3 => "proxy_err",
        4 => "ws_upgrade",
        5 => "console_err",
        6 => "render_gone",
        7 => "exec_evt",
    };
}

fn formatStatus(dst: []u8, pos: *usize) void {
    const up = nowMs() -| g_start_ms;
    appendBytes(dst, pos, "{\"slots\":");
    appendU64(dst, pos, RING_SLOTS);
    appendBytes(dst, pos, ",\"used\":");
    appendU64(dst, pos, g_used);
    appendBytes(dst, pos, ",\"total_pushed\":");
    appendU64(dst, pos, g_write_idx);
    appendBytes(dst, pos, ",\"overwrites\":");
    appendU64(dst, pos, g_overwrites);
    appendBytes(dst, pos, ",\"slot_bits\":");
    appendU64(dst, pos, @bitSizeOf(EventSlot));
    appendBytes(dst, pos, ",\"ring_bits\":");
    appendU64(dst, pos, RING_BYTES * 8);
    appendBytes(dst, pos, ",\"hdr_bits\":");
    appendU64(dst, pos, @bitSizeOf(EventHeader) + @bitSizeOf(EventMeta));
    appendBytes(dst, pos, ",\"padding_bits\":0,\"heap_bytes\":0,\"proxy_port\":");
    appendU64(dst, pos, PROXY_PORT);
    appendBytes(dst, pos, ",\"proxy_tunnels\":");
    appendU64(dst, pos, g_proxy_tunnels);
    appendBytes(dst, pos, ",\"proxy_errors\":");
    appendU64(dst, pos, g_proxy_errors);
    appendBytes(dst, pos, ",\"proxy_bytes_up\":");
    appendU64(dst, pos, g_proxy_bytes_up);
    appendBytes(dst, pos, ",\"proxy_bytes_dn\":");
    appendU64(dst, pos, g_proxy_bytes_dn);
    appendBytes(dst, pos, ",\"uptime_ms\":");
    appendU64(dst, pos, up);
    appendBytes(dst, pos, "}\n");
}

fn formatDump(dst: []u8, pos: *usize) void {
    var count: usize = @intCast(g_used);
    if (count > RING_SLOTS) count = RING_SLOTS;
    var n: usize = 0;
    while (n < count) : (n += 1) {
        const idx: usize = @intCast((g_write_idx -% 1 -% n) & RING_MASK);
        const s = &g_ring[idx];
        const ulen: usize = s.meta.url_len;
        const elen: usize = s.meta.err_len;
        appendBytes(dst, pos, "{\"ts\":");
        appendU64(dst, pos, s.hdr.ts_ms);
        appendBytes(dst, pos, ",\"kind\":\"");
        appendBytes(dst, pos, kindName(s.hdr.kind));
        appendBytes(dst, pos, "\",\"status\":");
        appendU64(dst, pos, s.hdr.status);
        appendBytes(dst, pos, ",\"method\":\"");
        appendBytes(dst, pos, methodName(s.hdr.method));
        appendBytes(dst, pos, "\",\"src\":");
        appendU64(dst, pos, s.meta.src_id);
        appendBytes(dst, pos, ",\"trunc\":");
        appendU64(dst, pos, s.hdr.truncated);
        appendBytes(dst, pos, ",\"url\":\"");
        appendJsonEsc(dst, pos, s.payload[0..@min(ulen, PAYLOAD_CAP)]);
        appendBytes(dst, pos, "\",\"err\":\"");
        appendJsonEsc(dst, pos, s.payload[@min(ulen, PAYLOAD_CAP)..@min(ulen + elen, PAYLOAD_CAP)]);
        appendBytes(dst, pos, "\"}\n");
        if (dst.len - pos.* < 512) break;
    }
}

fn initPaths(environ: std.process.Environ.Block) void {
    const home = getEnv(environ, "HOME") orelse "/home/void0x14";
    var p: usize = 0;
    appendBytes(&g_sock_path, &p, home);
    appendBytes(&g_sock_path, &p, "/.local/state/chatgpt-diag.sock");
    g_sock_path[p] = 0;
    g_sock_path_len = p;

    var q: usize = 0;
    appendBytes(&g_ui_sock_path, &q, home);
    appendBytes(&g_ui_sock_path, &q, "/.local/state/chatgpt-diag-ui.sock");
    g_ui_sock_path[q] = 0;
    g_ui_sock_path_len = q;
}

fn ensureStateDir(environ: std.process.Environ.Block) void {
    const home = getEnv(environ, "HOME") orelse "/home/void0x14";
    var buf: [256]u8 = undefined;
    var p: usize = 0;
    appendBytes(&buf, &p, home);
    appendBytes(&buf, &p, "/.local/state");
    buf[p] = 0;
    _ = linux.mkdir(@ptrCast(&buf), 0o700);
}

fn parseIpv4(s: []const u8) ?[4]u8 {
    var out: [4]u8 = .{ 0, 0, 0, 0 };
    var part: usize = 0;
    var val: u16 = 0;
    var digits: usize = 0;
    for (s) |b| {
        if (b == '.') {
            if (digits == 0 or part >= 3 or val > 255) return null;
            out[part] = @intCast(val);
            part += 1;
            val = 0;
            digits = 0;
        } else if (b >= '0' and b <= '9') {
            val = val * 10 + (b - '0');
            digits += 1;
            if (val > 255) return null;
        } else {
            return null;
        }
    }
    if (part != 3 or digits == 0 or val > 255) return null;
    out[3] = @intCast(val);
    return out;
}

fn loadNameserver() void {
    const rc = linux.open("/etc/resolv.conf", .{ .ACCMODE = .RDONLY }, 0);
    if (linux.errno(rc) != .SUCCESS) return;
    const fd: i32 = @intCast(rc);
    defer _ = linux.close(fd);
    var buf: [512]u8 = undefined;
    const nr = linux.read(fd, &buf, buf.len);
    if (linux.errno(nr) != .SUCCESS or nr == 0) return;
    var it = std.mem.splitScalar(u8, buf[0..nr], '\n');
    while (it.next()) |line_raw| {
        const line = std.mem.trim(u8, line_raw, " \t\r");
        if (std.mem.startsWith(u8, line, "nameserver")) {
            const rest = std.mem.trim(u8, line["nameserver".len..], " \t");
            if (parseIpv4(rest)) |ip| {
                g_dns_ip = ip;
                return;
            }
        }
    }
}

// Zero-libc minimal RFC1035 A-record lookup (fixed 512B stack buffers)
fn resolveIpv4(host: []const u8) ?[4]u8 {
    if (parseIpv4(host)) |ip| return ip;
    if (std.mem.eql(u8, host, "localhost")) return .{ 127, 0, 0, 1 };

    var pkt: [512]u8 = std.mem.zeroes([512]u8);
    pkt[0] = 0x13;
    pkt[1] = 0x37;
    pkt[2] = 0x01; // RD=1
    pkt[5] = 0x01; // QDCOUNT=1
    var off: usize = 12;
    var it = std.mem.splitScalar(u8, host, '.');
    while (it.next()) |label| {
        if (label.len == 0 or label.len > 63 or off + 1 + label.len + 5 > pkt.len) return null;
        pkt[off] = @intCast(label.len);
        off += 1;
        @memcpy(pkt[off .. off + label.len], label);
        off += label.len;
    }
    pkt[off] = 0;
    off += 1;
    pkt[off] = 0;
    pkt[off + 1] = 1; // QTYPE=A
    pkt[off + 2] = 0;
    pkt[off + 3] = 1; // QCLASS=IN
    off += 4;

    const s_rc = linux.socket(linux.AF.INET, linux.SOCK.DGRAM | linux.SOCK.CLOEXEC, 0);
    if (linux.errno(s_rc) != .SUCCESS) return null;
    const fd: i32 = @intCast(s_rc);
    defer _ = linux.close(fd);

    var addr = linux.sockaddr.in{
        .port = std.mem.nativeToBig(u16, 53),
        .addr = @bitCast(g_dns_ip),
    };
    if (linux.errno(linux.connect(fd, @ptrCast(&addr), @sizeOf(linux.sockaddr.in))) != .SUCCESS) return null;
    if (linux.errno(linux.write(fd, &pkt, off)) != .SUCCESS) return null;

    var pfd = [1]linux.pollfd{.{ .fd = fd, .events = linux.POLL.IN, .revents = 0 }};
    const pr = linux.poll(&pfd, 1, 1500);
    if (linux.errno(pr) != .SUCCESS or pr == 0) return null;

    var resp: [512]u8 = undefined;
    const nr = linux.read(fd, &resp, resp.len);
    if (linux.errno(nr) != .SUCCESS or nr < 12) return null;
    const ancount = (@as(u16, resp[6]) << 8) | resp[7];
    var p: usize = 12;
    // Skip question
    while (p < nr and resp[p] != 0) {
        if ((resp[p] & 0xC0) == 0xC0) {
            p += 2;
            break;
        }
        p += 1 + resp[p];
    }
    if (p < nr and resp[p] == 0) p += 1;
    p += 4;
    var a: u16 = 0;
    while (a < ancount and p + 12 <= nr) : (a += 1) {
        if ((resp[p] & 0xC0) == 0xC0) {
            p += 2;
        } else {
            while (p < nr and resp[p] != 0) p += 1 + resp[p];
            p += 1;
        }
        if (p + 10 > nr) return null;
        const rtype = (@as(u16, resp[p]) << 8) | resp[p + 1];
        const rdlen = (@as(u16, resp[p + 8]) << 8) | resp[p + 9];
        p += 10;
        if (p + rdlen > nr) return null;
        if (rtype == 1 and rdlen == 4) {
            return .{ resp[p], resp[p + 1], resp[p + 2], resp[p + 3] };
        }
        p += rdlen;
    }
    return null;
}

fn connectTcp(ip: [4]u8, port: u16) ?i32 {
    const rc = linux.socket(linux.AF.INET, linux.SOCK.STREAM | linux.SOCK.NONBLOCK | linux.SOCK.CLOEXEC, 0);
    if (linux.errno(rc) != .SUCCESS) return null;
    const fd: i32 = @intCast(rc);
    var addr = linux.sockaddr.in{
        .port = std.mem.nativeToBig(u16, port),
        .addr = @bitCast(ip),
    };
    const cr = linux.connect(fd, @ptrCast(&addr), @sizeOf(linux.sockaddr.in));
    const ce = linux.errno(cr);
    if (ce == .SUCCESS) return fd;
    if (ce != .INPROGRESS) {
        _ = linux.close(fd);
        return null;
    }
    var pfd = [1]linux.pollfd{.{ .fd = fd, .events = linux.POLL.OUT, .revents = 0 }};
    const pr = linux.poll(&pfd, 1, 2000);
    if (linux.errno(pr) != .SUCCESS or pr == 0) {
        _ = linux.close(fd);
        return null;
    }
    var so_err: i32 = 0;
    var slen: linux.socklen_t = @sizeOf(i32);
    const gr = linux.getsockopt(fd, linux.SOL.SOCKET, linux.SO.ERROR, @ptrCast(&so_err), &slen);
    if (linux.errno(gr) != .SUCCESS or so_err != 0) {
        _ = linux.close(fd);
        return null;
    }
    return fd;
}

fn handleCtrlLine(fd: i32, line_raw: []const u8) void {
    const line = std.mem.trim(u8, line_raw, "\r\n ");
    if (line.len == 0) return;

    if (std.mem.eql(u8, line, "STATUS")) {
        var pos: usize = 0;
        formatStatus(&g_out_buf, &pos);
        _ = writeAll(fd, g_out_buf[0..pos]);
    } else if (std.mem.eql(u8, line, "DUMP") or std.mem.eql(u8, line, "ERRORS")) {
        var pos: usize = 0;
        formatDump(&g_out_buf, &pos);
        _ = writeAll(fd, g_out_buf[0..pos]);
    } else if (std.mem.eql(u8, line, "CLEAR")) {
        g_write_idx = 0;
        g_used = 0;
        g_overwrites = 0;
        _ = writeAll(fd, "OK\n");
    } else if (std.mem.eql(u8, line, "STOP")) {
        _ = writeAll(fd, "OK\n");
        g_stop = true;
    } else if (std.mem.startsWith(u8, line, "PUSH ")) {
        // PUSH <kind> <status> <method> <src> <url>|<err>
        var it = std.mem.splitScalar(u8, line[5..], ' ');
        const k_s = it.next() orelse return;
        const st_s = it.next() orelse return;
        const m_s = it.next() orelse return;
        const src_s = it.next() orelse return;
        const rest = it.rest();
        const bar = std.mem.indexOfScalar(u8, rest, '|');
        const url = if (bar) |b| rest[0..b] else rest;
        const err = if (bar) |b| rest[b + 1 ..] else "";
        const status: u16 = @intCast(@min(parseU64(st_s), 1023));
        const kind: u8 = @intCast(parseU64(k_s) & 7);
        const meth: u8 = @intCast(parseU64(m_s) & 7);
        const src: u8 = @intCast(parseU64(src_s) & 7);
        const flags: u8 = (if (status == 0 or status >= 400 or kind == 1 or kind == 3 or kind == 5 or kind == 6) @as(u8, 2) else 0) |
            (if (std.mem.startsWith(u8, url, "https://") or std.mem.startsWith(u8, url, "wss://")) @as(u8, 1) else 0);
        _ = ring_push_raw(nowMs(), status, meth, kind, flags, src, url.ptr, url.len, err.ptr, err.len);
        _ = writeAll(fd, "OK\n");
    } else {
        _ = writeAll(fd, "ERR unknown\n");
    }
}

fn closeTunnel(t: *Tunnel) void {
    if (t.c_fd >= 0) _ = linux.close(t.c_fd);
    if (t.u_fd >= 0) _ = linux.close(t.u_fd);
    t.active = false;
    t.c_fd = -1;
    t.u_fd = -1;
    t.state = 0;
    t.req_len = 0;
    t.c2u_off = 0;
    t.c2u_len = 0;
    t.u2c_off = 0;
    t.u2c_len = 0;
}

fn handleProxyRequest(t: *Tunnel) void {
    const req = t.c2u[0..t.req_len];
    const line_end = std.mem.indexOf(u8, req, "\r\n") orelse return;
    const req_line = req[0..line_end];
    var it = std.mem.splitScalar(u8, req_line, ' ');
    const method = it.next() orelse {
        closeTunnel(t);
        return;
    };
    const target = it.next() orelse {
        closeTunnel(t);
        return;
    };

    if (std.mem.eql(u8, method, "CONNECT")) {
        const colon = std.mem.lastIndexOfScalar(u8, target, ':');
        const host = if (colon) |c| target[0..c] else target;
        const port: u16 = if (colon) |c| @intCast(@min(parseU64(target[c + 1 ..]), 65535)) else 443;
        g_proxy_tunnels += 1;
        const ip = resolveIpv4(host) orelse {
            g_proxy_errors += 1;
            const em = "dns_fail";
            _ = ring_push_raw(nowMs(), 502, 7, 3, 3, 1, target.ptr, target.len, em.ptr, em.len);
            _ = writeAll(t.c_fd, "HTTP/1.1 502 Bad Gateway\r\nContent-Length: 8\r\n\r\ndns_fail");
            closeTunnel(t);
            return;
        };
        const ufd = connectTcp(ip, port) orelse {
            g_proxy_errors += 1;
            const em = "connect_fail";
            _ = ring_push_raw(nowMs(), 502, 7, 3, 3, 1, target.ptr, target.len, em.ptr, em.len);
            _ = writeAll(t.c_fd, "HTTP/1.1 502 Bad Gateway\r\nContent-Length: 12\r\n\r\nconnect_fail");
            closeTunnel(t);
            return;
        };
        t.u_fd = ufd;
        t.state = 1;
        t.c2u_off = 0;
        t.c2u_len = 0;
        const ok = "ok";
        _ = ring_push_raw(nowMs(), 200, 7, 2, 1, 1, target.ptr, target.len, ok.ptr, ok.len);
        _ = writeAll(t.c_fd, "HTTP/1.1 200 Connection Established\r\n\r\n");
        return;
    }

    // Local observability HTTP endpoints on 127.0.0.1:18443
    if (std.mem.eql(u8, target, "/status")) {
        var pos: usize = 0;
        formatStatus(&g_out_buf, &pos);
        _ = writeAll(t.c_fd, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n");
        _ = writeAll(t.c_fd, g_out_buf[0..pos]);
        closeTunnel(t);
        return;
    }
    if (std.mem.eql(u8, target, "/dump") or std.mem.eql(u8, target, "/errors")) {
        var pos: usize = 0;
        formatDump(&g_out_buf, &pos);
        _ = writeAll(t.c_fd, "HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nConnection: close\r\n\r\n");
        _ = writeAll(t.c_fd, g_out_buf[0..pos]);
        closeTunnel(t);
        return;
    }

    // Plain HTTP forward proxy (http://host[:port]/path)
    if (std.mem.startsWith(u8, target, "http://")) {
        const after = target[7..];
        const slash = std.mem.indexOfScalar(u8, after, '/') orelse after.len;
        const hostport = after[0..slash];
        const colon = std.mem.lastIndexOfScalar(u8, hostport, ':');
        const host = if (colon) |c| hostport[0..c] else hostport;
        const port: u16 = if (colon) |c| @intCast(@min(parseU64(hostport[c + 1 ..]), 65535)) else 80;
        const ip = resolveIpv4(host) orelse {
            g_proxy_errors += 1;
            const em = "dns_fail";
            _ = ring_push_raw(nowMs(), 502, 0, 3, 2, 1, target.ptr, target.len, em.ptr, em.len);
            _ = writeAll(t.c_fd, "HTTP/1.1 502 Bad Gateway\r\nContent-Length: 8\r\n\r\ndns_fail");
            closeTunnel(t);
            return;
        };
        const ufd = connectTcp(ip, port) orelse {
            g_proxy_errors += 1;
            const em = "connect_fail";
            _ = ring_push_raw(nowMs(), 502, 0, 3, 2, 1, target.ptr, target.len, em.ptr, em.len);
            _ = writeAll(t.c_fd, "HTTP/1.1 502 Bad Gateway\r\nContent-Length: 12\r\n\r\nconnect_fail");
            closeTunnel(t);
            return;
        };
        t.u_fd = ufd;
        t.state = 1;
        t.c2u_off = 0;
        t.c2u_len = t.req_len;
        const m_id: u8 = if (std.mem.eql(u8, method, "POST")) 1 else if (std.mem.eql(u8, method, "PUT")) 2 else if (std.mem.eql(u8, method, "PATCH")) 3 else if (std.mem.eql(u8, method, "DELETE")) 4 else 0;
        _ = ring_push_raw(nowMs(), 200, m_id, 2, 0, 1, target.ptr, target.len, "http", 4);
        return;
    }

    _ = writeAll(t.c_fd, "HTTP/1.1 404 Not Found\r\nContent-Length: 9\r\n\r\nnot_found");
    closeTunnel(t);
}

fn makeUnixListener(path_z: [*:0]const u8) !i32 {
    _ = linux.unlink(path_z);
    const rc = linux.socket(linux.AF.UNIX, linux.SOCK.STREAM | linux.SOCK.NONBLOCK | linux.SOCK.CLOEXEC, 0);
    if (linux.errno(rc) != .SUCCESS) return error.SocketFailed;
    const fd: i32 = @intCast(rc);
    var addr: linux.sockaddr.un = std.mem.zeroes(linux.sockaddr.un);
    addr.family = linux.AF.UNIX;
    const plen = cStrLen(path_z);
    if (plen >= addr.path.len) return error.PathTooLong;
    @memcpy(addr.path[0..plen], path_z[0..plen]);
    if (linux.errno(linux.bind(fd, @ptrCast(&addr), @sizeOf(linux.sockaddr.un))) != .SUCCESS) return error.BindFailed;
    _ = linux.chmod(path_z, 0o600);
    if (linux.errno(linux.listen(fd, 16)) != .SUCCESS) return error.ListenFailed;
    return fd;
}

fn makeTcpListener(port: u16) !i32 {
    const rc = linux.socket(linux.AF.INET, linux.SOCK.STREAM | linux.SOCK.NONBLOCK | linux.SOCK.CLOEXEC, 0);
    if (linux.errno(rc) != .SUCCESS) return error.SocketFailed;
    const fd: i32 = @intCast(rc);
    const one: i32 = 1;
    _ = linux.setsockopt(fd, linux.SOL.SOCKET, linux.SO.REUSEADDR, @ptrCast(&one), @sizeOf(i32));
    var addr = linux.sockaddr.in{
        .port = std.mem.nativeToBig(u16, port),
        .addr = @bitCast([4]u8{ 127, 0, 0, 1 }),
    };
    if (linux.errno(linux.bind(fd, @ptrCast(&addr), @sizeOf(linux.sockaddr.in))) != .SUCCESS) return error.BindFailed;
    if (linux.errno(linux.listen(fd, 16)) != .SUCCESS) return error.ListenFailed;
    return fd;
}

fn runServe(environ: std.process.Environ.Block) u8 {
    ensureStateDir(environ);
    loadNameserver();
    g_start_ms = nowMs();

    // Ignore SIGPIPE
    var sa = std.mem.zeroes(linux.Sigaction);
    sa.handler = .{ .handler = linux.SIG.IGN };
    _ = linux.sigaction(.PIPE, &sa, null);

    const unix_fd = makeUnixListener(@ptrCast(&g_sock_path)) catch return 2;
    defer _ = linux.close(unix_fd);
    defer _ = linux.unlink(@ptrCast(&g_sock_path));

    const tcp_fd = makeTcpListener(PROXY_PORT) catch return 3;
    defer _ = linux.close(tcp_fd);

    for (&g_tunnels) |*t| {
        t.c_fd = -1;
        t.u_fd = -1;
    }

    var pfds: [2 + MAX_CTRL + MAX_TUNNELS * 2]linux.pollfd = undefined;
    var pmap: [2 + MAX_CTRL + MAX_TUNNELS * 2]i16 = undefined;

    while (!g_stop) {
        var np: usize = 0;
        pfds[np] = .{ .fd = unix_fd, .events = linux.POLL.IN, .revents = 0 };
        pmap[np] = -1;
        np += 1;
        pfds[np] = .{ .fd = tcp_fd, .events = linux.POLL.IN, .revents = 0 };
        pmap[np] = -2;
        np += 1;

        for (&g_ctrls, 0..) |*c, i| {
            if (!c.active) continue;
            pfds[np] = .{ .fd = c.fd, .events = linux.POLL.IN, .revents = 0 };
            pmap[np] = @intCast(i);
            np += 1;
        }
        for (&g_tunnels, 0..) |*t, i| {
            if (!t.active) continue;
            var ce: i16 = 0;
            if (t.state == 0 and t.req_len < TUNNEL_BUF) ce |= linux.POLL.IN;
            if (t.state == 1) {
                if (t.c2u_len == 0) ce |= linux.POLL.IN;
                if (t.u2c_len > 0) ce |= linux.POLL.OUT;
            }
            pfds[np] = .{ .fd = t.c_fd, .events = ce, .revents = 0 };
            pmap[np] = @intCast(100 + i * 2);
            np += 1;
            if (t.state == 1 and t.u_fd >= 0) {
                var ue: i16 = 0;
                if (t.u2c_len == 0) ue |= linux.POLL.IN;
                if (t.c2u_len > 0) ue |= linux.POLL.OUT;
                pfds[np] = .{ .fd = t.u_fd, .events = ue, .revents = 0 };
                pmap[np] = @intCast(100 + i * 2 + 1);
                np += 1;
            }
        }

        const pr = linux.poll(&pfds, @intCast(np), 1000);
        if (linux.errno(pr) == .INTR) continue;
        if (linux.errno(pr) != .SUCCESS) break;

        var k: usize = 0;
        while (k < np) : (k += 1) {
            const rev = pfds[k].revents;
            if (rev == 0) continue;
            const tag = pmap[k];
            if (tag == -1) {
                const ar = linux.accept4(unix_fd, null, null, linux.SOCK.NONBLOCK | linux.SOCK.CLOEXEC);
                if (linux.errno(ar) == .SUCCESS) {
                    const cfd: i32 = @intCast(ar);
                    var placed = false;
                    for (&g_ctrls) |*c| {
                        if (!c.active) {
                            c.active = true;
                            c.fd = cfd;
                            c.len = 0;
                            placed = true;
                            break;
                        }
                    }
                    if (!placed) _ = linux.close(cfd);
                }
            } else if (tag == -2) {
                const ar = linux.accept4(tcp_fd, null, null, linux.SOCK.NONBLOCK | linux.SOCK.CLOEXEC);
                if (linux.errno(ar) == .SUCCESS) {
                    const cfd: i32 = @intCast(ar);
                    var placed = false;
                    for (&g_tunnels) |*t| {
                        if (!t.active) {
                            t.active = true;
                            t.c_fd = cfd;
                            t.u_fd = -1;
                            t.state = 0;
                            t.req_len = 0;
                            t.c2u_off = 0;
                            t.c2u_len = 0;
                            t.u2c_off = 0;
                            t.u2c_len = 0;
                            t.last_ms = nowMs();
                            placed = true;
                            break;
                        }
                    }
                    if (!placed) {
                        _ = writeAll(cfd, "HTTP/1.1 503 Busy\r\n\r\n");
                        _ = linux.close(cfd);
                    }
                }
            } else if (tag < 100) {
                const c = &g_ctrls[@intCast(tag)];
                if (!c.active) continue;
                const avail = CTRL_BUF - c.len;
                if (avail == 0) {
                    _ = linux.close(c.fd);
                    c.active = false;
                    continue;
                }
                const nr = linux.read(c.fd, c.buf[c.len..].ptr, avail);
                const ne = linux.errno(nr);
                if (ne == .AGAIN) continue;
                if (ne != .SUCCESS or nr == 0) {
                    _ = linux.close(c.fd);
                    c.active = false;
                    continue;
                }
                c.len += @intCast(nr);
                while (std.mem.indexOfScalar(u8, c.buf[0..c.len], '\n')) |nl| {
                    handleCtrlLine(c.fd, c.buf[0..nl]);
                    const rem = c.len - (nl + 1);
                    if (rem > 0) std.mem.copyForwards(u8, c.buf[0..rem], c.buf[nl + 1 .. c.len]);
                    c.len = @intCast(rem);
                }
            } else {
                const idx: usize = @intCast(@divTrunc(tag - 100, 2));
                const is_up = ((tag - 100) & 1) == 1;
                const t = &g_tunnels[idx];
                if (!t.active) continue;
                if (t.state == 0 and !is_up) {
                    const nr = linux.read(t.c_fd, t.c2u[t.req_len..].ptr, TUNNEL_BUF - t.req_len);
                    const ne = linux.errno(nr);
                    if (ne == .AGAIN) continue;
                    if (ne != .SUCCESS or nr == 0) {
                        closeTunnel(t);
                        continue;
                    }
                    t.req_len += @intCast(nr);
                    t.last_ms = nowMs();
                    if (std.mem.indexOf(u8, t.c2u[0..t.req_len], "\r\n\r\n") != null) {
                        handleProxyRequest(t);
                    }
                } else if (t.state == 1) {
                    if (!is_up) {
                        if ((rev & linux.POLL.IN) != 0 and t.c2u_len == 0) {
                            const nr = linux.read(t.c_fd, &t.c2u, TUNNEL_BUF);
                            const ne = linux.errno(nr);
                            if (ne == .SUCCESS and nr > 0) {
                                t.c2u_off = 0;
                                t.c2u_len = @intCast(nr);
                                t.last_ms = nowMs();
                            } else if (ne != .AGAIN) {
                                closeTunnel(t);
                                continue;
                            }
                        }
                        if ((rev & linux.POLL.OUT) != 0 and t.u2c_len > 0) {
                            const nw = linux.write(t.c_fd, t.u2c[t.u2c_off .. t.u2c_off + t.u2c_len].ptr, t.u2c_len);
                            const ne = linux.errno(nw);
                            if (ne == .SUCCESS and nw > 0) {
                                g_proxy_bytes_dn += nw;
                                t.u2c_off += @intCast(nw);
                                t.u2c_len -= @intCast(nw);
                                if (t.u2c_len == 0) t.u2c_off = 0;
                                t.last_ms = nowMs();
                            } else if (ne != .AGAIN) {
                                closeTunnel(t);
                                continue;
                            }
                        }
                        if ((rev & (linux.POLL.HUP | linux.POLL.ERR)) != 0 and t.u2c_len == 0) {
                            closeTunnel(t);
                        }
                    } else {
                        if ((rev & linux.POLL.IN) != 0 and t.u2c_len == 0) {
                            const nr = linux.read(t.u_fd, &t.u2c, TUNNEL_BUF);
                            const ne = linux.errno(nr);
                            if (ne == .SUCCESS and nr > 0) {
                                t.u2c_off = 0;
                                t.u2c_len = @intCast(nr);
                                t.last_ms = nowMs();
                            } else if (ne != .AGAIN) {
                                closeTunnel(t);
                                continue;
                            }
                        }
                        if ((rev & linux.POLL.OUT) != 0 and t.c2u_len > 0) {
                            const nw = linux.write(t.u_fd, t.c2u[t.c2u_off .. t.c2u_off + t.c2u_len].ptr, t.c2u_len);
                            const ne = linux.errno(nw);
                            if (ne == .SUCCESS and nw > 0) {
                                g_proxy_bytes_up += nw;
                                t.c2u_off += @intCast(nw);
                                t.c2u_len -= @intCast(nw);
                                if (t.c2u_len == 0) t.c2u_off = 0;
                                t.last_ms = nowMs();
                            } else if (ne != .AGAIN) {
                                closeTunnel(t);
                                continue;
                            }
                        }
                        if ((rev & (linux.POLL.HUP | linux.POLL.ERR)) != 0 and t.c2u_len == 0) {
                            closeTunnel(t);
                        }
                    }
                }
            }
        }
    }
    return 0;
}

fn unixSendAndPrint(path_z: [*:0]const u8, payload: []const u8) u8 {
    const rc = linux.socket(linux.AF.UNIX, linux.SOCK.STREAM | linux.SOCK.CLOEXEC, 0);
    if (linux.errno(rc) != .SUCCESS) return 1;
    const fd: i32 = @intCast(rc);
    defer _ = linux.close(fd);
    var addr: linux.sockaddr.un = std.mem.zeroes(linux.sockaddr.un);
    addr.family = linux.AF.UNIX;
    const plen = cStrLen(path_z);
    @memcpy(addr.path[0..plen], path_z[0..plen]);
    if (linux.errno(linux.connect(fd, @ptrCast(&addr), @sizeOf(linux.sockaddr.un))) != .SUCCESS) {
        _ = writeAll(2, "ERR socket_connect\n");
        return 2;
    }
    if (!writeAll(fd, payload)) return 3;
    if (!writeAll(fd, "\n")) return 3;
    var buf: [4096]u8 = undefined;
    while (true) {
        var pfd = [1]linux.pollfd{.{ .fd = fd, .events = linux.POLL.IN, .revents = 0 }};
        const pr = linux.poll(&pfd, 1, 2000);
        if (linux.errno(pr) != .SUCCESS or pr == 0) break;
        const nr = linux.read(fd, &buf, buf.len);
        if (linux.errno(nr) != .SUCCESS or nr == 0) break;
        _ = writeAll(1, buf[0..nr]);
        if (buf[nr - 1] == '\n' and nr < buf.len) break;
    }
    return 0;
}

fn runSelftest() u8 {
    g_write_idx = 0;
    g_used = 0;
    g_overwrites = 0;
    var i: usize = 0;
    while (i < 260) : (i += 1) {
        const ts: u64 = 1798422400000 + i;
        const st: u16 = @intCast(400 + (i % 105));
        const m: u8 = @intCast(i & 7);
        const k: u8 = @intCast(i & 7);
        const src: u8 = @intCast(i & 7);
        const url = "https://chatgpt.com/backend-api/test-endpoint";
        const err = "HTTP_ERR_TEST";
        _ = ring_push_raw(ts, st, m, k, 3, src, url.ptr, url.len, err.ptr, err.len);
    }
    if (g_used != 256 or g_overwrites != 4 or g_write_idx != 260) return 10;
    // Verify last 256 slots decode with 0 diff
    var j: usize = 4;
    while (j < 260) : (j += 1) {
        var ots: u64 = 0;
        var ost: u16 = 0;
        var ometa: u16 = 0;
        ring_decode_hdr(@intCast(j), &ots, &ost, &ometa);
        if (ots != 1798422400000 + j) return 11;
        if (ost != @as(u16, @intCast(400 + (j % 105)))) return 12;
        const dm: EventMeta = @bitCast(ometa);
        if (dm.url_len != 45 or dm.err_len != 13 or dm.src_id != @as(u3, @intCast(j & 7))) return 13;
    }
    var pos: usize = 0;
    appendBytes(&g_out_buf, &pos, "SELFTEST_OK slots=256 overwrites=4 slot_bits=1024 ring_bits=262144 hdr_bits=80 padding_bits=0 diff=0\n");
    _ = writeAll(1, g_out_buf[0..pos]);
    return 0;
}

pub fn main(init: std.process.Init.Minimal) u8 {
    initPaths(init.environ.block);
    const argv = init.args.vector;
    if (argv.len < 2) {
        _ = writeAll(2, "usage: dot-diagd <serve|dump|status|clear|push|ui|selftest>\n");
        return 1;
    }
    const cmd_z = argv[1];
    const cmd = cmd_z[0..cStrLen(cmd_z)];
    if (std.mem.eql(u8, cmd, "serve")) return runServe(init.environ.block);
    if (std.mem.eql(u8, cmd, "selftest")) return runSelftest();
    if (std.mem.eql(u8, cmd, "dump")) return unixSendAndPrint(@ptrCast(&g_sock_path), "DUMP");
    if (std.mem.eql(u8, cmd, "status")) return unixSendAndPrint(@ptrCast(&g_sock_path), "STATUS");
    if (std.mem.eql(u8, cmd, "clear")) return unixSendAndPrint(@ptrCast(&g_sock_path), "CLEAR");
    if (std.mem.eql(u8, cmd, "ui") and argv.len >= 3) {
        const jz = argv[2];
        return unixSendAndPrint(@ptrCast(&g_ui_sock_path), jz[0..cStrLen(jz)]);
    }
    if (std.mem.eql(u8, cmd, "push") and argv.len >= 7) {
        var pos: usize = 0;
        appendBytes(&g_out_buf, &pos, "PUSH ");
        appendBytes(&g_out_buf, &pos, argv[2][0..cStrLen(argv[2])]);
        appendBytes(&g_out_buf, &pos, " ");
        appendBytes(&g_out_buf, &pos, argv[3][0..cStrLen(argv[3])]);
        appendBytes(&g_out_buf, &pos, " ");
        appendBytes(&g_out_buf, &pos, argv[4][0..cStrLen(argv[4])]);
        appendBytes(&g_out_buf, &pos, " ");
        appendBytes(&g_out_buf, &pos, argv[5][0..cStrLen(argv[5])]);
        appendBytes(&g_out_buf, &pos, " ");
        appendBytes(&g_out_buf, &pos, argv[6][0..cStrLen(argv[6])]);
        appendBytes(&g_out_buf, &pos, "|");
        if (argv.len >= 8) appendBytes(&g_out_buf, &pos, argv[7][0..cStrLen(argv[7])]);
        return unixSendAndPrint(@ptrCast(&g_sock_path), g_out_buf[0..pos]);
    }
    _ = writeAll(2, "unknown command\n");
    return 1;
}
