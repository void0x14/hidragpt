"use strict";
const fs = require("fs");
const net = require("net");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");

const STATE_DIR = path.join(os.homedir(), ".local", "state");
const DIAG_SOCK = path.join(STATE_DIR, "chatgpt-diag.sock");
const UI_SOCK = path.join(STATE_DIR, "chatgpt-diag-ui.sock");
const FALLBACK_MAX = 64;

const METHOD_MAP = { GET: 0, POST: 1, PUT: 2, PATCH: 3, DELETE: 4, HEAD: 5, OPTIONS: 6, CONNECT: 7 };
const hookedSessions = new WeakSet();
const hookedWcs = new WeakSet();
const fallbackRing = [];
let diagStarted = false;
let uiServer = null;
let startMs = Date.now();
let totalEvents = 0;
let totalNetErr = 0;
let totalConsoleErr = 0;
let hookedSessionCount = 0;
let wrCompletedSeen = 0;
let wrErrSeen = 0;
let netFetchSeen = 0;
let ghFallbackUsed = 0;
let lastHookError = "";
let netFetchHooked = false;

const GH_PR_QUERY = `
query($searchQuery: String!, $first: Int!, $after: String) {
  search(query: $searchQuery, type: ISSUE, first: $first, after: $after) {
    issueCount
    nodes {
      __typename
      ... on PullRequest {
        additions
        author { avatarUrl(size: 48) login }
        baseRefName
        createdAt
        deletions
        headRefName
        id
        isDraft
        mergeStateStatus
        mergeable
        number
        repository { name owner { login } }
        state
        statusCheckRollup {
          contexts(first: 100) {
            totalCount
            nodes {
              __typename
              ... on CheckRun { conclusion name startedAt status }
              ... on StatusContext { context createdAt state }
            }
          }
        }
        title
        updatedAt
        url
      }
    }
    pageInfo { endCursor hasNextPage }
  }
}`;

