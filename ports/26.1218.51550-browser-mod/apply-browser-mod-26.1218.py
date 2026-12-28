#!/usr/bin/env python3
"""
Portable Codex Browser Mod patcher for ChatGPT Desktop 26.1218.51550 (Linux).
- Injects browser-mod runtime into .vite/build/browser-mod/
- Patches .vite/build/early-bootstrap-601-8efd8a7a6c8f8eea.js (7 hooks + smooth scroll)
- Patches .vite/build/browser-page-preload.js (cursor unsuppression + stealth IIFE)
- Drops .vite/build/early-bootstrap-601-8efd8a7a6c8f8eea.js.owl-cjs-cache so patched JS runs
- Preserves unpacked native module entries and recomputes SHA256 ASAR integrity
"""
import argparse, hashlib, json, os, struct, subprocess, tempfile

BLOCK_SIZE = 4194304
EKEY = '.vite/build/early-bootstrap-601-8efd8a7a6c8f8eea.js'
PKEY = '.vite/build/browser-page-preload.js'
DROP = {EKEY + '.owl-cjs-cache'}

def read_asar(path):
    with open(path, 'rb') as f:
        _, u1, _, u3 = struct.unpack('<IIII', f.read(16))
        hdr = json.loads(f.read(u3).decode('utf-8'))
        return hdr, 8 + u1

def flatten(node, prefix=''):
    out = {}
    if 'files' in node:
        for k, v in node['files'].items():
            out.update(flatten(v, f'{prefix}/{k}' if prefix else k))
    else:
        out[prefix] = node
    return out

def integrity_for(data: bytes):
    blocks = [hashlib.sha256(b'').hexdigest()] if not data else [
        hashlib.sha256(data[i:i + BLOCK_SIZE]).hexdigest()
        for i in range(0, len(data), BLOCK_SIZE)
    ]
    return {'algorithm': 'SHA256', 'hash': hashlib.sha256(data).hexdigest(), 'blockSize': BLOCK_SIZE, 'blocks': blocks}

def must_replace(text, old, new, label):
    cnt = text.count(old)
    if cnt != 1:
        raise RuntimeError(f'{label}: expected 1 match, got {cnt}')
    return text.replace(old, new, 1)

