# Codex Browser Mod — ChatGPT Desktop `26.1218.51550` Port (Linux)

Ports the earlier `26.928.20755` `browser-mod` patch onto ChatGPT Desktop `26.1218.51550` (Chromium `159.0.8154.113`, split `app.asar` + `webview.asar`) paired with stable `codex-cli 0.180.0`, with zero system/pacman upgrades.

## What changed vs `26.928.20755`
- Target bundle moved from `.vite/build/main-DPn4U9E8.js` to `.vite/build/early-bootstrap-601-8efd8a7a6c8f8eea.js`.
- Removed `.vite/build/early-bootstrap-601-8efd8a7a6c8f8eea.js.owl-cjs-cache` so Owl runs patched JS instead of stale bytecode.
- Updated `streamCursorTrajectory` (`browser-mod/interaction/index.js`) to pass `tabId` and `turnId` expected by `26.1218.51550`'s `setBrowserUseCursor`.
- Preserved all 7 `unpacked` native modules in `app.asar.unpacked` and recomputed SHA256 ASAR integrity blocks.
- Bundled `codex` upgraded from `0.180.0-alpha.5.1` to stable `0.180.0` (exposes `gpt-6.3-astra`, `gpt-6.2-astra`, `gpt-6.2-sol`).
- Added `browser-mod/bitwarden/{index.js,ui.js}` (local Bitwarden provider):
  - Reads a per-machine vault snapshot from `~/.local/state/hidra-bw/vault.json` (mode 0600) and renders a searchable item list with copy-username / copy-password inside the Passwords modal, plus a `Bitwarden` entry in the `Default password manager` dropdown.
  - The bridge that produces that snapshot (`~/hidragpt-local/bw-sync.mjs`) is intentionally **not** in this repository: it is a per-machine component that reads the user's own already-unlocked browser session over CDP. Nothing shipped here opens a network socket, stores credentials, or renders a login form.
  - Zero custom cryptography, zero CLI, zero `preload.js`/IPC bridge, zero mock/test files, zero `webview.asar` edits required.
- Added `browser-mod/diag/index.js` + `dot-diag/dot_diagd.zig` (`dot-diagd.service`):
  - Fixed-arena Zig ring daemon (`0` heap/libc, `MemoryMax=4M`, Unix socket `~/.local/state/chatgpt-diag.sock`, proxy `127.0.0.1:18443`).
  - Renderer `fetch`/`XHR`/`PerformanceObserver` error forwarding + main-process `electron.net.fetch` hook (`chatgpt-diag-ui.sock`).
  - Uses local authenticated `gh api graphql` as primary source (with fallback to `origNetFetch`) for `/wham/github/operations/{gh-pr-search,searches,review-metadata,summaries}` to bypass remote `403`/`404`/`408` and stale PR caches.

## Usage
```sh
python3 ports/26.1218.51550-browser-mod/apply-browser-mod-26.1218.py \
  --asar /path/to/clean-26.1218.51550/app.asar \
  --out /path/to/patched-app.asar
```

Existing root HidraGPT files (`apply-patch.mjs`, `resources/kahin/`) are left untouched.
