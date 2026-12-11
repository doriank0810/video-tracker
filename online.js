/* Video Tracker, online page: the same app as on the Mac (app.js), with its data in one Supabase row per user
   instead of the Mac's /api. Loaded only by the public site (build_site.py), before app.js.

   - Sign in with the One Life account (email + password, Supabase auth over plain fetch, no library).
     The session (refresh token) stays in this browser's localStorage.
   - Everything is kept in localStorage first, so the page works offline and catches up: pull, merge,
     rev-checked PATCH, retry on conflict; every 45 s, when the page comes back and when the phone is back
     online. Marks, Osmosis videos and the last item merge entry by entry, the newest `updated` wins (the
     same rules as the Mac's store.merge_shared).
   - Send and Undo become requests in the row. The Mac carries them out when it is awake with Anki open,
     with the same checks as on the Mac, and writes the answer back (sync.py).

   The key below is the project's publishable key: public by design; the table only lets a signed-in user
   read and write their own row. */
(function () {
  "use strict";

  const API = "https://wnobpkuumyvxobeumbya.supabase.co";
  const KEY = "sb_publishable_yA4Etzs7xfNl34P-mrW6Jg_Jtmi0ACE";
  const TABLE = API + "/rest/v1/video_tracker_sync";
  const SESSION_KEY = "videoTracker.session";
  const DOC_KEY = "videoTracker.doc";
  const MINE_KEY = "videoTracker.mine";       // request ids made on this device: their answers pop up
  const SEEN_KEY = "videoTracker.seen";       // answers already shown
  const RELOADED_KEY = "videoTracker.reloadedForUpdate";   // sessionStorage: when the page last reloaded itself
  const POLL_MS = 45000;
  const WAIT_POLL_MS = 8000;
  const PUSH_DELAY = 1200;
  const DAY = 86400000;
  const KEEP = 30 * DAY;                      // same as sync.KEEP_MS
  const MAC_FRESH = 10 * 60000;               // the Mac syncs every 30 s and says so at least every 5 min
  const MAX_UNSUSPEND = 400;                  // same as cards.MAX_UNSUSPEND

  /* ---------- pure helpers (shared with the tests, see tests/js) ---------- */

  /* Times: exactly the forms store.ts_ms reads, read the same way. "YYYY-MM-DDTHH:MM:SS.mmmZ" (UTC, what
     both sides write), "YYYY-MM-DDTHH:MM:SS[.mmm]" (local time, older Mac entries) and "YYYY-MM-DD" (local
     midnight); anything else, or a year before 1970 or from 3000 on, is -1. */
  const MAX_MS = 32503680000000 - 1;
  const TS_RE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})(?:T([0-9]{2}):([0-9]{2}):([0-9]{2})(?:\.([0-9]{3}))?(Z)?)?$/;
  function tsMs(s) {
    if (typeof s !== "string") return -1;
    const m = TS_RE.exec(s);
    if (!m) return -1;
    const y = +m[1], mo = +m[2], d = +m[3], hh = +(m[4] || 0), mi = +(m[5] || 0), ss = +(m[6] || 0), ms = +(m[7] || 0);
    if (y < 1970 || y > 2999 || mo < 1 || mo > 12 || d < 1 || hh > 23 || mi > 59 || ss > 59) return -1;
    if (d > new Date(Date.UTC(y, mo, 0)).getUTCDate()) return -1;
    const t = m[8] ? Date.UTC(y, mo - 1, d, hh, mi, ss, ms) : new Date(y, mo - 1, d, hh, mi, ss, ms).getTime();
    return t >= 0 && t <= MAX_MS ? t : -1;
  }
  const stamp = (ms) => new Date(Math.min(Math.max(ms == null ? Date.now() : ms, 0), MAX_MS)).toISOString();
  const later = (prev) => stamp(Math.max(Date.now(), tsMs(prev) + 1));
  const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
  const obj = (x) => (isObj(x) ? x : {});

  /* Osmosis ids are "o" + 10 hex digits (here and on the Mac); never a catalog id. */
  const OSMOSIS_ID = /^o[0-9a-f]{10}$/;
  const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;       // same as store.YOUTUBE_ID
  const youtubeOk = (v) => typeof v === "string" && YOUTUBE_ID.test(v);
  const idSet = (ids) => (ids instanceof Set ? ids : new Set(Array.isArray(ids) ? ids : []));
  const osmosisId = (id, cat) => OSMOSIS_ID.test(id) && !cat.has(id);
  // text meant as a link rather than a title (same test as store.LINK and youtube.js): never an Osmosis title
  const LINK = /^\s*(?:[a-z][a-z0-9+.-]*:\/\/|www\.|m\.youtube\.|music\.youtube\.|youtube\.com\/|youtu\.be\/)/i;
  const NO_TITLE = "Couldn't read the title, type it";
  const linkTitle = (t) => typeof t === "string" && LINK.test(t);

  function stable(x) {
    if (Array.isArray(x)) return "[" + x.map(stable).join(",") + "]";
    if (isObj(x)) return "{" + Object.keys(x).sort().map((k) => JSON.stringify(k) + ":" + stable(x[k])).join(",") + "}";
    return JSON.stringify(x === undefined ? null : x);
  }

  function emptyDoc() {
    return { app: "video-tracker", schema: 1, videos: {}, osmosis: {}, last_item: null, requests: {}, results: {},
      applied: {}, changed: {}, files: null, mac: {}, counts: {} };
  }

  /** Newest wins per entry; on equal times the online copy wins (so every device settles on it). */
  function pick(local, remote) {
    if (!local) return remote;
    if (!remote) return local;
    return tsMs(remote.updated) >= tsMs(local.updated) ? remote : local;
  }

  /** local: this device's copy; remote: the row's data (or null when there is no row yet); catalogIds: the
      catalog's video ids (an Osmosis entry under one of them is dropped, as the Mac does).
      Returns { doc, needsPush }. */
  function mergeDocs(local, remote, now, catalogIds) {
    now = now == null ? Date.now() : now;
    const cat = idSet(catalogIds);
    const L = Object.assign(emptyDoc(), obj(local));
    const R = remote ? Object.assign(emptyDoc(), obj(remote)) : null;
    const out = emptyDoc();
    const RR = R || emptyDoc();
    for (const part of ["videos", "osmosis"]) {
      const a = obj(L[part]), b = obj(RR[part]);
      for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) {
        if (part === "osmosis" && !osmosisId(id, cat)) continue;
        out[part][id] = pick(a[id], b[id]);
      }
    }
    // a removed Osmosis video takes its marks with it (as on the Mac)
    for (const [id, o] of Object.entries(out.osmosis)) if (o && o.removed) delete out.videos[id];
    out.last_item = pick(isObj(L.last_item) ? L.last_item : null, isObj(RR.last_item) ? RR.last_item : null);
    // the Mac's parts: as the Mac wrote them
    out.results = obj(RR.results);
    out.applied = obj(RR.applied);
    out.changed = obj(RR.changed);
    out.files = typeof RR.files === "string" ? RR.files : null;
    out.mac = obj(RR.mac);
    out.counts = obj(RR.counts);
    // requests: this device's and the row's, minus the answered ones and the very old ones
    const reqs = Object.assign({}, obj(L.requests), obj(RR.requests));
    for (const [id, r] of Object.entries(reqs)) {
      if (out.results[id] || !isObj(r) || now - tsMs(r.at) > KEEP) delete reqs[id];
    }
    out.requests = reqs;
    const shared = (d) => stable({ v: d.videos, o: d.osmosis, l: d.last_item || null, r: d.requests });
    const needsPush = R ? shared(out) !== shared(R) : shared(out) !== shared(emptyDoc());
    return { doc: out, needsPush };
  }

  /** The Mac's state shape (what app.js reads) from the online document. */
  function stateView(doc, catalogIds) {
    const cat = idSet(catalogIds);
    const videos = {};
    const removed = new Set(Object.keys(doc.osmosis).filter((id) => osmosisId(id, cat) && doc.osmosis[id] && doc.osmosis[id].removed));
    for (const [id, e] of Object.entries(doc.videos)) {
      if (!isObj(e) || removed.has(id)) continue;
      const v = { status: e.status || null, date: e.date || null, item: e.item || null, updated: e.updated };
      if (Array.isArray(e.tags)) v.tags = e.tags.slice();
      videos[id] = v;
    }
    for (const [id, a] of Object.entries(doc.applied)) {
      if (!isObj(a)) continue;
      const v = videos[id] || (videos[id] = { status: null, date: null, item: null });
      if (a.interrupted) v.pending = { item: a.item, at: a.at };
      else v.applied = a;
    }
    const osmosis = {};
    for (const [id, o] of Object.entries(doc.osmosis)) {
      if (!osmosisId(id, cat) || !isObj(o) || o.removed) continue;
      osmosis[id] = { title: o.title, added: o.added };
      if (youtubeOk(o.youtube)) osmosis[id].youtube = o.youtube;
    }
    const open = {};
    for (const r of Object.values(doc.requests)) {
      if (isObj(r) && !doc.results[r.id] && (!open[r.video] || tsMs(r.at) > tsMs(open[r.video].at))) open[r.video] = r;
    }
    const results = {};
    for (const [id, r] of Object.entries(doc.results)) {
      if (isObj(r) && r.video && (!results[r.video] || tsMs(r.at) > tsMs(results[r.video].at))) results[r.video] = Object.assign({ id }, r);
    }
    return { videos, osmosis, last_item: isObj(doc.last_item) ? doc.last_item.deck : null, open, results };
  }

  /** The time a new request about this video gets: now, but always after the Mac's last Send or Undo of it
      that this device has seen, so the Mac never takes it for a request made before that change. */
  function requestAt(doc, id, now) {
    return stamp(Math.max(now == null ? Date.now() : now, tsMs(obj(doc.changed)[id]) + 1));
  }

  /** Why this video cannot be removed from the Osmosis list ("" if it can). Only Osmosis videos can. */
  function removeOsmosisError(doc, id, catalogIds) {
    const cat = idSet(catalogIds);
    const o = obj(doc.osmosis)[id];
    if (!osmosisId(id, cat) || !isObj(o) || o.removed) return "Only an Osmosis video can be removed";
    const st = stateView(doc, cat);
    const e = st.videos[id] || {};
    if (e.applied || e.pending) return "Its cards are in an item: undo that first";
    if (st.open[id]) return "A request for this video is waiting for the Mac";
    return "";
  }

  /** An Osmosis video saved with its YouTube link as title (link, by an older page) gets the video id and the
      real title; its marks, item and tags stay. When another entry already has that video, this one is merged
      into it (marks of the newer of the two first, tags of both) and removed, unless its cards are in an item
      or a request for it waits. Same rules as store.repair_osmosis_link. Returns the id kept, or null when
      nothing changed (the entry changed meanwhile). */
  function repairOsmosis(doc, id, yt, title, link) {
    title = String(title || "").split(/\s+/).filter(Boolean).join(" ").slice(0, 200);
    if (!youtubeOk(yt) || !title || linkTitle(title)) return null;
    const osm = obj(doc.osmosis);
    const o = osm[id];
    if (!isObj(o) || o.removed || o.title !== link || youtubeOk(o.youtube)) return null;
    const other = Object.keys(osm).find((k) => k !== id && isObj(osm[k]) && !osm[k].removed && osm[k].youtube === yt);
    const st = stateView(doc);
    const busy = st.open[id] || (st.videos[id] && (st.videos[id].applied || st.videos[id].pending));
    if (!other || busy) {
      o.youtube = yt;
      o.title = title;
      o.updated = later(o.updated);
      return id;
    }
    const dup = obj(doc.videos[id]);
    const keep = isObj(doc.videos[other]) ? doc.videos[other] : (doc.videos[other] = { status: null, date: null, item: null, updated: null });
    const [first, second] = tsMs(dup.updated) > tsMs(keep.updated) ? [dup, keep] : [keep, dup];
    const src = first.status ? first : second;
    keep.status = src.status ?? null;
    keep.date = src.date ?? null;
    keep.item = first.item || second.item || null;
    if ("tags" in keep || "tags" in dup) {
      keep.tags = [...new Set([...(Array.isArray(keep.tags) ? keep.tags : []), ...(Array.isArray(dup.tags) ? dup.tags : [])])].slice(0, 30);
    }
    keep.updated = later(tsMs(dup.updated) > tsMs(keep.updated) ? dup.updated : keep.updated);
    osm[id] = { removed: true, updated: later(o.updated) };
    delete doc.videos[id];
    return other;
  }

  /** The catalog videos with a file on the Mac (the Mac publishes them in the row), or null before the Mac's
      first sync: then every lesson shows. The public catalog never says. */
  function fileIds(doc) {
    return typeof doc.files === "string" ? new Set(doc.files.split(" ").filter(Boolean)) : null;
  }

  /* ----- tag suggestions: the Mac's cards.suggest, in JavaScript (tags.json is written by build_site.py) ----- */

  let TAGS = null;

  function decodeTags(j) {
    const tags = [];
    let prev = "";
    for (const line of j.tags.split("\n")) {
      if (!line) continue;
      const sp = line.indexOf(" ");
      const t = prev.slice(0, Number(line.slice(0, sp))) + line.slice(sp + 1);
      tags.push(t);
      prev = t;
    }
    const syn = new Map(Object.entries(j.syn));
    const stop = new Set(j.stop);
    const leaves = [];
    for (const t of tags) {
      const w = words(cleanTagPart(t.split("::").pop()), syn, stop);
      if (w.length) leaves.push([t, w, new Set(w)]);
    }
    return Object.assign({}, j, { syn, stop, leaves, list: tags });
  }

  function stem(w) {
    return w.length > 3 && w.endsWith("s") && !/(ss|us|is)$/.test(w) ? w.slice(0, -1) : w;
  }

  function words(text, syn, stop) {
    let s = String(text || "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
    s = s.replace(/\[[^\]]*\]?/g, " ");
    s = s.split("&").join(" and ").split("_").join(" ");
    s = s.replace(/'s\b/g, "s").split("'").join("");
    s = s.replace(/[^a-z0-9]+/g, " ");
    const out = [];
    for (const w of s.split(" ")) {
      if (!w) continue;
      for (const x of (syn.has(w) ? syn.get(w) : w).split(" ")) if (x && !stop.has(x)) out.push(stem(x));
    }
    return out;
  }

  function cleanTagPart(p) {
    return p.replace(/^\d+_/, "").split("_").join(" ").replace(/\s+/g, " ").trim();
  }

  /** difflib.SequenceMatcher(None, a, b).ratio(), autojunk included. */
  function ratio(a, b) {
    const la = a.length, lb = b.length;
    if (!la && !lb) return 1;
    const b2j = new Map();
    for (let j = 0; j < lb; j++) {
      const c = b[j];
      if (!b2j.has(c)) b2j.set(c, []);
      b2j.get(c).push(j);
    }
    if (lb >= 200) {
      const ntest = Math.floor(lb / 100) + 1;
      for (const [c, idx] of [...b2j]) if (idx.length > ntest) b2j.delete(c);
    }
    function longest(alo, ahi, blo, bhi) {
      let bi = alo, bj = blo, bs = 0;
      let j2len = new Map();
      for (let i = alo; i < ahi; i++) {
        const nj = new Map();
        for (const j of b2j.get(a[i]) || []) {
          if (j < blo) continue;
          if (j >= bhi) break;
          const k = (j2len.get(j - 1) || 0) + 1;
          nj.set(j, k);
          if (k > bs) { bi = i - k + 1; bj = j - k + 1; bs = k; }
        }
        j2len = nj;
      }
      while (bi > alo && bj > blo && a[bi - 1] === b[bj - 1]) { bi--; bj--; bs++; }
      while (bi + bs < ahi && bj + bs < bhi && a[bi + bs] === b[bj + bs]) bs++;
      return [bi, bj, bs];
    }
    let matched = 0;
    const queue = [[0, la, 0, lb]];
    while (queue.length) {
      const [alo, ahi, blo, bhi] = queue.pop();
      const [i, j, k] = longest(alo, ahi, blo, bhi);
      if (k) {
        matched += k;
        if (alo < i && blo < j) queue.push([alo, i, blo, j]);
        if (i + k < ahi && j + k < bhi) queue.push([i + k, ahi, j + k, bhi]);
      }
    }
    return (2 * matched) / (la + lb);
  }

  function score(a, b) {
    if (!a.length || !b.length) return 0;
    const A = new Set(a), B = new Set(b);
    let inter = 0;
    for (const x of A) if (B.has(x)) inter++;
    const dice = (2 * inter) / (A.size + B.size);
    return 0.65 * dice + 0.35 * ratio(a.join(" "), b.join(" "));
  }

  function contain(vw, tw) {
    const A = new Set(vw), B = new Set(tw);
    const small = Math.min(A.size, B.size);
    const sub = (X, Y) => [...X].every((x) => Y.has(x));
    if (small >= 3 && (sub(A, B) || sub(B, A))) return 0.76;
    if (small === 2 && sub(B, A)) return 0.72;
    return 0;
  }

  function full(vw, tw) {
    let s = score(vw, tw);
    const A = new Set(vw), B = new Set(tw);
    if (vw.length && A.size === B.size && [...A].every((x) => B.has(x))) s = Math.max(s, 0.99);
    return Math.max(s, contain(vw, tw));
  }

  function titleScore(vw, tw) {
    let s = full(vw, tw);
    const vs = vw.includes("soa"), ts = tw.includes("soa");
    if (vs !== ts) {
      const drop = (ws) => ws.filter((w) => w !== "soa");
      s = Math.max(s, full(drop(vw), drop(tw)) - (vs ? 0.06 : 0));
    }
    return s;
  }

  function canonicalTag(t, T) {
    for (const p of T.prefixes) if (p && t.startsWith(p)) return t.slice(p.length);
    return t;
  }

  function source(t, T) {
    const c = canonicalTag(t, T);
    if (c.startsWith(T.osmosis_root)) return 0;
    if (T.sketchy_roots.some((r) => c === r || c.startsWith(r + "::"))) return 1;
    if (T.video_sources.some((s) => c.includes(s))) return 2;
    if (T.book_sources.some((s) => c.includes(s))) return 3;
    return 4;
  }

  function describe(t, T) {
    const parts = canonicalTag(t, T).split("::");
    const src = parts.length > 1 ? parts[1].replace(/^[#^]+/, "") : parts[0];
    const path = parts.slice(2).map(cleanTagPart);
    return { source: src, path: path.slice(0, -1).join(" › "), leaf: path.length ? path[path.length - 1] : src };
  }

  const round2 = (x) => Math.round(x * 100) / 100;

  function suggest(title, T, limit) {
    limit = limit || 12;
    const tw = words(title, T.syn, T.stop);
    if (!tw.length) return [];
    const tws = new Set(tw);
    const found = [];
    for (const [t, w, ws] of T.leaves) {
      let hit = false;
      for (const x of tws) if (ws.has(x)) { hit = true; break; }
      if (!hit) continue;
      const s = titleScore(tw, w);
      if (s >= 0.5) found.push([source(t, T), -round2(s), t, s]);
    }
    found.sort((x, y) => x[0] - y[0] || x[1] - y[1] || (x[2] < y[2] ? -1 : x[2] > y[2] ? 1 : 0));
    const out = [], seen = new Set();
    for (const [, , t, s] of found) {
      if (seen.has(t.toLowerCase())) continue;
      seen.add(t.toLowerCase());
      out.push(Object.assign(describe(t, T), { tag: t, score: round2(s), cards: null }));
      if (out.length >= limit) break;
    }
    return out;
  }

  function safeTitle(title) {
    const t = title.split("::").join(" - ").split('"').join("'").replace(/\s+/g, " ").trim();
    return t.slice(0, 90).trimEnd();
  }

  const pure = { tsMs, stamp, later, stable, emptyDoc, mergeDocs, stateView, requestAt, removeOsmosisError, repairOsmosis, linkTitle, fileIds,
    decodeTags, words, ratio, titleScore, suggest, safeTitle, describe, source };

  if (typeof window === "undefined") {           // loaded by the tests in node
    module.exports = pure;
    return;
  }

  /* ---------- browser side ---------- */

  function backend(hooks) {
    let session = readJSON(SESSION_KEY);
    if (!(session && typeof session.refresh === "string" && typeof session.id === "string")) session = null;
    let doc = Object.assign(emptyDoc(), readJSON(DOC_KEY) || {});
    let catalog = { videos: [], items: [], deck_prefix: "00. Vidéo — " };
    let catIds = new Set();
    let state = session ? "idle" : "off";
    let lastError = "";
    let busy = false, again = false, timer = null;
    const mine = new Set(readJSON(MINE_KEY) || []);
    const seen = new Set(readJSON(SEEN_KEY) || []);

    function readJSON(k) {
      try { return JSON.parse(localStorage.getItem(k) || "null"); } catch (e) { return null; }
    }
    function writeJSON(k, v) {
      try {
        if (v == null) localStorage.removeItem(k);
        else localStorage.setItem(k, JSON.stringify(v));
      } catch (e) { /* storage full or blocked: kept for this visit */ }
    }
    const saveDoc = () => writeJSON(DOC_KEY, Object.assign({ owner: session ? session.id : doc.owner }, doc));
    const saveSession = () => writeJSON(SESSION_KEY, session);

    class HttpError extends Error {
      constructor(code, message) { super(message); this.code = code; }
    }

    async function call(url, opt) {
      opt = opt || {};
      let res;
      try {
        res = await fetch(url, {
          method: opt.method || "GET",
          cache: "no-store",
          headers: Object.assign({ apikey: KEY }, opt.token ? { Authorization: "Bearer " + opt.token } : {},
            opt.body !== undefined ? { "Content-Type": "application/json" } : {}, opt.headers || {}),
          body: opt.body !== undefined ? JSON.stringify(opt.body) : undefined,
          keepalive: !!opt.keepalive,
        });
      } catch (e) {
        throw new HttpError(0, "No connection");
      }
      const text = await res.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch (e) { /* not JSON */ }
      if (!res.ok) throw new HttpError(res.status, (json && (json.error_description || json.msg || json.message)) || "Server error " + res.status);
      return json;
    }

    function takeTokens(t) {
      session = Object.assign({}, session || {}, {
        access: t.access_token, refresh: t.refresh_token,
        exp: Date.now() + (Number(t.expires_in) || 3600) * 1000,
        id: (t.user && t.user.id) || (session && session.id),
        email: (t.user && t.user.email) || (session && session.email) || "",
      });
      saveSession();
    }

    async function token() {
      if (session.access && session.exp - Date.now() > 60000) return session.access;
      const saved = readJSON(SESSION_KEY);         // another tab may have refreshed (a refresh token works once)
      if (saved && saved.refresh !== session.refresh) {
        session = saved;
        if (session.access && session.exp - Date.now() > 60000) return session.access;
      }
      try {
        takeTokens(await call(API + "/auth/v1/token?grant_type=refresh_token", { method: "POST", body: { refresh_token: session.refresh } }));
      } catch (err) {
        if (err.code >= 400 && err.code < 500 && err.code !== 429) {
          session = null;                            // signed out elsewhere or password changed
          saveSession();
          setState("off", "You were signed out. Sign in again to keep syncing.");
          throw new HttpError(401, "Signed out");
        }
        throw err;
      }
      return session.access;
    }

    function setState(next, err) {
      state = next;
      lastError = err || "";
      hooks.render();
    }

    async function signIn(email, password) {
      let t;
      try {
        t = await call(API + "/auth/v1/token?grant_type=password", { method: "POST", body: { email: String(email).trim(), password } });
      } catch (err) {
        if (err.code === 0) throw new Error("Couldn't reach the server. Check the connection.");
        if (err.code === 400 || err.code === 401) throw new Error("Wrong email or password");
        if (err.code === 429) throw new Error("Too many tries. Wait a minute and try again.");
        throw new Error(err.message);
      }
      const owner = readJSON(DOC_KEY);
      if (owner && owner.owner && t.user && owner.owner !== t.user.id) doc = emptyDoc();   // another account's copy
      session = null;
      takeTokens(t);
      saveDoc();
      state = "idle";
    }

    /* Forgets everything on this device, then ends the session on the server: waited for (at most 3 s, and
       sent with keepalive), so the page can reload right after without cutting it off. */
    async function signOut() {
      const s = session;
      session = null;
      saveSession();
      writeJSON(DOC_KEY, null);
      writeJSON(MINE_KEY, null);
      writeJSON(SEEN_KEY, null);
      clearTimeout(timer);
      if (!(s && s.access)) return;
      await Promise.race([
        call(API + "/auth/v1/logout?scope=local", { method: "POST", token: s.access, keepalive: true }).catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 3000)),
      ]);
    }

    function announce() {
      let changed = false;
      for (const [id, r] of Object.entries(doc.results)) {
        if (seen.has(id)) continue;
        seen.add(id);
        changed = true;
        if (mine.has(id) && isObj(r)) hooks.toast(r.message, !r.ok);
      }
      if (changed) {
        const keep = new Set(Object.keys(doc.results));
        writeJSON(SEEN_KEY, [...seen].filter((x) => keep.has(x)));
        for (const id of [...mine]) if (keep.has(id)) mine.delete(id);
        writeJSON(MINE_KEY, [...mine]);
      }
    }

    async function syncNow() {
      if (!session) return;
      if (busy) { again = true; return; }
      busy = true;
      clearTimeout(timer);
      state = "syncing";
      try {
        let done = false;
        for (let attempt = 0; attempt < 4 && !done; attempt++) {
          const tk = await token();
          const uid = encodeURIComponent(session.id);
          let rows;
          try {
            rows = await call(TABLE + "?select=data,rev&user_id=eq." + uid, { token: tk });
          } catch (e) {
            if (e.code !== 401) throw e;
            session.exp = 0;                           // the server refused the token: get a fresh one
            continue;
          }
          const row = Array.isArray(rows) && rows[0] ? rows[0] : null;
          const m = mergeDocs(doc, row ? row.data : null, undefined, catIds);
          doc = m.doc;
          saveDoc();
          announce();
          if (!m.needsPush) { done = true; break; }
          if (!row) {
            try {
              await call(TABLE, { method: "POST", token: tk, body: { data: doc }, headers: { Prefer: "return=minimal" } });
              done = true;
            } catch (err) {
              if (err.code !== 409) throw err;        // the Mac made the row first: merge with it
            }
          } else {
            const out = await call(TABLE + "?user_id=eq." + uid + "&rev=eq." + row.rev, {
              method: "PATCH", token: tk,
              body: { data: doc, rev: Number(row.rev) + 1, updated_at: new Date().toISOString() },
              headers: { Prefer: "return=representation" },
            });
            done = Array.isArray(out) && out.length > 0;
          }
        }
        if (!done) throw new HttpError(409, "The Mac kept writing. Trying again soon.");
        if (session) {
          session.lastSync = Date.now();
          saveSession();
          state = "idle";
          lastError = "";
        }
      } catch (err) {
        if (session) { state = err.code === 0 ? "offline" : "error"; lastError = err.code === 0 ? "" : err.message; }
      } finally {
        busy = false;
        hooks.render();
        if (again) { again = false; schedule(0); }
        else schedule(waitingOnMac() ? WAIT_POLL_MS : POLL_MS);
        if (state === "idle") repairLinks();
      }
    }

    /* Osmosis videos saved with a YouTube link as title (by an older copy of this page): after a sync, the
       title is read from YouTube and the entry repaired (repairOsmosis). A failed lookup is left for the next
       load of the page; the Mac repairs them too when it syncs. */
    const linkTried = new Set();
    let repairing = false;
    async function repairLinks() {
      const Y = window.VTYouTube;
      if (!Y || repairing || !session) return;
      const todo = Object.entries(doc.osmosis).filter(([id, o]) => isObj(o) && !o.removed && !youtubeOk(o.youtube)
        && typeof o.title === "string" && Y.videoId(o.title) && !linkTried.has(id));
      if (!todo.length) return;
      repairing = true;
      let n = 0;
      try {
        for (const [id, o] of todo) {
          linkTried.add(id);
          const yt = Y.videoId(o.title);
          let info;
          try { info = await api.youtubeTitle({ id: yt }); } catch (e) { continue; }
          if (repairOsmosis(doc, id, yt, Y.cleanTitle(info.title), o.title)) n++;
        }
      } finally {
        repairing = false;
      }
      if (n) { changed(); hooks.render(); }
    }

    // a request is waiting and the Mac can do it now: look for the answer more often
    function waitingOnMac() {
      return Object.values(doc.requests).some((r) => isObj(r) && !doc.results[r.id]) && macFresh() && !!doc.mac.anki_open;
    }

    function schedule(ms) {
      if (!session) return;
      clearTimeout(timer);
      timer = setTimeout(syncNow, ms == null ? PUSH_DELAY : ms);
    }

    function changed() {
      saveDoc();
      schedule(PUSH_DELAY);
    }

    function startTimers() {
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") schedule(0);
        else if (session) { clearTimeout(timer); syncNow(); }   // leaving: send what waits now
      });
      window.addEventListener("online", () => schedule(0));
      window.addEventListener("storage", (e) => {
        if (e.key === DOC_KEY) { doc = Object.assign(emptyDoc(), readJSON(DOC_KEY) || {}); hooks.render(); }
      });
      schedule(0);
    }

    function signInScreen() {
      return new Promise((resolve) => {
        const view = document.getElementById("view");
        view.innerHTML = `
          <header class="top"><h1>Videos</h1></header>
          <form class="signin" id="signin" novalidate>
            <p class="big">Sign in with your One Life account</p>
            <p class="section-note">Your videos, items and requests to the Mac follow you on every device.</p>
            <div class="form-row"><label class="form-label" for="si-email">Email</label>
              <input id="si-email" class="text-input" type="email" autocomplete="username" inputmode="email" autocapitalize="off" spellcheck="false" required></div>
            <div class="form-row"><label class="form-label" for="si-pw">Password</label>
              <input id="si-pw" class="text-input" type="password" autocomplete="current-password" required></div>
            <p class="notice" id="si-error" hidden></p>
            <button class="btn primary block" type="submit" id="si-go">Sign in</button>
          </form>`;
        const form = document.getElementById("signin");
        form.addEventListener("submit", async (ev) => {
          ev.preventDefault();
          const btn = document.getElementById("si-go"), errEl = document.getElementById("si-error");
          const email = document.getElementById("si-email").value, pw = document.getElementById("si-pw").value;
          if (!email.trim() || !pw) { errEl.textContent = "Type your email and password"; errEl.hidden = false; return; }
          btn.disabled = true;
          btn.innerHTML = '<span class="spin"></span>Signing in';
          errEl.hidden = true;
          try {
            await signIn(email, pw);
            resolve();
          } catch (err) {
            errEl.textContent = err.message;
            errEl.hidden = false;
            btn.disabled = false;
            btn.textContent = "Sign in";
          }
        });
      });
    }

    /* New versions of the page: the worker looks for one at every load and whenever the page comes back. When
       a new one takes over, the page reloads once to run it, but never while he is typing in a sheet or the
       sign-in form (then it waits until that closes). Offline, the cached page keeps working. */
    let reloadWanted = false;
    function reloadForUpdate() {
      if (!reloadWanted || (hooks.typing && hooks.typing())) return;
      let last = 0;
      try { last = Number(sessionStorage.getItem(RELOADED_KEY) || 0); } catch (e) { /* private mode */ }
      if (Date.now() - last < 30000) return;             // reloaded for an update just now: never a loop
      reloadWanted = false;
      try { sessionStorage.setItem(RELOADED_KEY, String(Date.now())); } catch (e) { /* private mode */ }
      location.reload();
    }

    function registerWorker() {
      if (!("serviceWorker" in navigator)) return;
      if (location.protocol !== "https:" && location.hostname !== "localhost" && location.hostname !== "127.0.0.1") return;
      const sw = navigator.serviceWorker;
      let controlled = !!sw.controller;
      sw.addEventListener("controllerchange", () => {
        if (!controlled) { controlled = true; return; }  // first visit: the worker took over this same version
        reloadWanted = true;
        reloadForUpdate();
      });
      sw.register("sw.js").then((reg) => {
        const check = () => { reg.update().catch(() => { /* offline: the cached page goes on */ }); };
        check();
        document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") check(); });
      }).catch(() => {});
    }

    /* ----- what app.js calls (same names and answers as the Mac's /api) ----- */

    const err = (msg) => { const e = new Error(msg); e.kind = "user"; return e; };
    const today = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
    const view = () => { applyFiles(); return stateView(doc, catIds); };

    // which lessons have a file comes from the Mac (the row), not from the public catalog
    function applyFiles() {
      const f = fileIds(doc);
      for (const v of catalog.videos) v.file = f ? f.has(v.id) : true;
    }
    const entryOf = (id) => view().videos[id] || {};

    function rawEntry(id) {
      const e = doc.videos[id];
      return isObj(e) ? e : (doc.videos[id] = { status: null, date: null, item: null, updated: null });
    }
    function setLastItem(deck) {
      if (deck && (!doc.last_item || doc.last_item.deck !== deck)) doc.last_item = { deck, updated: later(doc.last_item && doc.last_item.updated) };
    }
    function video(id) {
      const v = catalog.videos.find((x) => x.id === id);
      if (v) return v;
      const o = doc.osmosis[id];
      if (isObj(o) && !o.removed) return { id, kind: "osmosis", title: o.title, tags: [] };
      throw err("Unknown video");
    }
    function itemOf(deck) {
      const it = catalog.items.find((i) => i.deck === deck);
      if (!it) throw err("Pick the item first");
      return it;
    }
    function tagsOf(v) {
      const e = doc.videos[v.id];
      return isObj(e) && Array.isArray(e.tags) ? e.tags : v.tags || [];
    }
    function countsOf(id) {
      const c = doc.counts[id];
      return Array.isArray(c) && c.length === 4 ? { total: c[0], suspended: c[1], new: c[2], studied_suspended: c[3] } : null;
    }
    function checkSendable(id) {
      const st = view();
      const e = st.videos[id] || {};
      if (st.open[id]) throw err("A request for this video is already waiting for the Mac");
      if (e.pending) throw err("An earlier Send of this video was interrupted: tap Undo to clean up first");
      if (e.applied) throw err("Already sent to " + String(e.applied.item || "").split("::").pop() + ". Undo first to send again.");
    }
    function macFresh() {
      return tsMs(doc.mac && doc.mac.seen) > 0 && Date.now() - tsMs(doc.mac.seen) < MAC_FRESH;
    }
    function queue(kind, id, item) {
      const rid = crypto.randomUUID ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
      const req = { id: rid, kind, video: id, item: item || null, at: requestAt(doc, id) };
      doc.requests[rid] = req;
      mine.add(rid);
      writeJSON(MINE_KEY, [...mine]);
      changed();
      return { queued: req, mac_ready: macFresh() && !!doc.mac.anki_open };
    }
    function timeAgo(iso) {
      const t = tsMs(iso);
      if (t < 0) return "never";
      const m = Math.round((Date.now() - t) / 60000);
      if (m < 1) return "just now";
      if (m < 60) return m + " min ago";
      const h = Math.round(m / 60);
      if (h < 24) return h + (h === 1 ? " hour ago" : " hours ago");
      const d = Math.round(h / 24);
      return d + (d === 1 ? " day ago" : " days ago");
    }

    const api = {
      online: true,

      async bootstrap() {
        registerWorker();
        if (!session) { await signInScreen(); reloadForUpdate(); }
        document.getElementById("view").innerHTML = '<p class="loading">Loading</p>';
        try {
          const r = await fetch("catalog.json", { cache: "no-cache" });
          catalog = await r.json();
          catIds = new Set(catalog.videos.map((v) => v.id));
        } catch (e) {
          throw err("The video list could not be loaded. Open the page once with a connection.");
        }
        startTimers();
        return { catalog, state: view(), status: api.statusNow(), local: false };
      },

      statusNow() {
        return { anki: macFresh() && !!(doc.mac && doc.mac.anki_open), index: { ready: true, status: "idle" }, online: true };
      },
      async state() { return view(); },
      async status() { return api.statusNow(); },

      async counts(ids) {
        const out = {};
        for (const id of ids || Object.keys(doc.counts)) { const c = countsOf(id); if (c) out[id] = c; }
        return { counts: out };
      },
      countsAt() { return doc.mac && doc.mac.counts_at; },

      async suggest(q) {
        if (!TAGS) {
          try { TAGS = decodeTags(await (await fetch("tags.json")).json()); } catch (e) { throw err("The tag list could not be loaded. Try again with a connection."); }
        }
        return { suggestions: suggest(q, TAGS) };
      },

      async mark(b) {
        video(b.id);
        if (![null, "watched", "rewatch"].includes(b.status || null)) throw err("status must be watched, rewatch or none");
        const e = rawEntry(b.id);
        e.status = b.status || null;
        e.updated = later(e.updated);
        if (e.status) {
          e.date = b.date || e.date || today();
          if (b.item) e.item = b.item;
          else if (!e.item) e.item = doc.last_item ? doc.last_item.deck : null;
          if (e.item) setLastItem(e.item);
        }
        changed();
        return entryOf(b.id);
      },

      async item(b) {
        video(b.id);
        if (b.item) itemOf(b.item);
        const e = rawEntry(b.id);
        e.item = b.item || null;
        e.updated = later(e.updated);
        setLastItem(e.item);
        changed();
        return entryOf(b.id);
      },

      async tags(b) {
        video(b.id);
        const e = rawEntry(b.id);
        if (b.tags == null) delete e.tags;
        else {
          if (!Array.isArray(b.tags) || b.tags.some((t) => typeof t !== "string" || !t.trim())) throw err("Tags must be a list of tag names");
          if (b.tags.length > 30) throw err("Too many tags (at most 30)");
          e.tags = [...new Set(b.tags.map((t) => t.trim()))];
        }
        e.updated = later(e.updated);
        changed();
        return entryOf(b.id);
      },

      async preview(b) {
        const v = video(b.id);
        const it = itemOf(b.item);
        if (!tagsOf(v).length) throw err("No AnKing tag is linked to this video yet: pick its tags first");
        checkSendable(b.id);
        const c = countsOf(b.id);
        const unsuspend = c ? Math.max(0, c.suspended - c.studied_suspended) : null;
        return {
          online: true, video: b.id, title: v.title, item: it.deck,
          deck_name: it.deck + "::" + (catalog.deck_prefix || "") + safeTitle(v.title),
          has_counts: !!c, counts_at: doc.mac && doc.mac.counts_at,
          unsuspend, kept_suspended: c ? c.studied_suspended : 0, new: c ? c.new : null,
          creates_deck: true, too_many: unsuspend != null && unsuspend > MAX_UNSUSPEND, max_unsuspend: MAX_UNSUSPEND,
        };
      },

      async apply(b) {
        const p = await api.preview(b);
        if (p.too_many) throw err("This would unsuspend " + p.unsuspend + " cards, more than the limit of " + MAX_UNSUSPEND + ". Pick narrower tags for this video.");
        return queue("send", b.id, p.item);
      },

      async undo(b) {
        const st = view();
        const e = st.videos[b.id] || {};
        if (st.open[b.id]) throw err("A request for this video is already waiting for the Mac");
        if (!e.applied && !e.pending) throw err("Nothing to undo");
        return queue("undo", b.id, null);
      },

      async addOsmosis(b) {
        const title = String(b.title || "").split(/\s+/).filter(Boolean).join(" ").slice(0, 200);
        if (!title) throw err("Type the Osmosis video's title");
        if (linkTitle(title)) throw err(NO_TITLE);
        const yt = b.youtube || null;
        if (yt !== null && !youtubeOk(yt)) throw err("Not a YouTube video id");
        const same = yt && Object.keys(view().osmosis).find((k) => view().osmosis[k].youtube === yt);
        if (same) return { id: same, existing: true };
        const tags = Array.isArray(b.tags) ? [...new Set(b.tags)].slice(0, 30) : [];
        const id = "o" + Array.from(crypto.getRandomValues(new Uint8Array(5)), (x) => x.toString(16).padStart(2, "0")).join("");
        const t = stamp();
        doc.osmosis[id] = { title, added: t, updated: t };
        if (yt) doc.osmosis[id].youtube = yt;
        doc.videos[id] = { status: null, date: null, item: null, tags, updated: t };
        changed();
        return { id };
      },

      /* The title of a YouTube video, asked of YouTube directly (oEmbed answers this page's origin). */
      async youtubeTitle(b) {
        if (!youtubeOk(b.id)) throw err("Not a YouTube video id");
        const ctl = new AbortController();
        const stop = setTimeout(() => ctl.abort(), 5000);
        try {
          const url = "https://www.youtube.com/oembed?url=" + encodeURIComponent("https://www.youtube.com/watch?v=" + b.id) + "&format=json";
          const r = await fetch(url, { signal: ctl.signal, credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store" });
          const d = r.ok ? await r.json() : null;
          if (!d || typeof d.title !== "string" || !d.title.trim()) throw new Error("no title");
          return { id: b.id, title: d.title.replace(/\s+/g, " ").trim().slice(0, 300),
            author: typeof d.author_name === "string" ? d.author_name.replace(/\s+/g, " ").trim().slice(0, 200) : "" };
        } catch (e) {
          throw err("Couldn't read the title, type it");
        } finally {
          clearTimeout(stop);
        }
      },

      async removeOsmosis(b) {
        const why = removeOsmosisError(doc, b.id, catIds);
        if (why) throw err(why);
        const o = doc.osmosis[b.id];
        doc.osmosis[b.id] = { removed: true, updated: later(o && o.updated) };
        delete doc.videos[b.id];
        changed();
        return { ok: true };
      },

      statusLine() {
        const m = doc.mac || {};
        if (state === "off") return { on: false, text: "Signed out" };
        if (!m.seen) return { on: false, text: "Waiting for the Mac" };
        if (!macFresh()) return { on: false, text: "Mac seen " + timeAgo(m.seen) };
        return { on: !!m.anki_open, text: m.anki_open ? "Mac on, Anki open" : "Mac on, Anki closed" };
      },

      waitingText() {
        return macFresh() && doc.mac.anki_open ? "Waiting for the Mac. It usually answers within a minute."
          : "Will be done when the Mac is awake with Anki open.";
      },

      info() {
        const m = doc.mac || {};
        const sync = state === "off" ? (lastError || "Signed out")
          : state === "offline" ? "Offline: changes are kept on this phone and sent when it is back online"
          : state === "error" ? "Sync problem: " + lastError
          : state === "syncing" ? "Syncing"
          : "Synced " + timeAgo(session && session.lastSync ? stamp(session.lastSync) : null);
        return {
          signed_in: !!session, email: session ? session.email : "", sync,
          mac: m.seen ? "Last seen " + timeAgo(m.seen) + (macFresh() ? (m.anki_open ? ", Anki open" : ", Anki closed") : "") : "Not seen yet",
          counts: m.counts_at ? "Card numbers as of " + timeAgo(m.counts_at) : "No card numbers yet",
          catalog: catalog.built,
        };
      },

      timeAgo,
      idle: () => reloadForUpdate(),                 // a sheet closed: a waiting update can reload now
      syncNow: () => schedule(0),
      signOut,
    };
    return api;
  }

  window.VTOnline = Object.assign({ backend }, pure);
})();
