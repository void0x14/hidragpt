"use strict";

// Native renderer UI for official Bitwarden Web Vault (US/EU Cloud or self-hosted Vaultwarden).
// Zero custom crypto, zero CLI, zero IPC/preload bridge, zero unrequested HTML sanitization.
const RENDERER_BITWARDEN_UI = `(() => {
  if (window.__hidraBwInstalled) return "already";
  window.__hidraBwInstalled = true;

  const URL_KEY = "hidra_bw_vault_url";
  const DEF_KEY = "hidra_bw_default";
  const NOTE_KEY = "hidra_bw_label";
  const DEFAULT_VAULT = "https://vault.bitwarden.com";

  let vaultUrl = localStorage.getItem(URL_KEY) || DEFAULT_VAULT;
  let isDefault = localStorage.getItem(DEF_KEY) === "1";
  let vaultOpen = false;
  let settingsOpen = false;

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const k of Object.keys(attrs)) {
        if (k === "style") node.setAttribute("style", attrs[k]);
        else if (k === "text") node.textContent = attrs[k];
        else if (k === "html") node.innerHTML = attrs[k];
        else if (k === "on") {
          for (const ev of Object.keys(attrs.on)) node.addEventListener(ev, attrs.on[ev]);
        } else if (attrs[k] !== undefined && attrs[k] !== null) {
          node.setAttribute(k, String(attrs[k]));
        }
      }
    }
    if (Array.isArray(children)) {
      for (const c of children) if (c) node.appendChild(c);
    }
    return node;
  }

  function makeShieldIcon() {
    const ns = "http://www.w3.org/2000/svg";
    const wrap = el("div", {
      style: "width:32px;height:32px;border-radius:8px;background:#175ddc;display:flex;align-items:center;justify-content:center;flex-shrink:0;",
    });
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("width", "18");
    svg.setAttribute("height", "18");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    const p1 = document.createElementNS(ns, "path");
    p1.setAttribute("d", "M12 2L4 5v6.09c0 5.05 3.41 9.76 8 10.91 4.59-1.15 8-5.86 8-10.91V5l-8-3zm0 2.18l6 2.25v4.66c0 4.08-2.55 7.91-6 8.95V4.18z");
    p1.setAttribute("fill", "#ffffff");
    svg.appendChild(p1);
    wrap.appendChild(svg);
    return wrap;
  }

  function makeBtn(label, opts = {}) {
    const primary = opts.primary;
    const bg = primary ? "#175ddc" : "rgba(255,255,255,0.06)";
    const border = primary ? "#175ddc" : "rgba(255,255,255,0.12)";
    return el("button", {
      type: "button",
      text: label,
      style: "font-size:12px;font-weight:500;line-height:1;padding:6px 10px;border-radius:999px;cursor:pointer;white-space:nowrap;color:#f4f4f5;background:" + bg + ";border:1px solid " + border + ";",
      on: opts.onClick ? { click: (ev) => { ev.stopPropagation(); opts.onClick(ev); } } : {},
    });
  }

  function findPasswordsDialog() {
    for (const d of document.querySelectorAll("[role=dialog]")) {
      const t = d.textContent || "";
      if (t.includes("Default password manager") && t.includes("1Password") && t.includes("Saved passwords")) return d;
    }
    return null;
  }

  function findAnchorContainer(dlg) {
    const w = document.createTreeWalker(dlg, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = w.nextNode())) {
      if ((node.nodeValue || "").trim() === "1Password") {
        let cur = node.parentElement;
        for (let i = 0; i < 8 && cur && cur !== dlg; i++) {
          const txt = cur.textContent || "";
          if (txt.includes("Default password manager") && txt.includes("1Password") && !txt.includes("Saved passwords")) return cur;
          cur = cur.parentElement;
        }
      }
    }
    return null;
  }

  function buildCard() {
    const customLabel = localStorage.getItem(NOTE_KEY) || "Bitwarden";
    const card = el("div", {
      id: "hidra-bw-card",
      style: "margin-top:8px;padding:10px 0 0;border-top:1px solid rgba(255,255,255,0.09);font-family:inherit;",
    });

    const actions = el("div", { style: "display:flex;gap:6px;flex-wrap:nowrap;align-items:center;flex-shrink:0;" }, [
      makeBtn(vaultOpen ? "Hide" : "Open Vault", {
        primary: true,
        onClick: () => { vaultOpen = !vaultOpen; settingsOpen = false; renderIfOpen(); },
      }),
      makeBtn("URL", {
        onClick: () => { settingsOpen = !settingsOpen; renderIfOpen(); },
      }),
      makeBtn(isDefault ? "Default ✓" : "Default", {
        onClick: () => {
          isDefault = !isDefault;
          localStorage.setItem(DEF_KEY, isDefault ? "1" : "0");
          renderIfOpen();
        },
      }),
    ]);

    card.appendChild(el("div", { style: "display:flex;align-items:center;gap:10px;" }, [
      makeShieldIcon(),
      el("div", { style: "flex:1;min-width:0;" }, [
        el("div", { style: "display:flex;align-items:center;gap:6px;flex-wrap:wrap;" }, [
          el("span", { html: customLabel, style: "font-size:13px;font-weight:600;color:#f4f4f5;" }),
          isDefault ? el("span", {
            id: "hidra-bw-default-badge",
            text: "Default",
            style: "font-size:10px;font-weight:600;padding:1px 6px;border-radius:999px;color:#bfdbfe;background:rgba(23,93,220,0.28);border:1px solid rgba(96,165,250,0.45);white-space:nowrap;",
          }) : null,
        ]),
        el("div", { text: vaultUrl, style: "font-size:11px;color:#a1a1aa;margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" }),
      ]),
      actions,
    ]));

    if (settingsOpen) {
      const urlInp = el("input", {
        type: "text",
        value: vaultUrl,
        placeholder: "https://vault.bitwarden.com",
        style: "width:100%;box-sizing:border-box;font-size:12px;padding:7px 9px;border-radius:8px;background:rgba(0,0,0,0.28);border:1px solid rgba(255,255,255,0.14);color:#f4f4f5;outline:none;",
      });
      const lblInp = el("input", {
        type: "text",
        value: customLabel,
        placeholder: "Label",
        style: "width:100%;box-sizing:border-box;font-size:12px;padding:7px 9px;border-radius:8px;background:rgba(0,0,0,0.28);border:1px solid rgba(255,255,255,0.14);color:#f4f4f5;outline:none;",
      });
      card.appendChild(el("form", {
        style: "margin-top:10px;display:flex;flex-direction:column;gap:6px;padding:10px;border-radius:10px;background:rgba(0,0,0,0.22);border:1px solid rgba(255,255,255,0.08);",
        on: {
          submit: (ev) => {
            ev.preventDefault();
            vaultUrl = urlInp.value.trim() || DEFAULT_VAULT;
            localStorage.setItem(URL_KEY, vaultUrl);
            localStorage.setItem(NOTE_KEY, lblInp.value || "Bitwarden");
            settingsOpen = false;
            renderIfOpen();
          },
        },
      }, [
        urlInp,
        lblInp,
        el("div", { style: "display:flex;gap:6px;align-items:center;justify-content:space-between;" }, [
          el("div", { style: "display:flex;gap:6px;" }, [
            makeBtn("US Cloud", { onClick: () => { urlInp.value = "https://vault.bitwarden.com"; } }),
            makeBtn("EU Cloud", { onClick: () => { urlInp.value = "https://vault.bitwarden.eu"; } }),
          ]),
          el("button", {
            type: "submit",
            text: "Save",
            style: "font-size:12px;font-weight:500;line-height:1;padding:7px 12px;border-radius:999px;cursor:pointer;color:#fff;background:#175ddc;border:1px solid #175ddc;",
          }),
        ]),
      ]));
    }

    if (vaultOpen) {
      card.appendChild(el("div", {
        id: "hidra-bw-frame-wrap",
        style: "margin-top:10px;border-radius:10px;overflow:hidden;border:1px solid rgba(255,255,255,0.12);background:#12141a;height:460px;",
      }, [
        el("webview", {
          id: "hidra-bw-webview",
          src: vaultUrl,
          partition: "persist:hidra-bitwarden",
          style: "width:100%;height:100%;display:inline-flex;border:0;background:#12141a;",
        }),
      ]));
    }

    return card;
  }

  function injectDropdownOption() {
    for (const m of document.querySelectorAll("[role=menu], [role=listbox]")) {
      const t = m.textContent || "";
      if (!t.includes("ChatGPT Passwords") || !t.includes("1Password")) continue;
      if (m.querySelector("#hidra-bw-menuitem")) continue;
      const sample = m.querySelector("[role=menuitem], [role=menuitemradio], [role=option]");
      m.appendChild(el("div", {
        id: "hidra-bw-menuitem",
        role: sample ? sample.getAttribute("role") : "menuitem",
        tabindex: "0",
        class: sample ? sample.className : null,
        style: sample ? "cursor:pointer;display:flex;align-items:center;justify-content:space-between;" : "display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 12px;font-size:13px;border-radius:8px;cursor:pointer;color:#f4f4f5;",
        on: {
          mouseenter: (ev) => { ev.currentTarget.style.background = "rgba(255,255,255,0.08)"; },
          mouseleave: (ev) => { ev.currentTarget.style.background = "transparent"; },
          click: (ev) => {
            ev.stopPropagation();
            isDefault = true;
            localStorage.setItem(DEF_KEY, "1");
            vaultOpen = true;
            document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
            renderIfOpen();
          },
        },
      }, [
        el("span", { text: "Bitwarden" }),
        isDefault ? el("span", { text: "✓", style: "font-size:13px;color:#93c5fd;" }) : null,
      ]));
    }
  }

  function renderIfOpen() {
    const dlg = findPasswordsDialog();
    if (!dlg) return;
    injectDropdownOption();
    const anchor = findAnchorContainer(dlg);
    if (!anchor) return;
    const old = dlg.querySelector("#hidra-bw-card");
    const next = buildCard();
    if (old) old.replaceWith(next);
    else anchor.appendChild(next);
  }

  let rafPending = false;
  const schedule = () => {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      const dlg = findPasswordsDialog();
      if (!dlg) return;
      injectDropdownOption();
      if (!dlg.querySelector("#hidra-bw-card")) renderIfOpen();
    });
  };

  new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true });
  renderIfOpen();
  return "ok";
})();`;

module.exports = { RENDERER_BITWARDEN_UI };