function buildGhSearchQuery(filters = {}) {
  const raw = typeof filters.rawQuery === "string" ? filters.rawQuery.trim() : "";
  const unquoted = raw.replaceAll(/"(?:\\.|[^"\\])*(?:"|$)/gu, "");
  const quals = Array.from(unquoted.matchAll(/(?:^|[\s(])-?([a-z-]+):/giu), (m) => (m[1] || "").toLowerCase());
  const parts = ["is:pr", ...(quals.includes("archived") ? [] : ["archived:false"])];
  switch (filters.relationship) {
    case "authored": parts.push("author:@me"); break;
    case "review_requested": parts.push("review-requested:@me"); break;
    case "reviewed": parts.push("reviewed-by:@me"); break;
    case "user_review_requested": parts.push("user-review-requested:@me"); break;
  }
  switch (filters.lifecycle) {
    case "open": parts.push("is:open"); break;
    case "merged": parts.push("is:merged"); break;
    case "closed": parts.push("is:closed", "is:unmerged"); break;
  }
  if (filters.repository && filters.repository.owner && filters.repository.repository) {
    parts.push(`repo:${filters.repository.owner}/${filters.repository.repository}`);
  }
  if (raw.length > 0) {
    parts.push(raw);
  } else if (typeof filters.text === "string" && filters.text.trim().length > 0) {
    const t = filters.text.replaceAll(/\s+/g, " ").trim().replaceAll("\\", "\\\\").replaceAll('"', '\\"');
    parts.push(`"${t}"`);
  }
  if (!/(?:^|[\s(])sort:/iu.test(unquoted)) parts.push("sort:updated-desc");
  return parts.join(" ");
}

function mapPrNode(r, account) {
  const login = (account && account.login) || "void0x14";
  const hostname = (account && account.hostname) || "github.com";
  const state = r.state === "OPEN" ? "open" : r.state === "CLOSED" ? "closed" : r.state === "MERGED" ? "merged" : "open";
  const contexts = r.statusCheckRollup?.contexts;
  let ciStatus = "none";
  if (state === "open" && contexts && Array.isArray(contexts.nodes)) {
    let anyFail = false, anyPend = false, anyPass = false;
    for (const c of contexts.nodes) {
      if (!c) continue;
      const concl = String(c.conclusion || "").toUpperCase();
      const st = String(c.status || c.state || "").toUpperCase();
      if (["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(concl) || ["FAILURE", "ERROR"].includes(st)) anyFail = true;
      else if (["QUEUED", "IN_PROGRESS", "PENDING", "WAITING", "REQUESTED", "EXPECTED"].includes(st)) anyPend = true;
      else if (["SUCCESS", "NEUTRAL", "SKIPPED"].includes(concl) || st === "SUCCESS") anyPass = true;
    }
    ciStatus = anyFail ? "failing" : anyPend ? "pending" : anyPass ? "passing" : (contexts.totalCount > contexts.nodes.length ? "pending" : "none");
  }
  const mergeable = String(r.mergeable || "").toUpperCase();
  const ms = String(r.mergeStateStatus || "").toUpperCase();
  const canMerge = state === "open" && !r.isDraft && mergeable === "MERGEABLE" && (ms === "CLEAN" || ms === "HAS_HOOKS" || ms === "UNSTABLE");
  const mergeBlocker = state !== "open" ? null : r.isDraft ? "draft" : mergeable === "CONFLICTING" ? "conflicts" : ms === "BLOCKED" ? "blocked" : ms === "BEHIND" ? "behind" : ms === "DIRTY" ? "conflicts" : null;
  const item = {
    additions: r.additions ?? 0,
    authorLogin: r.author?.login ?? null,
    baseBranch: r.baseRefName || "main",
    canMerge,
    ciStatus,
    createdAt: r.createdAt,
    deletions: r.deletions ?? 0,
    hasDiffStats: true,
    headBranch: r.headRefName || "",
    isAuthor: (r.author?.login || "").toLowerCase() === login.toLowerCase(),
    isDraft: Boolean(r.isDraft),
    mergeBlocker,
    nodeId: r.id,
    pullRequest: {
      hostname,
      number: r.number,
      owner: r.repository?.owner?.login || "",
      repository: r.repository?.name || "",
    },
    state,
    title: r.title || "",
    updatedAt: r.updatedAt,
    url: r.url || "",
  };
  if (r.author?.avatarUrl != null) item.authorAvatarUrl = r.author.avatarUrl;
  return item;
}

const GH_BIN = fs.existsSync("/usr/bin/gh") ? "/usr/bin/gh" : "gh";

function runGhPrSearch(reqObj, accountOverride) {
  return new Promise((resolve, reject) => {
    const account = accountOverride || reqObj.account || { hostname: "github.com", login: "void0x14" };
    const hostname = account.hostname || "github.com";
    const first = Math.min(Math.max(Number(reqObj.pageSize) || 20, 1), 100);
    const searchQuery = buildGhSearchQuery(reqObj.filters || {});
    const args = ["api", "graphql", "-f", `query=${GH_PR_QUERY}`, "-f", `searchQuery=${searchQuery}`, "-F", `first=${first}`, "--hostname", hostname];
    if (reqObj.cursor) args.push("-f", `after=${reqObj.cursor}`);
    execFile(GH_BIN, args, { timeout: 20000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(String(stderr || err.message || err).slice(0, 200)));
      try {
        const parsed = JSON.parse(stdout || "{}");
        const search = parsed?.data?.search;
        if (!search || !Array.isArray(search.nodes)) return reject(new Error("gh_bad_graphql"));
        const seenIds = new Set();
        const items = [];
        for (const n of search.nodes) {
          if (!n || n.__typename !== "PullRequest" || !n.id || seenIds.has(n.id)) continue;
          seenIds.add(n.id);
          items.push(mapPrNode(n, account));
        }
        const ec = search.pageInfo?.endCursor;
        const canPage = ec != null && ec !== reqObj.cursor && items.length > 0;
        const hasNextPage = Boolean(search.pageInfo?.hasNextPage) && canPage;
        resolve({
          endCursor: hasNextPage ? ec : null,
          hasNextPage,
          items,
          totalCount: search.issueCount ?? items.length,
          truncated: (search.issueCount ?? 0) > 1000 || (Boolean(search.pageInfo?.hasNextPage) && !canPage),
        });
      } catch (e) { reject(e); }
    });
  });
}

function readBodyString(init) {
  if (!init || init.body == null) return "";
  if (typeof init.body === "string") return init.body;
  if (Buffer.isBuffer(init.body)) return init.body.toString("utf8");
  if (init.body instanceof Uint8Array) return Buffer.from(init.body).toString("utf8");
  if (init.body instanceof ArrayBuffer) return Buffer.from(init.body).toString("utf8");
  return "";
}

function runGhReviewMetadata(body) {
  return new Promise((resolve, reject) => {
    const account = (body && body.account) || { hostname: "github.com", login: "void0x14" };
    const hostname = account.hostname || "github.com";
    const prs = Array.isArray(body && body.pullRequests) ? body.pullRequests.slice(0, 50) : [];
    if (!prs.length) return resolve({ data: {} });
    const varDefs = [];
    const fields = [];
    const args = ["api", "graphql", "--hostname", hostname];
    for (let i = 0; i < prs.length; i++) {
      const pr = prs[i] || {};
      const owner = String(pr.owner || "");
      const repo = String(pr.repository || "");
      const num = parseInt(pr.number, 10);
      if (!owner || !repo || !Number.isFinite(num) || num <= 0) continue;
      varDefs.push(`$o${i}:String!,$r${i}:String!,$n${i}:Int!`);
      fields.push(`p${i}:repository(owner:$o${i},name:$r${i}){pullRequest(number:$n${i}){state isDraft updatedAt reviewDecision}}`);
      args.push("-f", `o${i}=${owner}`, "-f", `r${i}=${repo}`, "-F", `n${i}=${num}`);
    }
    if (!fields.length) return resolve({ data: {} });
    const query = `query(${varDefs.join(",")}){${fields.join(" ")}}`;
    args.push("-f", `query=${query}`);
    execFile(GH_BIN, args, { timeout: 20000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(String(stderr || err.message || err).slice(0, 200)));
      try {
        const parsed = JSON.parse(stdout || "{}");
        const rawData = parsed && parsed.data ? parsed.data : {};
        const data = {};
        for (let i = 0; i < prs.length; i++) {
          const k = `p${i}`;
          const node = rawData[k];
          data[k] = node && node.pullRequest ? { pullRequest: node.pullRequest } : { pullRequest: null };
        }
        resolve({ data });
      } catch (e) { reject(e); }
    });
  });
}

function runGhSummaries(body) {
  return new Promise((resolve, reject) => {
    const account = (body && body.account) || { hostname: "github.com", login: "void0x14" };
    const hostname = account.hostname || "github.com";
    const prs = Array.isArray(body && body.pullRequests) ? body.pullRequests.slice(0, 60) : [];
    if (!prs.length) return resolve([]);
    const varDefs = [];
    const fields = [];
    const args = ["api", "graphql", "--hostname", hostname];
    for (let i = 0; i < prs.length; i++) {
      const pr = prs[i] || {};
      const owner = String(pr.owner || "");
      const repo = String(pr.repository || "");
      const num = parseInt(pr.number, 10);
      if (!owner || !repo || !Number.isFinite(num) || num <= 0) continue;
      varDefs.push(`$o${i}:String!,$r${i}:String!,$n${i}:Int!`);
      fields.push(`p${i}:repository(owner:$o${i},name:$r${i}){pullRequest(number:$n${i}){url title state isDraft baseRefName headRefName headRefOid mergeable mergeStateStatus author{login} headRepository{name owner{login}} statusCheckRollup{contexts(first:100){totalCount nodes{__typename ... on CheckRun{name status conclusion startedAt completedAt detailsUrl checkSuite{workflowRun{workflow{name} event}}} ... on StatusContext{context state createdAt targetUrl description}}}}}}`);
      args.push("-f", `o${i}=${owner}`, "-f", `r${i}=${repo}`, "-F", `n${i}=${num}`);
    }
    if (!fields.length) return resolve(prs.map(() => ({ status: "unavailable" })));
    args.push("-f", `query=query(${varDefs.join(",")}){${fields.join(" ")}}`);
    execFile(GH_BIN, args, { timeout: 20000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(String(stderr || err.message || err).slice(0, 200)));
      try {
        const parsed = JSON.parse(stdout || "{}");
        const rawData = parsed && parsed.data ? parsed.data : {};
        const out = prs.map((pr, i) => {
          const r = rawData[`p${i}`]?.pullRequest;
          if (!r) return { status: "unavailable" };
          const state = r.state === "OPEN" ? "open" : r.state === "MERGED" ? "merged" : r.state === "CLOSED" ? "closed" : "open";
          const ctxs = r.statusCheckRollup?.contexts;
          const nodes = Array.isArray(ctxs?.nodes) ? ctxs.nodes : [];
          let anyFail = false, anyPend = false, anyPass = false, anyCancel = false;
          const checks = nodes.filter(Boolean).map((c) => {
            if (c.__typename === "StatusContext") {
              const st = String(c.state || "").toUpperCase();
              let cs = "unknown";
              if (st === "FAILURE" || st === "ERROR") { cs = "failing"; anyFail = true; }
              else if (st === "PENDING" || st === "EXPECTED") { cs = "pending"; anyPend = true; }
              else if (st === "SUCCESS") { cs = "passing"; anyPass = true; }
              const item = { name: c.context || "status", status: cs, workflow: null };
              if (c.createdAt) item.startedAt = c.createdAt;
              if (c.description) item.description = c.description;
              if (c.targetUrl) item.link = c.targetUrl;
              return item;
            }
            const concl = String(c.conclusion || "").toUpperCase();
            const st = String(c.status || "").toUpperCase();
            let cs = "unknown";
            if (["FAILURE", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(concl)) { cs = "failing"; anyFail = true; }
            else if (concl === "CANCELLED") { cs = "canceled"; anyCancel = true; }
            else if (concl === "NEUTRAL") { cs = "neutral"; anyPass = true; }
            else if (concl === "SKIPPED") { cs = "skipped"; anyPass = true; }
            else if (concl === "SUCCESS") { cs = "passing"; anyPass = true; }
            else if (["QUEUED", "IN_PROGRESS", "PENDING", "WAITING", "REQUESTED"].includes(st)) { cs = "pending"; anyPend = true; }
            const wf = c.checkSuite?.workflowRun?.workflow?.name ?? null;
            const item = { name: c.name || "check", status: cs, workflow: wf };
            if (c.startedAt) item.startedAt = c.startedAt;
            if (c.completedAt) item.completedAt = c.completedAt;
            if (c.detailsUrl) item.link = c.detailsUrl;
            if (c.checkSuite?.workflowRun?.event) item.event = c.checkSuite.workflowRun.event;
            if (r.url) item.pullRequestUrl = r.url;
            return item;
          });
          const truncated = (ctxs?.totalCount || 0) > nodes.length;
          const ciStatus = anyFail ? "failing" : anyPend ? "pending" : anyPass ? "passing" : anyCancel ? "canceled" : (truncated ? "pending" : "none");
          const mergeable = String(r.mergeable || "").toUpperCase();
          const ms = String(r.mergeStateStatus || "").toUpperCase();
          const canMerge = state === "open" && !r.isDraft && mergeable === "MERGEABLE" && (ms === "CLEAN" || ms === "HAS_HOOKS" || ms === "UNSTABLE");
          const mergeBlocker = state !== "open" ? null : (mergeable === "CONFLICTING" || ms === "DIRTY") ? "conflicts" : (mergeable === "UNKNOWN" || ms === "UNKNOWN") ? "unknown" : null;
          const headRepo = r.headRepository && r.headRepository.owner?.login && r.headRepository.name
            ? { host: hostname, owner: r.headRepository.owner.login, repo: r.headRepository.name }
            : null;
          return {
            status: "success",
            authorLogin: r.author?.login ?? null,
            baseBranch: r.baseRefName ?? null,
            canMerge,
            checks,
            checksComplete: !truncated && !anyPend,
            ciStatus,
            headBranch: r.headRefName ?? null,
            hasOpenPr: state === "open",
            hasPendingChecks: anyPend || truncated,
            headRepository: headRepo,
            headRevision: r.headRefOid || "",
            isDraft: Boolean(r.isDraft),
            isInMergeQueue: false,
            mergeBlocker,
            state,
            title: r.title ?? null,
            url: r.url ?? null,
          };
        });
        resolve(out);
      } catch (e) { reject(e); }
    });
  });
}

async function runGhFallbackResponse(isSingleSearch, isBatchSearch, isReviewMeta, isSummaries, rawBody, method, url, tag) {
  const body = JSON.parse(rawBody || "{}");
  if (isSummaries) {
    const arr = await runGhSummaries(body);
    ghFallbackUsed++;
    pushEvent(7, 200, method, url, `SUM_${tag}:${arr.length}`);
    return new Response(JSON.stringify(arr), { status: 200, headers: { "Content-Type": "application/json" } });
  }
  if (isReviewMeta) {
    const payload = await runGhReviewMetadata(body);
    const n = Object.keys(payload.data || {}).length;
    ghFallbackUsed++;
    pushEvent(7, 200, method, url, `RM_${tag}:${n}`);
    return new Response(JSON.stringify(JSON.stringify(payload)), { status: 200, headers: { "Content-Type": "application/json" } });
  }
  if (isSingleSearch) {
    const data = await runGhPrSearch(body, body.account);
    ghFallbackUsed++;
    pushEvent(7, 200, method, url, `${tag}:${data.items.length}`);
    return new Response(JSON.stringify(data), { status: 200, headers: { "Content-Type": "application/json" } });
  }
  if (isBatchSearch && Array.isArray(body.searches)) {
    const results = await Promise.all(body.searches.map((s) => runGhPrSearch(s, body.account).catch((e) => ({ error: String(e?.message || e) }))));
    ghFallbackUsed++;
    pushEvent(7, 200, method, url, `${tag}_B:${results.length}`);
    return new Response(JSON.stringify(results), { status: 200, headers: { "Content-Type": "application/json" } });
  }
  return null;
}

function hookMainNetFetch(electron) {
  if (netFetchHooked || !electron.net || typeof electron.net.fetch !== "function") return;
  netFetchHooked = true;
  const origNetFetch = electron.net.fetch.bind(electron.net);
  electron.net.fetch = async function (input, init) {
    netFetchSeen++;
    const url = typeof input === "string" ? input : (input && (input.href || input.url)) || String(input || "");
    const method = (init && init.method) || (input && input.method) || "GET";
    const isSingleSearch = url.includes("/wham/github/operations/gh-pr-search");
    const isBatchSearch = url.includes("/wham/github/operations/searches");
    const isReviewMeta = url.includes("/wham/github/operations/review-metadata");
    const isSummaries = url.includes("/wham/github/operations/summaries");
    const isFallbackTarget = isSingleSearch || isBatchSearch || isReviewMeta || isSummaries;
    let rawBody = "";
    if (isFallbackTarget) {
      rawBody = readBodyString(init);
      if (!rawBody && input && typeof input.clone === "function") {
        try { rawBody = await input.clone().text(); } catch {}
      }
      try {
        const fb = await runGhFallbackResponse(isSingleSearch, isBatchSearch, isReviewMeta, isSummaries, rawBody, method, url, "GH_PRI");
        if (fb) return fb;
      } catch (fe) {
        pushEvent(1, 0, method, url, `GH_PRI_ERR:${fe?.message || fe}`);
      }
    }
    try {
      const res = await origNetFetch(input, init);
      if (res && res.status >= 400) {
        pushEvent(0, res.status, method, url, `MAIN_HTTP_${res.status}`);
      }
      return res;
    } catch (err) {
      pushEvent(1, 0, method, url, `MAIN_${err?.message || err}`);
      throw err;
    }
  };
}

function sanitizeUrl(raw) {
  if (!raw || typeof raw !== "string") return "";
  try {
    const qIdx = raw.indexOf("?");
    if (qIdx === -1) return raw.slice(0, 118);
    const base = raw.slice(0, qIdx);
    const params = raw.slice(qIdx + 1).split("&").map((kv) => {
      const eq = kv.indexOf("=");
      const k = (eq === -1 ? kv : kv.slice(0, eq)).toLowerCase();
      if (/^(sig|signature|token|access_token|id_token|code|auth|key|api_key|secret|password|skoid|sktid)$/.test(k)) {
        return `${eq === -1 ? kv : kv.slice(0, eq)}=[REDACTED]`;
      }
      return kv;
    });
    return `${base}?${params.join("&")}`.slice(0, 118);
  } catch {
    return raw.slice(0, 118);
  }
}

function pushEvent(kind, status, methodStr, url, errText) {
  totalEvents++;
  if (kind === 0 || kind === 1) totalNetErr++;
  if (kind === 5 || kind === 6) totalConsoleErr++;
  const m = METHOD_MAP[(methodStr || "GET").toUpperCase()] ?? 0;
  const cleanUrl = sanitizeUrl(url).replace(/[\r\n|]+/g, " ");
  const cleanErr = String(errText || "").replace(/[\r\n|]+/g, " ").slice(0, 60);
  const entry = { ts: Date.now(), kind, status: status | 0, method: methodStr || "GET", url: cleanUrl, err: cleanErr };
  fallbackRing.push(entry);
  if (fallbackRing.length > FALLBACK_MAX) fallbackRing.shift();

  try {
    const client = net.createConnection(DIAG_SOCK);
    client.on("error", () => {});
    client.on("connect", () => {
      client.end(`PUSH ${kind} ${status | 0} ${m} 0 ${cleanUrl}|${cleanErr}\n`);
    });
    setTimeout(() => { try { client.destroy(); } catch {} }, 400).unref?.();
  } catch {}
}

function hookSession(sess) {
  if (!sess || hookedSessions.has(sess) || !sess.webRequest) return;
  hookedSessions.add(sess);
  hookedSessionCount++;
  try {
    sess.webRequest.onCompleted((d) => {
      wrCompletedSeen++;
      if (d && d.statusCode >= 400) {
        pushEvent(0, d.statusCode, d.method, d.url, `HTTP_${d.statusCode}`);
      }
    });
  } catch (e) { lastHookError = `onCompleted:${e?.message || e}`; }
  try {
    sess.webRequest.onErrorOccurred((d) => {
      wrErrSeen++;
      if (d && d.error && d.error !== "net::ERR_ABORTED") {
        pushEvent(1, 0, d.method, d.url, d.error);
      }
    });
  } catch (e) { lastHookError = `onErrorOccurred:${e?.message || e}`; }
}

const RENDERER_NET_HOOK = `(() => {
  if (window.__dotDiagInstalled) return "already";
  window.__dotDiagInstalled = true;
  const seen = new Set();
  const emit = (kind, status, method, url, err) => {
    try { console.error("__DOTDIAG__" + JSON.stringify({ k: kind, s: status | 0, m: String(method || "GET").toUpperCase(), u: String(url || ""), e: String(err || "") })); } catch {}
  };
  const origFetch = globalThis.fetch;
  if (typeof origFetch === "function") {
    globalThis.fetch = async function(input, init) {
      const url = typeof input === "string" ? input : (input && input.url) || "";
      const method = (init && init.method) || (input && input.method) || "GET";
      try {
        const res = await origFetch.apply(this, arguments);
        if (res && res.status >= 400) {
          seen.add(res.url || url);
          emit(0, res.status, method, res.url || url, "HTTP_" + res.status);
        }
        return res;
      } catch (err) {
        emit(1, 0, method, url, (err && err.message) || String(err));
        throw err;
      }
    };
  }
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function(method, url) {
    this.__ddM = method || "GET";
    this.__ddU = url || "";
    return origOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function() {
    this.addEventListener("loadend", () => {
      if (this.status >= 400 || this.status === 0) {
        const u = this.responseURL || this.__ddU || "";
        seen.add(u);
        emit(this.status === 0 ? 1 : 0, this.status, this.__ddM, u, this.status === 0 ? "XHR_ERR" : ("HTTP_" + this.status));
      }
    }, { once: true });
    return origSend.apply(this, arguments);
  };
  try {
    const po = new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (e.responseStatus >= 400 && !seen.has(e.name)) {
          seen.add(e.name);
          emit(0, e.responseStatus, "GET", e.name, "HTTP_" + e.responseStatus);
        }
      }
    });
    po.observe({ type: "resource", buffered: true });
  } catch {}
  return "ok";
})();`;

function injectRendererHook(wc) {
  try {
    if (!wc.isDestroyed()) wc.executeJavaScript(RENDERER_NET_HOOK, true).catch(() => {});
  } catch {}
}

function hookWebContents(wc) {
  if (!wc || hookedWcs.has(wc)) return;
  hookedWcs.add(wc);
  try { if (wc.session) hookSession(wc.session); } catch {}
  try { wc.on("dom-ready", () => injectRendererHook(wc)); } catch {}
  try {
    wc.on("console-message", (_ev, level, message, line, sourceId) => {
      if (typeof message === "string" && message.startsWith("__DOTDIAG__")) {
        try {
          const p = JSON.parse(message.slice(11));
          pushEvent(p.k | 0, p.s | 0, p.m || "GET", p.u || "", p.e || "");
          return;
        } catch {}
      }
      if (level >= 2) {
        pushEvent(5, level, "GET", sourceId || wc.getURL() || "renderer", `L${line}:${message}`);
      }
    });
  } catch {}
  try {
    wc.on("render-process-gone", (_ev, details) => {
      pushEvent(6, details?.exitCode ?? 1, "GET", wc.getURL() || "renderer", details?.reason || "gone");
    });
  } catch {}
  injectRendererHook(wc);
}

function listWindows(BrowserWindow) {
  if (!BrowserWindow || typeof BrowserWindow.getAllWindows !== "function") return [];
  return BrowserWindow.getAllWindows().map((w) => {
    let url = "";
    let title = "";
    let loading = false;
    try { url = w.webContents.getURL(); } catch {}
    try { title = w.getTitle(); } catch {}
    try { loading = w.webContents.isLoading(); } catch {}
    return { id: w.id, title, url, visible: w.isVisible(), focused: w.isFocused(), loading };
  });
}

function pickTargets(BrowserWindow, target) {
  const wins = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed());
  if (!wins.length) return [];
  if (target === "all") return wins;
  if (typeof target === "number") return wins.filter((w) => w.id === target);
  const main = wins.find((w) => w.isFocused()) || wins.find((w) => /chatgpt|codex/i.test(w.getTitle() || "")) || wins[0];
  return [main];
}

function startUiSocket(electron) {
  if (uiServer) return;
  try { fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 }); } catch {}
  try { fs.unlinkSync(UI_SOCK); } catch {}
  const { BrowserWindow, session } = electron;

  uiServer = net.createServer((sock) => {
    let buf = "";
    sock.setEncoding("utf8");
    sock.on("error", () => {});
    sock.on("data", async (chunk) => {
      buf += chunk;
      const nl = buf.indexOf("\n");
      if (nl === -1) return;
      const raw = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      let req;
      try { req = JSON.parse(raw); } catch { sock.end(JSON.stringify({ ok: false, error: "bad_json" }) + "\n"); return; }
      try {
        if (req.cmd === "status") {
          sock.end(JSON.stringify({
            ok: true, pid: process.pid, uptime_ms: Date.now() - startMs,
            total_events: totalEvents, total_net_err: totalNetErr, total_console_err: totalConsoleErr,
            hooked_sessions: hookedSessionCount, wr_completed_seen: wrCompletedSeen, wr_err_seen: wrErrSeen,
            net_fetch_hooked: netFetchHooked, net_fetch_seen: netFetchSeen, gh_fallback_used: ghFallbackUsed,
            last_hook_error: lastHookError,
            fallback_count: fallbackRing.length, windows: listWindows(BrowserWindow),
          }) + "\n");
        } else if (req.cmd === "errors") {
          sock.end(JSON.stringify({ ok: true, items: fallbackRing.slice().reverse() }) + "\n");
        } else if (req.cmd === "clear") {
          fallbackRing.length = 0;
          sock.end(JSON.stringify({ ok: true }) + "\n");
        } else if (req.cmd === "reload") {
          const targets = pickTargets(BrowserWindow, req.target);
          for (const w of targets) w.webContents.reloadIgnoringCache();
          sock.end(JSON.stringify({ ok: true, reloaded: targets.map((w) => w.id) }) + "\n");
        } else if (req.cmd === "eval") {
          const targets = pickTargets(BrowserWindow, req.target);
          const results = [];
          for (const w of targets) {
            try {
              const value = await w.webContents.executeJavaScript(String(req.js || "null"), true);
              results.push({ id: w.id, ok: true, value });
            } catch (e) {
              results.push({ id: w.id, ok: false, error: String(e?.message || e) });
            }
          }
          sock.end(JSON.stringify({ ok: true, results }) + "\n");
        } else if (req.cmd === "proxy_set" && req.url) {
          await session.defaultSession.setProxy({ proxyRules: String(req.url), proxyBypassRules: "localhost,127.0.0.1" });
          sock.end(JSON.stringify({ ok: true, proxy: String(req.url) }) + "\n");
        } else if (req.cmd === "proxy_clear") {
          await session.defaultSession.setProxy({ mode: "direct" });
          sock.end(JSON.stringify({ ok: true, proxy: "direct" }) + "\n");
        } else {
          sock.end(JSON.stringify({ ok: false, error: "unknown_cmd" }) + "\n");
        }
      } catch (e) {
        sock.end(JSON.stringify({ ok: false, error: String(e?.message || e) }) + "\n");
      }
    });
  });

  uiServer.on("error", (e) => { console.error("[DotDiag] socket error:", e); });
  uiServer.listen(UI_SOCK, () => {
    try { fs.chmodSync(UI_SOCK, 0o600); } catch {}
  });
}

function initDiag(context = {}) {
  if (diagStarted) return;
  const electron = context.electron || (() => { try { return require("electron"); } catch { return null; } })();
  if (!electron || !electron.app) return;
  diagStarted = true;
  const { app, session } = electron;

  app.on("session-created", (sess) => hookSession(sess));
  app.on("web-contents-created", (_ev, wc) => hookWebContents(wc));
  app.on("will-quit", () => { try { uiServer?.close(); fs.unlinkSync(UI_SOCK); } catch {} });
  try { hookMainNetFetch(electron); } catch (e) { lastHookError = `netFetch:${e?.message || e}`; }

  const attachReady = () => {
    try { hookMainNetFetch(electron); } catch {}
    try { hookSession(session.defaultSession); } catch {}
    try {
      for (const wc of electron.webContents.getAllWebContents()) hookWebContents(wc);
    } catch {}
    startUiSocket(electron);
  };
  if (app.isReady()) attachReady();
  else app.whenReady().then(attachReady).catch(() => {});
}

module.exports = { initDiag, pushEvent };
