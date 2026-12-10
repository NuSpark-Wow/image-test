// See the Real Thing — the photo widget that sits under each Learn...Wow! tool.
// GET /api/images?source=wikimedia|brave&q=...
// Keys in Vercel: BRAVE_API_KEY (Brave). Wikimedia needs no key.
// Brave's terms say results can't be stored, so nothing here is saved; every search is live.
// Characters owned by companies (Thomas, Disney, Marvel and the like) are never shown.

const hits = new Map();
const BLOCK = /(thomas the tank|thomas & friends|thomas and friends|disney|mickey|minnie|marvel|superman|batman|spider-?man|wonder woman|pokemon|pokémon|pikachu|star wars|hello kitty|snoopy|peanuts|looney|bugs bunny|sesame|muppet|transformers)/i;
const JUNK = /(pinterest|clipart|vector|cartoon|drawing|illustration|svg|logo|meme|shutterstock|istockphoto|gettyimages|alamy|dreamstime|depositphotos|123rf)/i;
const UA = "LearnWowImageTest/1.0 (https://nusparklearnwow.com)";

const clean = s => String(s || "").replace(/<[^>]*>/g, "").replace(/[<>]/g, "").replace(/\s+/g, " ").trim();
const host = u => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch (e) { return ""; } };
const https = u => /^https:\/\//i.test(String(u || ""));
const pic = (thumb, full, title, source, link, credit, license) => ({
  thumb, full, title: clean(title).slice(0, 120), source: clean(source).slice(0, 60),
  link, credit: clean(credit).slice(0, 80), license: clean(license).slice(0, 40)
});
const onePerSite = list => { const seen = new Set(); return list.filter(x => { const h = host(x.link); if (seen.has(h)) return false; seen.add(h); return true; }); };

async function getJSON(url, opts) {
  const r = await fetch(url, Object.assign({ signal: AbortSignal.timeout(9000) }, opts || {}));
  if (!r.ok) { const e = new Error("status " + r.status); e.status = r.status; throw e; }
  return r.json();
}

async function wikimedia(q) {
  const u = "https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search&gsrnamespace=6&gsrlimit=20" +
    "&gsrsearch=" + encodeURIComponent(q + " filetype:bitmap") + "&prop=imageinfo&iiprop=url|extmetadata&iiurlwidth=500";
  const d = await getJSON(u, { headers: { "User-Agent": UA, "Api-User-Agent": UA } });
  const pages = Object.values((d.query && d.query.pages) || {}).sort((a, b) => (a.index || 0) - (b.index || 0));
  return pages.map(p => {
    const i = (p.imageinfo || [])[0] || {}, m = i.extmetadata || {};
    const title = (m.ObjectName && m.ObjectName.value) || String(p.title || "").replace(/^File:/, "").replace(/\.[a-z]+$/i, "");
    return pic(i.thumburl, i.url, title, "Wikimedia Commons", i.descriptionurl, m.Artist && m.Artist.value, m.LicenseShortName && m.LicenseShortName.value);
  }).filter(x => https(x.thumb) && https(x.full) && https(x.link));
}

async function brave(q) {
  if (!process.env.BRAVE_API_KEY) return { reason: "no_key" };
  const d = await getJSON("https://api.search.brave.com/res/v1/images/search?count=40&safesearch=strict&q=" + encodeURIComponent(q), {
    headers: { "Accept": "application/json", "X-Subscription-Token": process.env.BRAVE_API_KEY }
  });
  const seen = new Set();
  return onePerSite((d.results || [])
    .filter(x => { // skip the same picture posted on several websites (same file name, or same size and same title start)
      const p = x.properties || {}, file = String(p.url || "").split("?")[0].split("/").pop().toLowerCase().replace(/[-_](\d{2,4}x\d{2,4}|scaled|large|medium|small)(?=\.)/g, "");
      const shape = (p.width && p.height ? p.width + "x" + p.height : "") + "|" + clean(x.title).toLowerCase().split(" ").slice(0, 3).join(" ");
      if ((file && seen.has(file)) || (p.width && seen.has(shape))) return false;
      if (file) seen.add(file); if (p.width) seen.add(shape); return true;
    })
    .map(x => pic(x.thumbnail && x.thumbnail.src, x.properties && x.properties.url, x.title, x.source || host(x.url), x.url, "", ""))
    .filter(x => https(x.thumb) && https(x.full) && https(x.link))
    .filter(x => !JUNK.test(x.title + " " + x.link + " " + x.full)));
}

const SOURCES = { wikimedia, brave };

function limited(req) {
  const ip = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || "x";
  const now = Date.now(), hr = 3600000;
  const list = (hits.get(ip) || []).filter(t => now - t < hr);
  list.push(now); hits.set(ip, list);
  if (hits.size > 5000) hits.clear();
  return list.length > 80; // 2 sources per search, so about 40 searches an hour per person
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (!allowedRequest(req)) return blockRequest(res);
  const source = String((req.query && req.query.source) || "").toLowerCase();
  const q = clean((req.query && req.query.q) || "").slice(0, 120);
  if (!SOURCES[source]) return res.status(400).json({ error: "bad_source" });
  if (!q) return res.status(400).json({ error: "no_search" });
  if (BLOCK.test(q)) return res.status(200).json({ found: false, blocked: true, images: [] });
  if (limited(req)) return res.status(429).json({ error: "slow_down" });
  const t0 = Date.now();
  try {
    const out = await SOURCES[source](q);
    if (!Array.isArray(out)) return res.status(200).json({ found: false, reason: out.reason, images: [], ms: Date.now() - t0 });
    const images = out.filter(x => !BLOCK.test(x.title)).slice(0, 8);
    return res.status(200).json({ found: images.length > 0, images, ms: Date.now() - t0 });
  } catch (e) {
    return res.status(200).json({ found: false, reason: e.status ? "search_" + e.status : "error", images: [], ms: Date.now() - t0 });
  }
};

// ---------- website lock ----------
// Only answer this tool's own pages and Paul's websites, so nobody else can run searches on his credits.
// Add more sites in Vercel with an ALLOWED_SITES setting (comma separated); set LOCK_OFF to 1 to switch the lock off.
function allowedRequest(req) {
  if (String(process.env.LOCK_OFF || "") === "1") return true;
  const sites = ["nusparkpublishing.com", "nusparkmarketing.com", "nusparklearnwow.com"]
    .concat(String(process.env.ALLOWED_SITES || "").split(",").map(s => s.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "")).filter(Boolean));
  const hostName = String(req.headers["x-forwarded-host"] || req.headers.host || "").toLowerCase().split(":")[0];
  const ok = u => {
    try {
      const h = new URL(u).hostname.toLowerCase();
      return h === hostName || h === "localhost" || h === "127.0.0.1" || sites.some(d => h === d || h.endsWith("." + d));
    } catch (e) { return false; }
  };
  const origin = req.headers.origin, ref = req.headers.referer || req.headers.referrer;
  if (origin && origin !== "null") return ok(origin);
  if (ref) return ok(ref);
  return false;
}
function blockRequest(res) {
  res.statusCode = 403;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ error: "not_allowed", message: "This only works on NuSpark websites." }));
}
