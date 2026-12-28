"use strict";

// Renderer UI for the Bitwarden provider.
// Data arrives from the main process as `window.__hidraBwData` (see index.js).
// No webview, no login form, no network access, no stored secrets.
const RENDERER_BITWARDEN_UI = `(() => {
  if (window.__hidraBwInstalled) return "already";
  window.__hidraBwInstalled = true;

  var open = false;
  var query = "";
  var MAX_ROWS = 60;

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) {
      for (var k in attrs) {
        var v = attrs[k];
        if (v === undefined || v === null) continue;
        if (k === "style") node.setAttribute("style", v);
        else if (k === "text") node.textContent = v;
        else if (k === "on") { for (var ev in v) node.addEventListener(ev, v[ev]); }
        else node.setAttribute(k, String(v));
      }
    }
    if (Array.isArray(children)) for (var i = 0; i < children.length; i++) if (children[i]) node.appendChild(children[i]);
    return node;
  }

  function shield() {
    var ns = "http://www.w3.org/2000/svg";
    var wrap = el("div", { style: "width:32px;height:32px;border-radius:8px;background:#175ddc;display:flex;align-items:center;justify-content:center;flex-shrink:0;" });
    var svg = document.createElementNS(ns, "svg");
    svg.setAttribute("width", "18"); svg.setAttribute("height", "18"); svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("fill", "none");
    var p = document.createElementNS(ns, "path");
    p.setAttribute("d", "M12 2L4 5v6.09c0 5.05 3.41 9.76 8 10.91 4.59-1.15 8-5.86 8-10.91V5l-8-3zm0 2.18l6 2.25v4.66c0 4.08-2.55 7.91-6 8.95V4.18z");
    p.setAttribute("fill", "#ffffff");
    svg.appendChild(p); wrap.appendChild(svg);
    return wrap;
  }

  function btn(label, onClick, primary) {
    return el("button", {
      type: "button", text: label,
      style: "font-size:11px;font-weight:500;line-height:1;padding:5px 9px;border-radius:999px;cursor:pointer;white-space:nowrap;color:#f4f4f5;background:" + (primary ? "#175ddc" : "rgba(255,255,255,0.06)") + ";border:1px solid " + (primary ? "#175ddc" : "rgba(255,255,255,0.12)") + ";",
      on: { click: function (ev) { ev.stopPropagation(); onClick(ev); } }
    });
  }

  function findPasswordsDialog() {
    var ds = document.querySelectorAll("[role=dialog]");
    for (var i = 0; i < ds.length; i++) {
      var t = ds[i].textContent || "";
      if (t.indexOf("Default password manager") >= 0 && t.indexOf("1Password") >= 0 && t.indexOf("Saved passwords") >= 0) return ds[i];
    }
    return null;
  }

  function findAnchor(dlg) {
    var w = document.createTreeWalker(dlg, NodeFilter.SHOW_TEXT);
    var node;
    while ((node = w.nextNode())) {
      if ((node.nodeValue || "").trim() === "1Password") {
        var cur = node.parentElement;
        for (var i = 0; i < 8 && cur && cur !== dlg; i++) {
          var txt = cur.textContent || "";
          if (txt.indexOf("Default password manager") >= 0 && txt.indexOf("1Password") >= 0 && txt.indexOf("Saved passwords") < 0) return cur;
          cur = cur.parentElement;
        }
      }
    }
    return null;
  }

  function copy(text, node) {
    var old = node.textContent;
    try { navigator.clipboard.writeText(text); } catch (e) {}
    node.textContent = "✓";
    setTimeout(function () { node.textContent = old; }, 900);
  }

  function statusLine(d) {
    if (!d || !d.ok) return { text: "köprü yok · bw-sync.mjs", color: "#fca5a5" };
    var n = (d.counts && d.counts.total) || (d.items ? d.items.length : 0);
    var when = "";
    if (d.syncedAt) {
      var dt = new Date(d.syncedAt);
      when = " · " + ("0" + dt.getHours()).slice(-2) + ":" + ("0" + dt.getMinutes()).slice(-2);
    }
    return { text: n + " kayıt" + when + (d.stale ? " · eski" : ""), color: d.stale ? "#fcd34d" : "#a1a1aa" };
  }

  function buildRow(it) {
    var actions = el("div", { style: "display:flex;gap:4px;flex-shrink:0;" }, [
      it.username ? btn("kullanıcı", function () { copy(it.username, arguments[0].target); }) : null,
      it.password ? btn("şifre", function () { copy(it.password, arguments[0].target); }) : null
    ]);
    return el("div", {
      style: "display:flex;align-items:center;gap:8px;padding:5px 8px;border-radius:8px;",
      on: { mouseenter: function (e) { e.currentTarget.style.background = "rgba(255,255,255,0.05)"; }, mouseleave: function (e) { e.currentTarget.style.background = "transparent"; } }
    }, [
      el("div", { style: "flex:1;min-width:0;" }, [
        el("div", { text: it.name || "(isimsiz)", style: "font-size:12px;color:#f4f4f5;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" }),
        el("div", { text: it.username || (it.uris && it.uris[0]) || "", style: "font-size:11px;color:#a1a1aa;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" })
      ]),
      actions
    ]);
  }

  function buildCard() {
    var d = window.__hidraBwData || null;
    var st = statusLine(d);
    var card = el("div", { id: "hidra-bw-card", style: "margin-top:8px;padding:10px 0 0;border-top:1px solid rgba(255,255,255,0.09);font-family:inherit;" });

    card.appendChild(el("div", { style: "display:flex;align-items:center;gap:10px;" }, [
      shield(),
      el("div", { style: "flex:1;min-width:0;" }, [
        el("div", { text: "Bitwarden", style: "font-size:13px;font-weight:600;color:#f4f4f5;" }),
        el("div", { text: st.text, style: "font-size:11px;margin-top:2px;color:" + st.color + ";" })
      ]),
      btn(open ? "Gizle" : "Kasayı Aç", function () { open = !open; render(); }, true)
    ]));

    if (open) {
      var search = el("input", {
        type: "text", value: query, placeholder: "Kayıt ara…",
        style: "width:100%;box-sizing:border-box;font-size:12px;padding:7px 9px;border-radius:8px;background:rgba(0,0,0,0.28);border:1px solid rgba(255,255,255,0.14);color:#f4f4f5;outline:none;margin-top:8px;",
        on: { input: function (ev) { query = ev.target.value; renderList(); } }
      });
      card.appendChild(search);
      card.appendChild(el("div", { id: "hidra-bw-list", style: "margin-top:6px;max-height:300px;overflow-y:auto;" }));
      var list = card.querySelector("#hidra-bw-list");
      list.appendChild(buildList(d));
    }
    return card;
  }

  function buildList(d) {
    var frag = document.createDocumentFragment();
    if (!d || !d.ok) {
      frag.appendChild(el("div", { text: "~/.local/state/hidra-bw/vault.json yok. Önce bw-sync.mjs çalışsın.", style: "font-size:11px;color:#a1a1aa;padding:8px;" }));
      return frag;
    }
    var q = (query || "").toLowerCase().trim();
    var items = d.items.filter(function (it) {
      if (!q) return true;
      var hay = (it.name + " " + it.username + " " + (it.uris || []).join(" ")).toLowerCase();
      return hay.indexOf(q) >= 0;
    });
    items.sort(function (a, b) { return (b.favorite ? 1 : 0) - (a.favorite ? 1 : 0) || a.name.localeCompare(b.name, "tr"); });
    var shown = items.slice(0, MAX_ROWS);
    for (var i = 0; i < shown.length; i++) frag.appendChild(buildRow(shown[i]));
    if (items.length > shown.length) {
      frag.appendChild(el("div", { text: "+" + (items.length - shown.length) + " kayıt daha", style: "font-size:11px;color:#71717a;padding:6px 8px;" }));
    }
    if (!items.length) frag.appendChild(el("div", { text: "eşleşme yok", style: "font-size:11px;color:#71717a;padding:8px;" }));
    return frag;
  }

  function renderList() {
    var list = document.querySelector("#hidra-bw-list");
    if (!list) return;
    list.textContent = "";
    list.appendChild(buildList(window.__hidraBwData || null));
  }

  function render() {
    var dlg = findPasswordsDialog();
    if (!dlg) return;
    injectDropdownOption();
    var anchor = findAnchor(dlg);
    if (!anchor) return;
    var old = dlg.querySelector("#hidra-bw-card");
    var next = buildCard();
    if (old) old.replaceWith(next);
    else anchor.appendChild(next);
  }

  function injectDropdownOption() {
    var menus = document.querySelectorAll("[role=menu], [role=listbox]");
    for (var i = 0; i < menus.length; i++) {
      var m = menus[i];
      var t = m.textContent || "";
      if (t.indexOf("ChatGPT Passwords") < 0 || t.indexOf("1Password") < 0) continue;
      if (m.querySelector("#hidra-bw-menuitem")) continue;
      var sample = m.querySelector("[role=menuitem], [role=menuitemradio], [role=option]");
      m.appendChild(el("div", {
        id: "hidra-bw-menuitem",
        role: sample ? sample.getAttribute("role") : "menuitem",
        tabindex: "0",
        class: sample ? sample.className : null,
        style: sample ? "cursor:pointer;" : "display:flex;align-items:center;padding:8px 12px;font-size:13px;border-radius:8px;cursor:pointer;color:#f4f4f5;",
        on: {
          click: function (ev) {
            ev.stopPropagation();
            open = true;
            document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
            setTimeout(render, 60);
          }
        }
      }, [el("span", { text: "Bitwarden" })]));
    }
  }

  var pending = false;
  var schedule = function () {
    if (pending) return;
    pending = true;
    requestAnimationFrame(function () {
      pending = false;
      var dlg = findPasswordsDialog();
      if (!dlg) return;
      injectDropdownOption();
      if (!dlg.querySelector("#hidra-bw-card")) render();
    });
  };

  window.addEventListener("hidra-bw-data", function () {
    if (document.querySelector("#hidra-bw-card")) render();
  });

  new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true });
  schedule();
  return "ok";
})();`;

module.exports = { RENDERER_BITWARDEN_UI };
