/* Video Tracker front end. Plain JS, no build step. Served by the Mac (server.py), and by the online page
   (build_site.py), where online.js loads first and answers the same calls from the Supabase row. */
"use strict";

const S = {
  catalog: { videos: [], items: [] },
  state: { videos: {}, osmosis: {}, last_item: null },
  status: { anki: false, index: {} },
  local: false,               // page opened on the Mac itself
  counts: {},
  countsError: null,          // "anki_closed" | message
  filter: "all",
  query: "",
  showNoFile: {},             // per course
  sheets: [],                 // stack of {type, ...}
  busy: null,
  limit: 80,
};

const FILTERS = [
  ["all", "All"], ["not", "Not watched"], ["watched", "Watched"], ["rewatch", "To rewatch"], ["unsent", "Cards not sent"],
];

/* ---------- helpers ---------- */

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fold = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const fmtInt = (n) => (n == null ? "" : Number(n).toLocaleString("en-US"));
const todayISO = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };

function fmtDate(iso) {
  if (!iso) return "";
  const d = new Date(iso.length <= 10 ? iso + "T12:00:00" : iso);
  if (isNaN(d)) return iso;
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString("en-GB", sameYear ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" });
}

const ICON = {
  search: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
  chevR: '<svg class="chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>',
  chevL: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 6-6 6 6 6"/></svg>',
  x: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  play: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M7 5v14l12-7z"/></svg>',
  external: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6"/><path d="M20 4 10 14"/><path d="M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5"/></svg>',
  folder: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  plus: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
};

async function api(path, body) {
  const opt = body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
  let res;
  try {
    res = await fetch(path, opt);
  } catch (e) {
    const err = new Error("The Mac does not answer. Is it awake and on the same Wi-Fi?");
    err.kind = "offline";
    throw err;
  }
  let data = {};
  try { data = await res.json(); } catch (e) { /* empty */ }
  if (!res.ok) {
    const err = new Error(data.error || "Error " + res.status);
    err.kind = data.kind || "error";
    throw err;
  }
  return data;
}

let toastTimer;
function toast(msg, isError) {
  const t = $("#toast");
  t.textContent = msg;
  t.className = "toast show" + (isError ? " error" : "");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = "toast" + (isError ? " error" : ""); }, isError ? 5000 : 2600);
}

/* ---------- backend: the Mac's /api, or the online copy (online.js) ---------- */

const localBackend = {
  online: false,
  bootstrap: () => api("/api/bootstrap"),
  state: () => api("/api/state"),
  status: () => api("/api/status"),
  counts: (ids) => api("/api/counts" + (ids ? "?ids=" + encodeURIComponent(ids.join(",")) : "")),
  suggest: (q) => api("/api/suggest?q=" + encodeURIComponent(q)),
  mark: (b) => api("/api/mark", b),
  item: (b) => api("/api/item", b),
  tags: (b) => api("/api/tags", b),
  preview: (b) => api("/api/preview", b),
  apply: (b) => api("/api/apply", b),
  undo: (b) => api("/api/undo", b),
  addOsmosis: (b) => api("/api/osmosis", b),
  youtubeTitle: (b) => api("/api/youtube-title", b),
  repairLinks: () => api("/api/osmosis/repair", {}),
  removeOsmosis: (b) => api("/api/osmosis/remove", b),
  play: (b) => api("/api/play", b),
  refresh: () => api("/api/refresh", {}),
  phoneLink: () => api("/api/phone-link"),
};

const YT = window.VTYouTube || null;          // web/youtube.js: reading a pasted YouTube link
const backend = window.VTOnline ? window.VTOnline.backend({ render: onRemoteChange, toast, typing: unsavedTyping }) : localBackend;
const ONLINE = !!backend.online;

/* ---------- data ---------- */

function entry(id) { return S.state.videos[id] || {}; }

function allVideos() {
  const out = S.catalog.videos.slice();
  for (const [id, o] of Object.entries(S.state.osmosis || {})) {
    const youtube = YT && YT.validId(o.youtube) ? o.youtube : null;
    out.push({ id, kind: "osmosis", file: false, course: "Osmosis", chapter: "", section: "", title: o.title, tags: [], added: o.added, youtube });
  }
  return out;
}
let VIDEO_CACHE = null;
function videos() { return VIDEO_CACHE || (VIDEO_CACHE = allVideos()); }
function videoById(id) { return videos().find((v) => v.id === id); }
function tagsOf(v) { const e = entry(v.id); return Array.isArray(e.tags) ? e.tags : (v.tags || []); }
function openRequest(id) { return (S.state.open || {})[id] || null; }
function lastResult(id) { return (S.state.results || {})[id] || null; }
const timeOf = (iso) => { const t = Date.parse(iso || ""); return isNaN(t) ? 0 : t; };
const countOf = (x) => (typeof x === "number" ? x : (x || []).length);
function statusOf(id) { return entry(id).status || null; }
function itemByDeck(deck) { return S.catalog.items.find((i) => i.deck === deck); }
function itemLabel(deck) {
  const it = itemByDeck(deck);
  if (it) return it.number + ". " + it.title;
  return deck ? deck.split("::").pop() : "";
}

function matchesFilter(v) {
  const st = statusOf(v.id);
  switch (S.filter) {
    case "not": return !st;
    case "watched": return st === "watched";
    case "rewatch": return st === "rewatch";
    case "unsent": return (st === "watched" || st === "rewatch") && !entry(v.id).applied;
    default: return true;
  }
}

function matchesQuery(v, q) {
  if (!q) return true;
  const hay = fold([v.title, v.course, v.chapter, v.section].join(" "));
  return q.split(/\s+/).every((w) => hay.includes(w));
}