def insert_node(root, rel_path, meta):
    cur = root['files']
    parts = rel_path.split('/')
    for part in parts[:-1]:
        cur = cur.setdefault(part, {'files': {}})['files']
    cur[parts[-1]] = meta

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--asar', required=True, help='Input clean app.asar (26.1218.51550)')
    ap.add_argument('--out', required=True, help='Output patched app.asar path')
    ap.add_argument('--mod-dir', default=os.path.join(os.path.dirname(__file__), 'browser-mod'))
    args = ap.parse_args()

    mod_files = {}
    for root, _, files in os.walk(args.mod_dir):
        for fn in files:
            if not fn.endswith('.js'):
                continue
            full = os.path.join(root, fn)
            rel = '.vite/build/browser-mod/' + os.path.relpath(full, args.mod_dir).replace(os.sep, '/')
            mod_files[rel] = open(full, 'rb').read()

    nh, nb = read_asar(args.asar)
    nf = flatten(nh)

    with open(args.asar, 'rb') as fn:
        fn.seek(nb + int(nf[EKEY]['offset']))
        etxt = fn.read(nf[EKEY]['size']).decode('utf-8')
        fn.seek(nb + int(nf[PKEY]['offset']))
        ptxt = fn.read(nf[PKEY]['size']).decode('utf-8')

    bootstrap_hdr = (
        '/* CODEX_BROWSER_MOD_HOOKS_INSTALLED */'
        'try{'
        'const _cbmEl=require("electron");'
        'const _cbm=require("./browser-mod/index.js");'
        'globalThis.__codexBrowserMod=_cbm;'
        'if(_cbm&&typeof _cbm.initBrowserMod==="function"){'
        '_cbm.initBrowserMod({electron:_cbmEl,app:_cbmEl.app,BrowserWindow:_cbmEl.BrowserWindow,Menu:_cbmEl.Menu,ipcMain:_cbmEl.ipcMain});'
        '}'
        '}catch(_cbmErr){console.error("[CodexBrowserMod] init error:",_cbmErr);}'
    )
    etxt = bootstrap_hdr + etxt
    etxt = must_replace(
        etxt,
        'async moveMouse(e){var t=e;if(!Number.isFinite(t.x)||!Number.isFinite(t.y))throw Error("moveMouse requires finite x and y coordinates");let r=this.requireBrowserUseSession(e);',
        'async moveMouse(e){var t=e;if(!Number.isFinite(t.x)||!Number.isFinite(t.y))throw Error("moveMouse requires finite x and y coordinates");if(globalThis.__codexBrowserMod&&typeof globalThis.__codexBrowserMod.onMoveMouse==="function"){try{await globalThis.__codexBrowserMod.onMoveMouse(e.tabId||"default",e.x,e.y,e);}catch(_e){console.error("[CodexBrowserMod] onMoveMouse error:",_e);}}let r=this.requireBrowserUseSession(e);',
        'onMoveMouse'
    )
    etxt = must_replace(
        etxt,
        'let i=this.nextCursorMoveSequence;this.nextCursorMoveSequence+=1;let s=!1;for(let t of this.getBrowserHostsForSession(r))s=t.setBrowserUseCursor({moveSequence:i,sessionConversationId:r.conversationId,tabId:n.cdpTabId,turnId:r.turnId,x:e.x,y:e.y},n.browserTabId)||s;!1!==e.waitForArrival&&s&&await this.waitForCursorArrival(i)',
        'let i=this.nextCursorMoveSequence;this.nextCursorMoveSequence+=1;let s=!1;const _cbmHosts=this.getBrowserHostsForSession(r);if(globalThis.__codexBrowserMod&&typeof globalThis.__codexBrowserMod.streamCursorTrajectory==="function"){s=await globalThis.__codexBrowserMod.streamCursorTrajectory(_cbmHosts,r,n,i,e);}else{for(let t of _cbmHosts)s=t.setBrowserUseCursor({moveSequence:i,sessionConversationId:r.conversationId,tabId:n.cdpTabId,turnId:r.turnId,x:e.x,y:e.y},n.browserTabId)||s;}!1!==e.waitForArrival&&s&&await this.waitForCursorArrival(i)',
        'streamCursorTrajectory'
    )
    etxt = must_replace(
        etxt,
        'async sendDebuggerCommand(e,t,r,n={},i=this.cdpCommandTimeoutMs,s){let a=n.sessionId??(null==n.targetId?void 0:this.debuggerSessionIdForTarget(e,n.targetId)??void 0);if(null!=n.targetId&&n.targetId!==egQ(e)&&null==a)throw Error(`No in-app browser debugger session is attached for target ${n.targetId}`);let o="Input.dispatchMouseEvent"===t?this.trackPendingMouseInput(e,s):null;try{let n=e.webContents.debugger.sendCommand(t,r,a),s=await ewn(null==o?n:Promise.race([n,o.interrupted]),i,`Timed out running CDP command "${t}" for tab ${e.cdpTabId}`);return tx.W3(t,s)}finally{o?.dispose()}}',
        'async sendDebuggerCommand(e,t,r,n={},i=this.cdpCommandTimeoutMs,s){const _cbmExec=async(_tab,_method,_params)=>{let a=n.sessionId??(null==n.targetId?void 0:this.debuggerSessionIdForTarget(e,n.targetId)??void 0);if(null!=n.targetId&&n.targetId!==egQ(e)&&null==a)throw Error(`No in-app browser debugger session is attached for target ${n.targetId}`);let o="Input.dispatchMouseEvent"===_method?this.trackPendingMouseInput(e,s):null;try{let _n=e.webContents.debugger.sendCommand(_method,_params,a),_s=await ewn(null==o?_n:Promise.race([_n,o.interrupted]),i,`Timed out running CDP command "${_method}" for tab ${e.cdpTabId}`);return tx.W3(_method,_s)}finally{o?.dispose()}};if(globalThis.__codexBrowserMod&&typeof globalThis.__codexBrowserMod.onExecuteCdpCommand==="function"){return await globalThis.__codexBrowserMod.onExecuteCdpCommand(e.cdpTabId||e.browserTabId||"default",t,r,_cbmExec);}return await _cbmExec(e.cdpTabId,t,r)}',
        'onExecuteCdpCommand'
    )
    etxt = must_replace(
        etxt,
        'C.push({label:k.formatMessage({messageId:"browserSidebar.contextMenu.inspect",defaultMessage:"Inspect"}),click:()=>{a.isDestroyed()||h({x:s.x,y:s.y})}}),tP.Menu.buildFromTemplate(C).popup({window:o})',
        'C.push({label:k.formatMessage({messageId:"browserSidebar.contextMenu.inspect",defaultMessage:"Inspect"}),click:()=>{a.isDestroyed()||h({x:s.x,y:s.y})}}),globalThis.__codexBrowserMod&&typeof globalThis.__codexBrowserMod.onContextMenu==="function"&&(()=>{try{globalThis.__codexBrowserMod.onContextMenu(s,a,C)}catch(_e){console.error("[CodexBrowserMod] onContextMenu error:",_e)}})(),tP.Menu.buildFromTemplate(C).popup({window:o})',
        'onContextMenu'
    )
    etxt = must_replace(
        etxt,
        'ec=(i,s)=>{let a=c();if("keyDown"===s.type&&a?.visible&&a.presented&&el(a),',
        '_cbmWc=n,ec=(i,s)=>{if(globalThis.__codexBrowserMod&&typeof globalThis.__codexBrowserMod.onBeforeInputEvent==="function"){try{if(globalThis.__codexBrowserMod.onBeforeInputEvent(i,s,_cbmWc))return;}catch(_e){console.error("[CodexBrowserMod] onBeforeInputEvent error:",_e);}}let a=c();if("keyDown"===s.type&&a?.visible&&a.presented&&el(a),',
        'onBeforeInputEvent'
    )
    etxt = must_replace(
        etxt,
        'if(null!=tA.Lj(a.partition)||ecO(a)||ech(a)||eun(a))return;',
        'if(null!=tA.Lj(a.partition)||ecO(a)||ech(a)||eun(a)||"persist:hidra-bitwarden"===a.partition)return;',
        'allowBitwardenWebviewPartition'
    )
    etxt = must_replace(
        etxt,
        'eu=(n,i)=>{if("mouseDown"!==i.type)return;',
        'eu=(n,i)=>{if(globalThis.__codexBrowserMod&&typeof globalThis.__codexBrowserMod.onBeforeMouseEvent==="function"){try{globalThis.__codexBrowserMod.onBeforeMouseEvent(n,_cbmWc||n?.sender||i||null);}catch(_e){console.error("[CodexBrowserMod] onBeforeMouseEvent error:",_e);}}if("mouseDown"!==i.type)return;',
        'onBeforeMouseEvent'
    )
    old_scroll = '''    const scroll = ${JSON.stringify(r)};
    const root = document.scrollingElement ?? document.documentElement;
    switch (scroll.type) {
      case "pixels":
        window.scrollBy({ top: scroll.y, behavior: "auto" });
        return;
      case "pages":
        window.scrollBy({
          top: window.innerHeight * scroll.count,
          behavior: "auto",
        });
        return;
      case "edge":
        root.scrollTo({
          top: scroll.edge === "top" ? 0 : root.scrollHeight,
          behavior: "auto",
        });
        return;
    }'''
    new_scroll = '''    return new Promise((resolve) => {
      const scroll = ${JSON.stringify(r)};
      const root = document.scrollingElement ?? document.documentElement;
      let targetY = 0;
      switch (scroll.type) {
        case "pixels": targetY = scroll.y || 0; break;
        case "pages": targetY = (window.innerHeight || 768) * (scroll.count || 1); break;
        case "edge": targetY = scroll.edge === "top" ? -root.scrollTop : (root.scrollHeight - root.scrollTop - window.innerHeight); break;
      }
      if (!targetY || Math.abs(targetY) < 2) { resolve(); return; }
      const frames = Math.min(25, Math.max(10, Math.round(Math.abs(targetY) / 25)));
      let frame = 0, prevProg = 0;
      const timer = setInterval(() => {
        frame++;
        const t = frame / frames;
        const prog = 1 - Math.pow(1 - t, 3);
        const step = targetY * (prog - prevProg);
        prevProg = prog;
        root.scrollTop += step;
        if (frame >= frames) { clearInterval(timer); resolve(); }
      }, 16);
    });'''
    etxt = must_replace(etxt, old_scroll, new_scroll, 'smoothScroll')

    ptxt = must_replace(ptxt, 'cursor: none !important;', 'cursor: auto !important;', 'preload cursor css')
    ptxt = must_replace(ptxt, 'style.setProperty("cursor","none","important")', 'style.setProperty("cursor","auto","important")', 'preload cursor setProperty')
    ptxt += '''
/* CODEX_BROWSER_MOD_STEALTH_INSTALLED */
(function applyCodexBrowserStealth() {
  if (typeof window === 'undefined') return;
  try {
    try { Object.defineProperty(Object.getPrototypeOf(navigator), 'webdriver', { get: () => false, configurable: true }); } catch {}
    try { delete window.cdc_adoQpoasnfa76pfcZLmcfl_Array; delete window.cdc_adoQpoasnfa76pfcZLmcfl_Promise; delete window.cdc_adoQpoasnfa76pfcZLmcfl_Symbol; } catch {}
    try {
      if (!navigator.plugins || navigator.plugins.length === 0) Object.defineProperty(navigator, 'plugins', { get: () => [1, 2, 3, 4, 5], configurable: true });
      if (!navigator.languages || navigator.languages.length === 0) Object.defineProperty(navigator, 'languages', { get: () => ['tr-TR', 'tr', 'en-US', 'en'], configurable: true });
    } catch {}
  } catch (e) {}
})();
'''
    with tempfile.TemporaryDirectory() as td:
        for name, content in (('e.js', etxt), ('p.js', ptxt)):
            fp = os.path.join(td, name)
            open(fp, 'w', encoding='utf-8').write(content)
            subprocess.check_call(['node', '--check', fp])

    overrides = {EKEY: etxt.encode('utf-8'), PKEY: ptxt.encode('utf-8')}
    overrides.update(mod_files)

    new_hdr = {'files': {}}
    payload_parts = []
    cur_offset = 0
    all_keys = sorted((set(nf.keys()) - DROP) | set(mod_files.keys()))
    with open(args.asar, 'rb') as fn:
        for k in all_keys:
            if k in overrides:
                data = overrides[k]
                meta = {'size': len(data), 'offset': str(cur_offset), 'integrity': integrity_for(data)}
                payload_parts.append(data)
                cur_offset += len(data)
                insert_node(new_hdr, k, meta)
            else:
                om = nf[k]
                if om.get('unpacked') or 'link' in om:
                    insert_node(new_hdr, k, dict(om))
                else:
                    fn.seek(nb + int(om['offset']))
                    data = fn.read(om['size'])
                    meta = {'size': len(data), 'offset': str(cur_offset), 'integrity': om.get('integrity') or integrity_for(data)}
                    if om.get('executable'):
                        meta['executable'] = True
                    payload_parts.append(data)
                    cur_offset += len(data)
                    insert_node(new_hdr, k, meta)

    hdr_json = json.dumps(new_hdr, separators=(',', ':')).encode('utf-8')
    pad = (-len(hdr_json)) % 4
    u3 = len(hdr_json)
    u2 = 4 + u3 + pad
    u1 = 4 + u2
    with open(args.out, 'wb') as out:
        out.write(struct.pack('<IIII', 4, u1, u2, u3))
        out.write(hdr_json)
        out.write(b'\x00' * pad)
        for part in payload_parts:
            out.write(part)
    print(f'Patched {args.out}: files={len(all_keys)} size={os.path.getsize(args.out)}')

if __name__ == '__main__':
    main()
