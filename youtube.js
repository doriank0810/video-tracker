/* Video Tracker: an Osmosis video pasted as a YouTube link. Shared by the Mac's page and the online page
   (loaded before app.js), and by the tests in node.
   - videoId(text): the 11-character id of a YouTube video link (youtube.com/watch?v=, youtu.be/, /shorts/,
     /embed/, /live/, m. and music. hosts, extra parameters allowed), or null.
   - cleanTitle(title): the topic from a YouTube title, without Osmosis's own additions:
     "Multiple sclerosis - causes, symptoms, diagnosis, treatment, pathology" -> "Multiple sclerosis". */
(function () {
  "use strict";

  const ID = /^[A-Za-z0-9_-]{11}$/;
  const HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be",
    "www.youtu.be"]);

  /** Whether the text is meant as a link rather than a title (then it must be a YouTube video link). */
  function looksLikeLink(text) {
    return /^\s*(?:[a-z][a-z0-9+.-]*:\/\/|www\.|m\.youtube\.|music\.youtube\.|youtube\.com\/|youtu\.be\/)/i.test(String(text || ""));
  }

  function videoId(text) {
    if (typeof text !== "string") return null;
    let t = text.trim();
    if (!t || t.length > 500 || /\s/.test(t)) return null;
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) t = "https://" + t;
    let u;
    try { u = new URL(t); } catch (e) { return null; }
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    if (u.username || u.password || u.port) return null;
    const host = u.hostname.toLowerCase();
    if (!HOSTS.has(host)) return null;
    const parts = u.pathname.split("/").filter(Boolean);
    let id = null;
    if (host.endsWith("youtu.be")) id = parts.length === 1 ? parts[0] : null;
    else if (parts.length === 1 && parts[0] === "watch") id = u.searchParams.get("v");
    else if (parts.length === 2 && ["shorts", "embed", "live", "v"].includes(parts[0])) id = parts[1];
    return id && ID.test(id) ? id : null;
  }

  const SUFFIX = /\b(?:causes?|symptoms?|signs?|diagnosis|diagnoses|treatments?|pathology|pathophysiology|risk factors?|complications?|prognosis|epidemiology)\b/i;

  function cleanTitle(raw) {
    const orig = String(raw || "").replace(/\s+/g, " ").trim();
    let t = orig;
    t = t.replace(/\s*\(\s*NORD\s*\)/gi, "");                        // "Hemophilia (NORD)"
    t = t.replace(/\s*\(\s*osmosis\b[^)]*\)/gi, "");                 // "(Osmosis)", "(Osmosis Study Video)"
    t = t.replace(/\s*\|\s*osmosis\b.*$/i, "");                      // "… | Osmosis …"
    t = t.replace(/\s+[-–—]\s+osmosis\b.*$/i, "");                   // "… - Osmosis"
    t = t.replace(/\s+by\s+osmosis\b.*$/i, "");                      // "… by Osmosis"
    t = t.replace(/^osmosis\s*[:|\-–—]\s*/i, "");                    // "Osmosis: …"
    // the last " - " part, when it is Osmosis's list: "causes, symptoms, diagnosis, treatment, pathology"
    const m = /^(.*\S)\s+[-–—]\s+(.*)$/.exec(t);
    if (m && SUFFIX.test(m[2])) t = m[1];
    t = t.replace(/[\s|:,;\-–—]+$/, "").trim();
    return (t || orig).slice(0, 200);
  }

  const watchUrl = (id) => "https://www.youtube.com/watch?v=" + id;
  const oembedUrl = (id) => "https://www.youtube.com/oembed?url=" + encodeURIComponent(watchUrl(id)) + "&format=json";
  const YT = { ID, looksLikeLink, videoId, cleanTitle, watchUrl, oembedUrl, validId: (id) => typeof id === "string" && ID.test(id) };

  if (typeof window === "undefined") module.exports = YT;
  else window.VTYouTube = YT;
})();