function courseGroups() {
  const by = new Map();
  for (const v of videos()) {
    if (v.kind === "osmosis") continue;
    if (!by.has(v.course)) by.set(v.course, { name: v.course, files: [], tagOnly: [] });
    (v.file ? by.get(v.course).files : by.get(v.course).tagOnly).push(v);
  }
  return [...by.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function tally(list) {
  let w = 0, r = 0;
  for (const v of list) { const s = statusOf(v.id); if (s === "watched") w++; else if (s === "rewatch") r++; }
  return { w, r, n: list.length };
}

function bar(t, thin) {
  const pct = (x) => (t.n ? (100 * x) / t.n : 0).toFixed(2) + "%";
  return `<div class="bar${thin ? " thin" : ""}" role="img" aria-label="${t.w} watched, ${t.r} to rewatch, of ${t.n}"><span class="w" style="width:${pct(t.w)}"></span><span class="r" style="width:${pct(t.r)}"></span></div>`;
}

/* ---------- routing ---------- */

function route() {
  const h = decodeURIComponent(location.hash.replace(/^#\/?/, ""));
  if (h.startsWith("course/")) return { name: "course", course: h.slice(7) };
  return { name: "home" };
}

window.addEventListener("hashchange", () => { S.limit = 80; renderView(); window.scrollTo(0, 0); });

/* ---------- rows ---------- */

function dotHTML(st) { return `<span class="dot${st ? " " + st : ""}" aria-hidden="true"></span>`; }

function metaHTML(v) {
  const e = entry(v.id);
  if (openRequest(v.id)) return `<span class="row-meta">Waiting for the Mac</span>`;
  if (e.pending) return `<span class="row-meta warn">Interrupted</span>`;
  if (e.applied) return `<span class="row-meta sent">Sent</span>`;
  const c = S.counts[v.id];
  if (!tagsOf(v).length) return `<span class="row-meta">No tag</span>`;
  if (c && c.total != null) return `<span class="row-meta">${fmtInt(c.total)} cards</span>`;
  return `<span class="row-meta"></span>`;
}

function rowHTML(v, opts = {}) {
  const st = statusOf(v.id);
  const label = st === "watched" ? "watched" : st === "rewatch" ? "to rewatch" : "not watched";
  let sub = opts.sub;
  if (sub === undefined) {
    const e = entry(v.id);
    if (opts.recent && e.date) sub = fmtDate(e.date) + (e.item ? " · " + itemLabel(e.item) : "");
    else sub = [v.course, v.chapter, v.section].filter(Boolean).join(" › ");
    if (!v.file && v.kind !== "osmosis") sub = (sub ? sub + " · " : "") + "no file on this Mac";
  }
  return `<button class="row" data-action="open" data-id="${esc(v.id)}">
    ${dotHTML(st)}<span class="visually-hidden">${label}</span>
    <span class="row-main"><span class="row-title">${esc(v.title)}</span>${sub ? `<span class="row-sub">${esc(sub)}</span>` : ""}</span>
    ${metaHTML(v)}
  </button>`;
}

function ankiLine() {
  if (ONLINE) {
    const l = backend.statusLine();
    return `<p class="anki-line${l.on ? " on" : ""}"><span class="state-dot"></span>${esc(l.text)}</p>`;
  }
  const st = S.status || {};
  if (!st.anki) return `<p class="anki-line"><span class="state-dot"></span>Anki is closed</p>`;
  const idx = st.index || {};
  if (idx.status === "building") {
    const [a, b] = idx.progress || [0, 0];
    return `<p class="anki-line on"><span class="state-dot"></span>Reading cards ${b ? Math.round((100 * a) / b) + "%" : ""}</p>`;
  }
  return `<p class="anki-line on"><span class="state-dot"></span>Anki open</p>`;
}

function countsNotice() {
  if (ONLINE) return "";
  if (S.countsError === "anki_closed" || !S.status.anki) return `<p class="notice">Anki is closed. Card numbers show again when it is open.</p>`;
  return "";
}

function searchHTML() {
  return `<div class="search"><div class="search-box">${ICON.search}
    <input id="q" type="search" placeholder="Search" autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="search" value="${esc(S.query)}" aria-label="Search videos">
    <button class="clear-q" data-action="clear-q" aria-label="Clear search" ${S.query ? "" : "hidden"}>${ICON.x}</button>
  </div></div>`;
}

function chipsHTML() {
  return `<div class="chips" role="toolbar" aria-label="Filter">${FILTERS.map(([k, l]) =>
    `<button class="chip" data-action="filter" data-filter="${k}" aria-pressed="${S.filter === k}">${l}</button>`).join("")}</div>`;
}

/* ---------- home ---------- */

function renderHome() {
  const files = videos().filter((v) => v.file);
  const t = tally(files);
  const unsent = videos().filter((v) => { const e = entry(v.id); return e.status === "watched" && !e.applied; }).length;
  $("#view").innerHTML = `
    <header class="top"><h1>Videos</h1>${ankiLine()}</header>
    <section class="overview">
      <p class="big"><span class="num">${fmtInt(t.w + t.r)}</span>of ${fmtInt(t.n)} Sketchy videos watched</p>
      ${bar(t)}
      <p class="sub">${fmtInt(t.r)} to rewatch · ${fmtInt(unsent)} watched with cards not sent</p>
      ${S.status.folder_read === false ? `<p class="notice">The Sketchy folder could not be read, so this is the list from the last time it could.</p>` : ""}
    </section>
    ${searchHTML()}
    ${chipsHTML()}
    <div id="body"></div>`;
  renderHomeBody();
}

function renderHomeBody() {
  const body = $("#body");
  if (!body) return;
  const q = fold(S.query.trim());
  if (q || S.filter !== "all") {
    const list = videos().filter((v) => matchesFilter(v) && matchesQuery(v, q) && (v.file || v.kind === "osmosis" || q));
    const shown = list.slice(0, S.limit);
    body.innerHTML = `${countsNotice()}
      <p class="section-note">${fmtInt(list.length)} ${list.length === 1 ? "video" : "videos"}</p>
      <div class="list">${shown.map((v) => rowHTML(v)).join("") || `<p class="empty">Nothing here</p>`}
      ${list.length > shown.length ? `<button class="more" data-action="more">Show more</button>` : ""}</div>`;
    return;
  }
  const recent = videos().filter((v) => entry(v.id).status && entry(v.id).updated)
    .sort((a, b) => timeOf(entry(b.id).updated) - timeOf(entry(a.id).updated)).slice(0, 5);
  const groups = courseGroups();
  const withFiles = groups.filter((g) => g.files.length);
  const tagOnly = groups.filter((g) => !g.files.length);
  const osm = videos().filter((v) => v.kind === "osmosis");
  body.innerHTML = `
    ${recent.length ? `<section class="section"><h2>Recently watched</h2><div class="list">${recent.map((v) => rowHTML(v, { recent: true })).join("")}</div></section>` : ""}
    <section class="section"><h2>Courses</h2><div class="list">${withFiles.map(courseRowHTML).join("")}</div></section>
    <section class="section"><h2>Osmosis</h2>
      ${osm.length ? `<div class="list">${osm.map((v) => rowHTML(v, { sub: entry(v.id).item ? itemLabel(entry(v.id).item) : (tagsOf(v).length ? tagsOf(v).length + (tagsOf(v).length > 1 ? " tags" : " tag") : "No tag yet") })).join("")}</div>` : `<p class="section-note">Videos you watch on Osmosis, typed by title.</p>`}
      <button class="btn secondary block add-btn" data-action="add-osmosis">${ICON.plus}Add Osmosis video</button>
    </section>
    ${tagOnly.length ? `<section class="section"><h2>Other Sketchy courses</h2><p class="section-note">In the AnKing deck, no video files on this Mac</p><div class="list">${tagOnly.map(courseRowHTML).join("")}</div></section>` : ""}
    ${ONLINE ? `<section class="section foot">
      <button class="btn secondary block" data-action="settings">Account and sync</button>
      <p class="section-note foot-note">Video list from the Mac, ${esc(fmtStamp(S.catalog.built))}.</p>
    </section>` : `<section class="section foot">
      <button class="btn secondary block" data-action="refresh" ${S.status.refreshing ? "disabled" : ""}>${S.status.refreshing ? '<span class="spin"></span>Reading the folder and Anki' : "Refresh from Anki"}</button>
      <p class="section-note foot-note">Rereads the Sketchy folder, the AnKing tags and the items. Last read ${esc(fmtStamp(S.catalog.built))}.</p>
      ${S.status.sync && S.status.sync.on ? `<p class="section-note foot-note">${esc(syncNote(S.status.sync))}</p>` : ""}
      ${S.local ? `<button class="btn quiet block" data-action="phone">Open on phone</button>` : ""}
    </section>`}`;
}

function syncNote(sy) {
  const parts = [];
  if (sy.state === "ok" && sy.last_ok) parts.push("Online page synced " + fmtStamp(sy.last_ok));
  else if (sy.state === "offline") parts.push("Online page: no connection, will sync when it is back");
  else if (sy.state === "bad_key") parts.push("Online page: this Mac's sync key is refused");
  else if (sy.state === "error") parts.push("Online page: sync problem, " + (sy.error || ""));
  else parts.push("Online page: syncing");
  if (sy.waiting) parts.push(sy.waiting + (sy.waiting > 1 ? " requests wait" : " request waits") + " for Anki");
  return parts.join(" · ") + ".";
}

function fmtStamp(iso) {
  if (!iso) return "never";
  const d = new Date(iso);
  if (isNaN(d)) return iso;
  return fmtDate(iso.slice(0, 10)) + ", " + d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}

async function refreshFromAnki() {
  try {
    const r = await backend.refresh();
    S.status.refreshing = true;
    renderHomeBody();
    if (!r.started) toast("Already refreshing");
    const wait = async () => {
      const st = await backend.status().catch(() => null);
      if (st && !st.refreshing) {
        const b = await backend.bootstrap();
        S.catalog = b.catalog; S.state = b.state; S.status = b.status; S.local = !!b.local; VIDEO_CACHE = null;
        S.counts = {};
        renderView();
        if (S.status.anki) { await loadCounts(); renderBody(); }
        toast("Refreshed");
        return;
      }
      setTimeout(wait, 1500);
    };
    setTimeout(wait, 1500);
  } catch (err) { toast(err.message, true); }
}

function courseRowHTML(g) {
  const list = g.files.length ? g.files : g.tagOnly;
  const t = tally(list);
  return `<a class="row course-row" href="#/course/${encodeURIComponent(g.name)}">
    <span class="row-main"><span class="course-line"><span class="course-name">${esc(g.name)}</span><span class="course-count">${fmtInt(t.w + t.r)} / ${fmtInt(t.n)}</span></span>${bar(t, true)}</span>
    ${ICON.chevR}</a>`;
}

/* ---------- course ---------- */

function renderCourse(name) {
  const g = courseGroups().find((x) => x.name === name);
  if (!g) { location.hash = "#/"; return; }
  const list = g.files.length ? g.files : g.tagOnly;
  const t = tally(list);
  $("#view").innerHTML = `
    <header class="top"><div class="top-left"><a class="back" href="#/">${ICON.chevL}Videos</a></div>${ankiLine()}</header>
    <div class="course-head"><h1>${esc(g.name)}</h1>
      <p class="big" style="margin-bottom:10px">${fmtInt(t.w + t.r)} of ${fmtInt(t.n)} watched${t.r ? " · " + fmtInt(t.r) + " to rewatch" : ""}</p>${bar(t)}</div>
    ${searchHTML()}
    ${chipsHTML()}
    ${g.files.length && g.tagOnly.length ? `<label class="toggle-line"><input type="checkbox" data-action="nofile" ${S.showNoFile[name] ? "checked" : ""}>Also show the ${fmtInt(g.tagOnly.length)} AnKing lessons with no file on this Mac</label>` : ""}
    <div id="body"></div>`;
  renderCourseBody(name);
}

function renderCourseBody(name) {
  const body = $("#body");
  const g = courseGroups().find((x) => x.name === name);
  if (!body || !g) return;
  const q = fold(S.query.trim());
  let list = g.files.length ? g.files.slice() : g.tagOnly.slice();
  if (g.files.length && S.showNoFile[name]) list = list.concat(g.tagOnly);
  list = list.filter((v) => matchesFilter(v) && matchesQuery(v, q));
  if (!list.length) { body.innerHTML = countsNotice() + `<div class="list"><p class="empty">Nothing here</p></div>`; return; }
  const chapters = new Map();
  for (const v of list) {
    const c = v.chapter || "Videos";
    if (!chapters.has(c)) chapters.set(c, []);
    chapters.get(c).push(v);
  }
  const openAll = !!q || S.filter !== "all" || chapters.size === 1;
  let html = countsNotice();
  for (const [chap, vs] of chapters) {
    const t = tally(vs);
    let inner = "", lastSec = null;
    for (const v of vs) {
      if (v.section !== lastSec) { if (v.section) inner += `<div class="section-label">${esc(v.section)}</div>`; lastSec = v.section; }
      inner += rowHTML(v, { sub: v.file ? "" : "no file on this Mac" });
    }
    html += `<details class="chapter" ${openAll ? "open" : ""}><summary>${ICON.chevR}<span>${esc(chap)}</span><span class="count">${t.w + t.r}/${t.n}</span></summary><div class="list">${inner}</div></details>`;
  }
  body.innerHTML = html;
}

/* ---------- view ---------- */

function renderView() {
  VIDEO_CACHE = null;
  const r = route();
  if (r.name === "course") renderCourse(r.course);
  else renderHome();
}

function renderBody() {
  VIDEO_CACHE = null;
  const r = route();
  if (r.name === "course") renderCourseBody(r.course);
  else renderHomeBody();
}

function refreshTop() {
  const line = $(".anki-line");
  if (line) line.outerHTML = ankiLine();
}

/* ---------- sheets ---------- */

function openSheet(sheet) {
  S.sheets.push(sheet);
  document.documentElement.classList.add("no-scroll");
  const i = S.sheets.length - 1;
  const layer = document.createElement("div");
  layer.className = "layer";
  layer.dataset.layer = String(i);
  layer.innerHTML = `<div class="backdrop" data-action="close"></div>
    <div class="sheet${sheet.type === "items" || sheet.type === "tags" ? " tall" : ""}" role="dialog" aria-modal="true" aria-labelledby="sheet-title-${i}">${sheetHTML(sheet, i)}</div>`;
  $("#sheets").appendChild(layer);
}

function closeSheet() {
  const layer = $("#sheets").lastElementChild;
  if (!layer || layer.classList.contains("closing")) return;
  layer.classList.add("closing");
  layer.querySelectorAll(".backdrop, .sheet").forEach((el) => el.classList.add("leaving"));
  S.sheets.pop();
  if (!S.sheets.length) document.documentElement.classList.remove("no-scroll");
  setTimeout(() => { layer.remove(); if (backend.idle) backend.idle(); }, 170);
}

function rerenderTopSheet() {
  const i = S.sheets.length - 1;
  if (i < 0) return;
  const el = document.querySelector(`#sheets .layer[data-layer="${i}"]:not(.closing) .sheet`);
  if (el) { const st = el.scrollTop; el.innerHTML = sheetHTML(S.sheets[i], i); el.scrollTop = st; }
}

function sheetHTML(sh, i) {
  if (sh.type === "video") return videoSheetHTML(sh, i);
  if (sh.type === "items") return itemsSheetHTML(sh, i);
  if (sh.type === "tags") return tagsSheetHTML(sh, i);
  if (sh.type === "phone") return phoneSheetHTML(sh, i);
  if (sh.type === "settings") return settingsSheetHTML(sh, i);
  return "";
}

/* account and sync (online page only) */

function settingsSheetHTML(sh, i) {
  const n = backend.info();
  return `<div class="grabber"></div>
    <div class="sheet-head"><div><h2 id="sheet-title-${i}">Account and sync</h2><p class="crumbs">${esc(n.email)}</p></div>
      <button class="icon-btn" data-action="close" aria-label="Close">${ICON.x}</button></div>
    <div class="panel"><ul>
      <li><span>${esc(n.sync)}</span></li>
      <li><span>Mac: ${esc(n.mac)}</span></li>
      <li><span>${esc(n.counts)}</span></li>
    </ul><p class="panel-text">Send and Undo tapped here are done by the Mac when it is awake with Anki open.</p>
      ${n.signed_in ? `<button class="btn secondary block" data-action="sync-now">Sync now</button>` : ""}</div>
    ${n.signed_in ? `<button class="btn danger block" data-action="sign-out">Sign out</button>`
      : `<button class="btn primary block" data-action="sign-in-again">Sign in again</button>`}`;
}

/* open on phone (Mac only) */

function phoneSheetHTML(sh, i) {
  const links = sh.links || [];
  const body = sh.error ? `<p class="notice">${esc(sh.error)}</p>`
    : !sh.links ? `<p class="notice">Loading</p>`
    : !links.length ? `<p class="notice">This Mac has no Wi-Fi address right now.</p>`
    : links.map((l, n) => `<div class="link-box"><p class="link-text" id="phone-link-${n}">${esc(l)}</p>
        <div class="panel-actions"><button class="btn secondary" data-action="copy-link" data-link="${esc(l)}">Copy</button>
        ${navigator.share ? `<button class="btn secondary" data-action="share-link" data-link="${esc(l)}">Share</button>` : ""}</div></div>`).join("");
  return `<div class="grabber"></div>
    <div class="sheet-head"><div><h2 id="sheet-title-${i}">Open on phone</h2><p class="crumbs">Open this link once on the phone, on the same Wi-Fi. It holds the key that lets the phone in, so keep it to yourself.</p></div>
      <button class="icon-btn" data-action="close" aria-label="Close">${ICON.x}</button></div>
    ${body}
    ${links.length > 1 ? `<p class="section-note">The second link uses the Mac's name, in case its address changes.</p>` : ""}`;
}

/* video sheet */

function videoSheetHTML(sh, i) {
  const v = videoById(sh.id);
  if (!v) return "";
  const e = entry(v.id);
  const st = e.status || null;
  const crumbs = [v.course, v.chapter, v.section].filter(Boolean).join(" › ");
  const seg = [[null, "Not watched", ""], ["watched", "Watched", "watched"], ["rewatch", "To rewatch", "rewatch"]].map(([k, l, cls]) =>
    `<button role="radio" aria-checked="${st === k}" data-action="status" data-status="${k || ""}">${dotHTML(cls)}${l}</button>`).join("");
  const itemDeck = sh.item || e.item || S.state.last_item || "";
  const tags = tagsOf(v);
  const c = S.counts[v.id];
  let cards;
  if (!tags.length) cards = "";
  else if (ONLINE && !c) cards = `<p class="notice">No card numbers yet. They come from the Mac when Anki is open.</p>`;
  else if (!ONLINE && (!S.status.anki || S.countsError === "anki_closed")) cards = `<p class="notice">Anki is closed</p>`;
  else if (!c) cards = `<p class="notice">Counting cards</p>`;
  else cards = `<div class="nums">
      <div class="num-cell"><b>${fmtInt(c.total)}</b><span>cards</span></div>
      <div class="num-cell"><b>${fmtInt(c.suspended)}</b><span>suspended</span></div>
      <div class="num-cell"><b>${fmtInt(c.new)}</b><span>new</span></div></div>
      ${c.studied_suspended && !e.applied ? `<p class="tagline">${fmtInt(c.studied_suspended)} suspended ${c.studied_suspended === 1 ? "card was" : "cards were"} already studied: ${c.studied_suspended === 1 ? "it stays" : "they stay"} suspended when you send.</p>` : ""}
      ${ONLINE ? `<p class="tagline">Numbers from the Mac, ${esc(backend.timeAgo(backend.countsAt()))}${e.tags && timeOf(e.updated) > timeOf(backend.countsAt()) ? ", before your last tag change" : ""}.</p>` : ""}`;
  const tagNames = tags.map((t) => t.split("::").pop().replace(/^\d+_/, "").replace(/_/g, " "));
  // no tag yet: the next step is picking them, from suggestions already searched with its title
  const tagline = !tags.length ? `<button class="btn primary block" data-action="edit-tags">${ICON.search}Pick the matching tags</button>`
    : `<p class="tagline">${tags.length ? (tags.length > 1 ? "Tags: " : "Tag: ") + `<span class="tagname">${esc(tagNames.join(" + "))}</span>` + (e.tags ? " (picked by you)" : v.how === "fuzzy" ? " (close match)" : "") + " · " : ""}<button class="link" data-action="edit-tags">${tags.length ? "Change" : "Pick tags"}</button></p>`;

  let panel = "";
  const req = openRequest(v.id);
  const res = lastResult(v.id);
  if (req) {
    panel = `<div class="panel"><h3>${req.kind === "send" ? "Send to " + esc(itemLabel(req.item)) : "Undo"}: waiting for the Mac</h3>
      <p class="panel-text">${esc(backend.waitingText())}</p></div>`;
  } else if (e.pending) {
    panel = `<div class="panel warn"><h3>Interrupted, tap Undo to clean up</h3>
      <p class="panel-text">A Send to ${esc(itemLabel(e.pending.item))} stopped half-way. Undo deletes its deck if it was made and suspends again the cards it unsuspended.</p>
      <button class="btn danger block" data-action="undo" ${S.busy ? "disabled" : ""}>${S.busy === "undo" ? '<span class="spin"></span>' : ""}Undo</button></div>`;
  } else if (e.applied) {
    const a = e.applied;
    panel = `<div class="panel sent"><h3>Sent ${esc(fmtDate(a.date))} to ${esc(itemLabel(a.item))}</h3><ul>
      ${a.deck_name ? `<li><span>Deck <span class="deckname">${esc(a.deck_name.split("::").pop())}</span></span></li><li><b>${fmtInt(a.card_count)}</b><span>cards in the deck</span></li>` : `<li><span>No new cards were left, so no deck was made</span></li>`}
      <li><b>${fmtInt(countOf(a.unsuspended))}</b><span>cards unsuspended</span></li>
      ${a.kept_suspended ? `<li><b>${fmtInt(a.kept_suspended)}</b><span>already studied, left suspended</span></li>` : ""}</ul>
      <button class="btn danger block" data-action="undo" ${S.busy ? "disabled" : ""}>${S.busy === "undo" ? '<span class="spin"></span>' : ""}Undo</button></div>`;
  } else if (sh.preview && sh.preview.online) {
    const p = sh.preview;
    if (p.too_many) {
      panel = `<div class="panel warn"><h3>Too many cards</h3>
        <p class="panel-text">This would unsuspend ${fmtInt(p.unsuspend)} cards, more than the limit of ${fmtInt(p.max_unsuspend)}. The tag is probably too broad: pick narrower tags for this video.</p>
        <button class="btn secondary block" data-action="cancel-preview">Close</button></div>`;
    } else panel = `<div class="panel"><h3>Send to ${esc(itemLabel(p.item))}</h3><ul>
      ${p.has_counts ? `<li><b>${fmtInt(p.unsuspend)}</b><span>new ${p.unsuspend === 1 ? "card" : "cards"} to unsuspend</span></li>
        ${p.kept_suspended ? `<li><b>${fmtInt(p.kept_suspended)}</b><span>already studied stay suspended</span></li>` : ""}`
        : `<li><span>No card numbers yet: the Mac counts them when it sends</span></li>`}
      <li><span>New and learning cards go in the filtered deck <span class="deckname">${esc(p.deck_name.split("::").pop())}</span> inside the item</span></li>
      </ul><p class="panel-text">${p.has_counts ? "Numbers from the Mac, " + esc(backend.timeAgo(p.counts_at)) + ". " : ""}The Mac checks everything again before it changes anything. ${esc(backend.waitingText().replace(/^Waiting for the Mac. /, ""))}</p>
      <div class="panel-actions">
      <button class="btn secondary" data-action="cancel-preview">Cancel</button>
      <button class="btn primary" data-action="apply" ${S.busy ? "disabled" : ""}>Send</button></div></div>`;
  } else if (sh.preview) {
    const p = sh.preview;
    if (p.too_many) {
      panel = `<div class="panel warn"><h3>Too many cards</h3>
        <p class="panel-text">This would unsuspend ${fmtInt(p.unsuspend)} cards, more than the limit of ${fmtInt(p.max_unsuspend)}. The tag is probably too broad: pick narrower tags for this video.</p>
        <button class="btn secondary block" data-action="cancel-preview">Close</button></div>`;
    } else panel = `<div class="panel"><h3>Send to ${esc(itemLabel(p.item))}</h3><ul>
      <li><b>${fmtInt(p.unsuspend)}</b><span>new ${p.unsuspend === 1 ? "card" : "cards"} will be unsuspended</span></li>
      ${p.kept_suspended ? `<li><b>${fmtInt(p.kept_suspended)}</b><span>already studied stay suspended</span></li>` : ""}
      ${p.creates_deck ? `<li><b>${fmtInt(p.deck_cards)}</b><span>new or learning cards go in the filtered deck <span class="deckname">${esc(p.deck_name.split("::").pop())}</span> inside the item</span></li>`
        : `<li><span>No new cards left, so no deck will be made</span></li>`}
      ${p.in_other_filtered ? `<li><b>${fmtInt(p.in_other_filtered)}</b><span>already in another filtered deck, they stay there</span></li>` : ""}
      ${p.buried ? `<li><b>${fmtInt(p.buried)}</b><span>buried, left out of the deck</span></li>` : ""}
      </ul><div class="panel-actions">
      <button class="btn secondary" data-action="cancel-preview">Cancel</button>
      <button class="btn primary" data-action="apply" ${S.busy ? "disabled" : ""}>${S.busy === "apply" ? '<span class="spin"></span>' : ""}${p.creates_deck ? "Send" : "Unsuspend"}</button></div></div>`;
  }
  if (res && Date.now() - timeOf(res.at) < 3 * 86400000 && !req && (!res.ok || !(e.applied && res.kind === "send"))) {
    panel += `<p class="tagline${res.ok ? "" : " warn-text"}">From the Mac, ${esc(backend.timeAgo(res.at))}: ${esc(res.message)}</p>`;
  }
  const canSend = !e.applied && !e.pending && !sh.preview && !req && tags.length;
  const playBtn = ONLINE ? "" : v.file ? `<button class="btn secondary block" data-action="play">${v.ext === "mkv" ? ICON.folder + "Show in Finder on the Mac" : ICON.play + "Play on the Mac"}</button>` : "";
  const ytBtn = v.youtube ? `<a class="btn secondary block" href="${esc(YT.watchUrl(v.youtube))}" target="_blank" rel="noopener noreferrer">${ICON.external}Open on YouTube</a>` : "";
  const removeBtn = v.kind === "osmosis" && !e.applied && !e.pending && !req && !sh.preview ? `<button class="btn quiet" data-action="remove-osmosis">Remove this Osmosis video</button>` : "";
  return `<div class="grabber"></div>
    <div class="sheet-head"><div><h2 id="sheet-title-${i}">${esc(v.title)}</h2>${crumbs ? `<p class="crumbs">${esc(crumbs)}${!v.file && v.kind !== "osmosis" ? " · no file on this Mac" : ""}</p>` : ""}</div>
      <button class="icon-btn" data-action="close" aria-label="Close">${ICON.x}</button></div>
    <div class="seg" role="radiogroup" aria-label="Status">${seg}</div>
    <div class="fields">
      <div class="field"><label for="d-${i}">Date</label><input id="d-${i}" type="date" data-action="date" value="${esc(e.date || (st ? "" : ""))}" max="${todayISO()}" ${st ? "" : 'placeholder=""'}></div>
      <div class="field"><span class="label">Item</span><button class="picker-btn ${itemDeck ? "" : "placeholder"}" data-action="pick-item"><span>${itemDeck ? esc(itemLabel(itemDeck)) : "Pick an item"}</span>${ICON.chevR}</button></div>
    </div>
    <div class="cards-block">${cards}${tagline}</div>
    ${panel}
    <div class="actions">
      ${canSend ? `<button class="btn primary block" data-action="preview" ${S.busy ? "disabled" : ""}>${S.busy === "preview" ? '<span class="spin"></span>' : ""}Send cards to item</button>` : ""}
      ${playBtn}${ytBtn}${removeBtn}
    </div>`;
}

/* item picker */

function itemsSheetHTML(sh, i) {
  const q = fold((sh.q || "").trim());
  const words = q.split(/\s+/).filter(Boolean);
  const list = S.catalog.items.filter((it) => {
    if (!words.length) return true;
    const hay = fold(it.number + ". " + it.title + " " + it.subject);
    return words.every((w) => (/^\d+$/.test(w) ? String(it.number).startsWith(w) : hay.includes(w)));
  });
  return `<div class="grabber"></div>
    <div class="sheet-head"><div><h2 id="sheet-title-${i}">Item</h2><p class="crumbs">The EDN item you watched it for</p></div>
      <button class="icon-btn" data-action="close" aria-label="Close">${ICON.x}</button></div>
    <div class="search-box">${ICON.search}<input id="item-q" type="search" placeholder="151 or méning" value="${esc(sh.q || "")}" autocomplete="off" autocorrect="off" spellcheck="false" aria-label="Search items"></div>
    <div class="list picker-list" role="listbox">${list.map((it) => `<button class="pick-row" role="option" aria-selected="${sh.current === it.deck}" data-action="choose-item" data-deck="${esc(it.deck)}">
      <span class="num">${it.number}</span><span class="txt"><span class="t">${esc(it.title)}</span><span class="s">${esc(it.subject)}</span></span></button>`).join("") || `<p class="empty">No item matches</p>`}</div>`;
}

/* tag picker (Osmosis add, or change tags of a video) */

function tagsSheetHTML(sh, i) {
  const rows = (sh.suggestions || []).map((s) => {
    const on = sh.selected.includes(s.tag);
    return `<label class="pick-row"><input type="checkbox" data-action="toggle-tag" data-tag="${esc(s.tag)}" ${on ? "checked" : ""}>
      <span class="txt"><span class="t">${esc(s.leaf)}</span><span class="s">${esc(s.source)}${s.path ? " › " + esc(s.path) : ""}</span></span>
      <span class="cnt">${s.cards == null ? "" : fmtInt(s.cards) + " cards"}</span></label>`;
  }).join("");
  const extra = sh.selected.filter((t) => !(sh.suggestions || []).some((s) => s.tag === t));
  const extraRows = extra.map((t) => `<label class="pick-row"><input type="checkbox" data-action="toggle-tag" data-tag="${esc(t)}" checked>
      <span class="txt"><span class="t">${esc(t.split("::").pop().replace(/^\d+_/, "").replace(/_/g, " "))}</span><span class="s">${esc(t.split("::")[1] || "")}</span></span></label>`).join("");
  const isNew = sh.mode === "osmosis-new";
  const yt = isNew ? sh.yt : null;
  let ytNote = "";
  if (isNew && sh.linkError) ytNote = `<p class="field-note warn-text">${esc(sh.linkError)}</p>`;
  else if (yt && yt.loading) ytNote = `<p class="field-note"><span class="spin"></span>Reading the title from YouTube</p>`;
  else if (yt && yt.failed) ytNote = `<p class="field-note warn-text">Couldn't read the title, type it. <button class="link-btn" data-action="drop-link">Remove the link</button></p>`;
  else if (yt) ytNote = `<p class="field-note">${esc(yt.title)}${yt.author ? " · " + esc(yt.author) : ""} <button class="link-btn" data-action="drop-link">Remove the link</button></p>`;
  return `<div class="grabber"></div>
    <div class="sheet-head"><div><h2 id="sheet-title-${i}">${isNew ? "Add Osmosis video" : "AnKing tags"}</h2><p class="crumbs">${isNew ? "Paste its YouTube link, or type the title" : esc(sh.title)}</p></div>
      <button class="icon-btn" data-action="close" aria-label="Close">${ICON.x}</button></div>
    <div class="form-row"><label class="form-label" for="tag-q">${isNew ? "Title or YouTube link" : "Search tags"}</label>
      <input id="tag-q" class="text-input" type="text" value="${esc(sh.q || "")}" autocomplete="off" autocapitalize="off" enterkeyhint="search" placeholder="${isNew ? "Title or YouTube link" : "Words of the lesson"}">${ytNote}</div>
    <button class="btn secondary block" data-action="find-tags" ${sh.loading ? "disabled" : ""}>${sh.loading ? '<span class="spin"></span>' : ICON.search}Find matching tags</button>
    ${sh.searched ? `<p class="section-note" style="margin-top:16px">${(sh.suggestions || []).length ? "Tick the tags whose cards belong to this video" : "No tag matches these words. Try other words."}</p>` : ""}
    ${(rows || extraRows) ? `<div class="list picker-list">${extraRows}${rows}</div>` : ""}
    <div class="sheet-foot">
      <button class="btn secondary" data-action="close">Cancel</button>
      <button class="btn primary" data-action="save-tags" ${isNew && (!(sh.q || "").trim() || sh.saving) ? "disabled" : ""}>${sh.saving ? '<span class="spin"></span>' : ""}${isNew ? "Add" : "Save"}${sh.selected.length ? " · " + sh.selected.length + (sh.selected.length > 1 ? " tags" : " tag") : ""}</button>
    </div>`;
}

/* ---------- actions ---------- */

async function loadCounts(ids) {
  try {
    const r = await backend.counts(ids);
    Object.assign(S.counts, r.counts);
    S.countsError = null;
    if (r.index) S.status.index = r.index;
    if (!ONLINE) S.status.anki = true;
  } catch (e) {
    S.countsError = e.kind === "anki_closed" ? "anki_closed" : e.message;
    if (e.kind === "anki_closed") S.status.anki = false;
  }
}

async function refreshStatus() {
  try {
    const st = await backend.status();
    if (st.state_rev !== undefined && S.stateRev !== undefined && st.state_rev !== S.stateRev) {
      // changed elsewhere (the online page, through sync): show it
      S.state = await backend.state(); VIDEO_CACHE = null;
      renderFresh();
      const top = S.sheets[S.sheets.length - 1];
      if (top && top.type === "video" && !sheetHasFocus()) rerenderTopSheet();
    }
    S.stateRev = st.state_rev;
    const wasReady = S.status.index && S.status.index.ready;
    const wasAnki = S.status.anki;
    S.status = st;
    refreshTop();
    if ((st.anki && !wasAnki) || (st.index.ready && !wasReady)) {
      await loadCounts();
      renderBody();
      rerenderTopSheet();
    }
  } catch (e) { /* the Mac may be asleep */ }
}

function setEntry(id, e) { S.state.videos[id] = e; VIDEO_CACHE = null; }

async function setStatus(id, status) {
  const sh = S.sheets[S.sheets.length - 1];
  try {
    const body = { id, status: status || null };
    if (status) { const it = sh.item || entry(id).item || S.state.last_item; if (it) body.item = it; }
    const e = await backend.mark(body);
    setEntry(id, e);
    if (e.item) S.state.last_item = e.item;
    rerenderTopSheet();
    renderView();
  } catch (err) { toast(err.message, true); }
}

async function setDate(id, date) {
  const st = statusOf(id) || "watched";
  try {
    const e = await backend.mark({ id, status: st, date });
    setEntry(id, e);
    rerenderTopSheet();
    renderBody();
  } catch (err) { toast(err.message, true); }
}

async function chooseItem(deck) {
  closeSheet();
  const sh = S.sheets[S.sheets.length - 1];
  if (!sh) return;
  if (sh.type === "video") {
    sh.item = deck;
    sh.preview = null;
    try {
      const e = await backend.item({ id: sh.id, item: deck });
      setEntry(sh.id, e);
      S.state.last_item = deck;
    } catch (err) { toast(err.message, true); }
  }
  rerenderTopSheet(); renderBody();
}

async function preview(sh) {
  const deck = sh.item || entry(sh.id).item || S.state.last_item;
  if (!deck) { openSheet({ type: "items", q: "", current: null }); toast("Pick the item first"); return; }
  S.busy = "preview"; rerenderTopSheet();
  try {
    sh.preview = await backend.preview({ id: sh.id, item: deck });
  } catch (err) { toast(err.message, true); }
  S.busy = null; rerenderTopSheet();
}

async function apply(sh) {
  S.busy = "apply"; rerenderTopSheet();
  if (ONLINE) {
    try {
      const r = await backend.apply({ id: sh.id, item: sh.preview.item });
      sh.preview = null;
      S.state = await backend.state(); VIDEO_CACHE = null;
      toast(r.mac_ready ? "Sent to the Mac" : "Saved. The Mac does it when it is awake with Anki open");
    } catch (err) { toast(err.message, true); sh.preview = null; }
    S.busy = null; rerenderTopSheet(); renderView();
    return;
  }
  try {
    const r = await backend.apply({ id: sh.id, item: sh.preview.item });
    const e = entry(sh.id);
    setEntry(sh.id, Object.assign({}, e, { applied: r.record, item: r.record.item, status: e.status || "watched", date: e.date || r.record.date }));
    S.state.last_item = r.record.item;
    sh.preview = null;
    toast(r.record.deck_name ? "Cards sent to the item" : "Cards unsuspended, no new card left for a deck");
    await loadCounts([sh.id]);
    const fresh = await backend.state(); S.state = fresh; VIDEO_CACHE = null;
  } catch (err) {
    toast(err.message, true);
    sh.preview = null;
    try { S.state = await backend.state(); VIDEO_CACHE = null; } catch (e2) { /* keep */ }
  }
  S.busy = null; rerenderTopSheet(); renderView();
}

async function undo(sh) {
  if (!confirm("Delete the filtered deck and suspend again the cards it unsuspended that are still new?")) return;
  S.busy = "undo"; rerenderTopSheet();
  if (ONLINE) {
    try {
      const r = await backend.undo({ id: sh.id });
      S.state = await backend.state(); VIDEO_CACHE = null;
      toast(r.mac_ready ? "Undo sent to the Mac" : "Saved. The Mac does it when it is awake with Anki open");
    } catch (err) { toast(err.message, true); }
    S.busy = null; rerenderTopSheet(); renderView();
    return;
  }
  try {
    const d = await backend.undo({ id: sh.id });
    const fresh = await backend.state(); S.state = fresh; VIDEO_CACHE = null;
    toast(`Undone: ${d.resuspended.length} cards suspended again` + (d.kept_studied ? `, ${d.kept_studied} already studied stay` : "") + (d.kept_other_video ? `, ${d.kept_other_video} kept for another sent video` : ""));
    await loadCounts([sh.id]);
  } catch (err) { toast(err.message, true); }
  S.busy = null; rerenderTopSheet(); renderView();
}

/* A YouTube link pasted in the Add Osmosis field: its title (cleaned into the topic) replaces the link, the
   video id is kept with the entry, and the tag suggestions run on the topic. The same video twice opens the
   one already there. */
function existingYouTube(id) {
  const hit = Object.entries(S.state.osmosis || {}).find(([, o]) => o && o.youtube === id);
  return hit ? hit[0] : null;
}

function focusTitle() {
  const el = $("#tag-q");
  if (el) { el.focus(); const n = el.value.length; try { el.setSelectionRange(n, n); } catch (e) { /* not a text field */ } }
}

/* true once the title is in the field; false when it could not be read (the note says so) or the sheet moved on */
function readYouTube(sh, id, saving) {
  const known = existingYouTube(id);
  if (known) {
    closeSheet();
    openSheet({ type: "video", id: known });
    toast("Already in your list");
    return Promise.resolve(false);
  }
  sh.linkError = "";
  sh.yt = { id, loading: true };
  rerenderTopSheet();
  sh.ytWait = (async () => {
    let info = null;
    try { info = await backend.youtubeTitle({ id }); } catch (e) { info = null; }
    if (!sh.yt || sh.yt.id !== id || S.sheets[S.sheets.length - 1] !== sh) return false;     // changed meanwhile
    if (info && info.title) {
      sh.yt = { id, title: info.title, author: info.author || "" };
      sh.q = YT.cleanTitle(info.title);
      rerenderTopSheet();
      if (!saving && !sh.saving) { focusTitle(); findTags(sh); }
      return true;
    }
    sh.yt = { id, failed: true };
    sh.q = "";
    rerenderTopSheet();
    focusTitle();
    return false;
  })();
  return sh.ytWait;
}

/* true when the field held a link (read, or refused with a note) */
function handleLink(sh) {
  const q = (sh.q || "").trim();
  if (sh.mode !== "osmosis-new" || !YT || !YT.looksLikeLink(q)) {
    if (sh.linkError) { sh.linkError = ""; rerenderTopSheet(); focusTitle(); }
    return false;
  }
  const id = YT.videoId(q);
  if (!id) {
    if (sh.linkError !== "Not a YouTube video link") { sh.linkError = "Not a YouTube video link"; rerenderTopSheet(); focusTitle(); }
    return true;
  }
  if (!(sh.yt && sh.yt.id === id && sh.yt.loading)) readYouTube(sh, id);
  return true;
}

async function findTags(sh) {
  if (handleLink(sh)) return;
  const q = (sh.q || "").trim();
  if (!q) return;
  sh.loading = true; rerenderTopSheet();
  try {
    const r = await backend.suggest(q);
    sh.suggestions = r.suggestions; sh.searched = true;
  } catch (err) { toast(err.message, true); }
  sh.loading = false; rerenderTopSheet();
}

/* Add with a link still in the field (its title not read yet, or still being read): the title is read first.
   A link is never saved as the title: if YouTube does not answer, the sheet stays open and says so. */
async function titleForSave(sh) {
  const q = (sh.q || "").trim();
  if (!YT || !YT.looksLikeLink(q)) return q;
  const id = YT.videoId(q);
  if (!id) { handleLink(sh); return ""; }                       // not a YouTube link: the note says so
  sh.saving = true;
  rerenderTopSheet();
  const ok = await (sh.yt && sh.yt.id === id && sh.yt.loading && sh.ytWait ? sh.ytWait : readYouTube(sh, id, true));
  sh.saving = false;
  if (S.sheets[S.sheets.length - 1] !== sh) return "";          // closed, or the video was already there
  rerenderTopSheet();
  const title = (sh.q || "").trim();
  if (!ok || !title || YT.looksLikeLink(title)) { focusTitle(); return ""; }
  return title;
}

async function saveTags(sh) {
  try {
    if (sh.mode === "osmosis-new") {
      if (sh.saving) return;
      const title = await titleForSave(sh);
      if (!title) return;
      const body = { title, tags: sh.selected };
      if (sh.yt && sh.yt.id) body.youtube = sh.yt.id;
      const r = await backend.addOsmosis(body);
      S.state = await backend.state(); VIDEO_CACHE = null;
      closeSheet();
      renderView();
      await loadCounts([r.id]);
      openSheet({ type: "video", id: r.id });
      if (r.existing) toast("Already in your list");
    } else {
      const e = await backend.tags({ id: sh.id, tags: sh.selected });
      setEntry(sh.id, e);
      closeSheet();
      rerenderTopSheet();
      await loadCounts([sh.id]);
      rerenderTopSheet(); renderBody();
    }
  } catch (err) { toast(err.message, true); }
}

document.addEventListener("click", async (ev) => {
  const el = ev.target.closest("[data-action]");
  if (!el) return;
  const a = el.dataset.action;
  const sh = S.sheets[S.sheets.length - 1];
  if (el.tagName === "INPUT" && a !== "toggle-tag") return;     // inputs handle their own events
  switch (a) {
    case "open": openSheet({ type: "video", id: el.dataset.id }); if (S.status.anki && !S.counts[el.dataset.id]) { loadCounts([el.dataset.id]).then(rerenderTopSheet); } break;
    case "close": closeSheet(); break;
    case "filter": S.filter = el.dataset.filter; S.limit = 80; document.querySelectorAll(".chip").forEach((c) => c.setAttribute("aria-pressed", String(c.dataset.filter === S.filter))); renderBody(); break;
    case "clear-q": S.query = ""; const q = $("#q"); if (q) { q.value = ""; q.focus(); } el.hidden = true; renderBody(); break;
    case "more": S.limit += 120; renderBody(); break;
    case "status": setStatus(sh.id, el.dataset.status || null); break;
    case "pick-item": openSheet({ type: "items", q: "", current: sh.item || entry(sh.id).item || S.state.last_item }); setTimeout(() => { const i = $("#item-q"); if (i && matchMedia("(hover: hover)").matches) i.focus(); }, 50); break;
    case "choose-item": chooseItem(el.dataset.deck); break;
    case "preview": preview(sh); break;
    case "cancel-preview": sh.preview = null; rerenderTopSheet(); break;
    case "apply": apply(sh); break;
    case "undo": undo(sh); break;
    case "play":
      try { const r = await backend.play({ id: sh.id }); toast(r.revealed ? "Shown in Finder on the Mac" : "Playing on the Mac"); } catch (err) { toast(err.message, true); }
      break;
    case "edit-tags": {
      const v = videoById(sh.id);
      const q = YT && YT.looksLikeLink(v.title) ? "" : v.title.replace(/\[[^\]]*\]/g, "").trim();
      const t = { type: "tags", mode: "video", id: v.id, title: v.title, q, selected: tagsOf(v).slice(), suggestions: [], searched: false };
      openSheet(t);
      findTags(t);
      break;
    }
    case "refresh": refreshFromAnki(); break;
    case "phone": {
      const p = { type: "phone" };
      openSheet(p);
      backend.phoneLink().then((r) => { p.links = r.links; }).catch((err) => { p.error = err.message; }).then(rerenderTopSheet);
      break;
    }
    case "copy-link":
      try { await navigator.clipboard.writeText(el.dataset.link); toast("Link copied"); }
      catch (err) { const t = el.closest(".link-box").querySelector(".link-text"); const r = document.createRange(); r.selectNodeContents(t); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); toast("Selected: press Cmd-C"); }
      break;
    case "share-link":
      try { await navigator.share({ url: el.dataset.link, title: "Video Tracker" }); } catch (err) { /* cancelled */ }
      break;
    case "add-osmosis": openSheet({ type: "tags", mode: "osmosis-new", q: "", selected: [], suggestions: [], searched: false }); setTimeout(() => { const i = $("#tag-q"); if (i) i.focus(); }, 60); break;
    case "find-tags": findTags(sh); break;
    case "drop-link": sh.yt = null; sh.linkError = ""; rerenderTopSheet(); focusTitle(); break;
    case "toggle-tag": {
      const tag = el.dataset.tag;
      sh.selected = el.checked ? [...new Set(sh.selected.concat(tag))] : sh.selected.filter((x) => x !== tag);
      const btn = document.querySelector(`#sheets .layer:last-child [data-action="save-tags"]`);
      if (btn) btn.textContent = (sh.mode === "osmosis-new" ? "Add" : "Save") + (sh.selected.length ? " · " + sh.selected.length + (sh.selected.length > 1 ? " tags" : " tag") : "");
      break;
    }
    case "save-tags": saveTags(sh); break;
    case "remove-osmosis":
      if (!confirm("Remove this Osmosis video from the list?")) break;
      try { await backend.removeOsmosis({ id: sh.id }); S.state = await backend.state(); VIDEO_CACHE = null; closeSheet(); renderView(); } catch (err) { toast(err.message, true); }
      break;
    case "settings": openSheet({ type: "settings" }); break;
    case "sync-now": backend.syncNow(); toast("Syncing"); break;
    case "sign-in-again": location.reload(); break;
    case "sign-out":
      if (!confirm("Sign out on this device? Changes not synced yet are lost.")) break;
      await backend.signOut(); location.reload();
      break;
  }
});

document.addEventListener("input", (ev) => {
  const el = ev.target;
  const sh = S.sheets[S.sheets.length - 1];
  if (el.id === "q") {
    S.query = el.value; S.limit = 80;
    const c = $(".clear-q"); if (c) c.hidden = !el.value;
    renderBody();
  } else if (el.id === "item-q" && sh) {
    sh.q = el.value;
    const list = document.querySelector("#sheets .layer:last-child .picker-list");
    const tmp = document.createElement("div");
    tmp.innerHTML = itemsSheetHTML(sh, S.sheets.length - 1);
    if (list) list.innerHTML = tmp.querySelector(".picker-list").innerHTML;
  } else if (el.id === "tag-q" && sh) {
    sh.q = el.value;
    const btn = document.querySelector(`#sheets .layer:last-child [data-action="save-tags"]`);
    if (btn && sh.mode === "osmosis-new") btn.disabled = !el.value.trim() || !!sh.saving;
    // a pasted YouTube link is read at once
    if (sh.mode === "osmosis-new" && YT && (YT.videoId(el.value.trim()) || sh.linkError)) handleLink(sh);
  }
});

document.addEventListener("change", (ev) => {
  const el = ev.target;
  const sh = S.sheets[S.sheets.length - 1];
  if (el.dataset.action === "date" && sh) setDate(sh.id, el.value || todayISO());
  if (el.dataset.action === "nofile") { S.showNoFile[route().course] = el.checked; renderBody(); }
});

document.addEventListener("keydown", (ev) => {
  if (ev.key === "Escape" && S.sheets.length) closeSheet();
  if (ev.key === "Enter" && ev.target.id === "tag-q") { ev.preventDefault(); findTags(S.sheets[S.sheets.length - 1]); }
});

/* ---------- start ---------- */

/* new data from elsewhere: redraw the page, but leave the search box alone while he types in it */
function renderFresh() {
  const a = document.activeElement;
  if (a && a.id === "q") { renderBody(); refreshTop(); }
  else { const y = window.scrollY; renderView(); window.scrollTo(0, y); }
}

function sheetHasFocus() {
  const a = document.activeElement;
  return !!(a && a.closest && a.closest("#sheets") && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName));
}

/* something typed or ticked that a reload would lose (the online page waits for it before it reloads itself
   with a new version): a tag sheet, a field of a sheet in use, or the sign-in form filled in */
function unsavedTyping() {
  if (S.sheets.some((sh) => sh.type === "tags")) return true;
  const form = document.getElementById("signin");
  if (form && Array.from(form.querySelectorAll("input")).some((i) => i.value)) return true;
  return sheetHasFocus();
}

/* the online copy changed (online page only): show the new data without losing what he is typing */
let remoteTimer = null;
function onRemoteChange() {
  if (!S.catalog.videos.length) return;           // still signing in or loading
  clearTimeout(remoteTimer);
  remoteTimer = setTimeout(async () => {
    S.state = await backend.state(); VIDEO_CACHE = null;
    S.status = await backend.status();
    const c = await backend.counts();
    S.counts = c.counts;
    renderFresh();
    const top = S.sheets[S.sheets.length - 1];
    if (top && (top.type === "video" || top.type === "settings") && !sheetHasFocus()) rerenderTopSheet();
  }, 50);
}

async function start() {
  try {
    const b = await backend.bootstrap();
    S.catalog = b.catalog; S.state = b.state; S.status = b.status; S.local = !!b.local; S.stateRev = b.status.state_rev;
  } catch (err) {
    $("#view").innerHTML = `<p class="loading">${esc(err.message)}</p>`;
    return;
  }
  if (ONLINE) {
    S.counts = (await backend.counts()).counts;
    renderView();
    return;
  }
  renderView();
  // Osmosis videos still titled with a pasted link (an older page): the Mac reads their titles
  backend.repairLinks().then(async (r) => {
    if (r && r.repaired) { S.state = await backend.state(); VIDEO_CACHE = null; renderFresh(); }
  }).catch(() => { /* tried again at the next load */ });
  if (S.status.anki) { await loadCounts(); renderBody(); refreshTop(); }
  const tick = async () => {
    await refreshStatus();
    setTimeout(tick, S.status.index && S.status.index.status === "building" ? 3000 : 15000);
  };
  setTimeout(tick, 3000);
}

start();
