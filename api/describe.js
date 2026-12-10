// Find More Photos — turns text a visitor pasted (a paragraph from the page, a description, a story) into a short
// photo search, like "1940s Georgene Raggedy Ann doll". POST /api/describe  { text, hint }
// Needs ANTHROPIC_API_KEY in Vercel. Nothing is saved. If the AI can't answer, the widget uses the start of the text.

const hits = new Map();
const clean = s => String(s || "").replace(/<[^>]*>/g, " ").replace(/[<>]/g, " ").replace(/\s+/g, " ").trim();

function limited(req) {
  const ip = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || "x";
  const now = Date.now(), hr = 3600000;
  const list = (hits.get(ip) || []).filter(t => now - t < hr);
  list.push(now); hits.set(ip, list);
  if (hits.size > 5000) hits.clear();
  return list.length > 40; // about 40 pasted searches an hour per person
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (!allowedRequest(req)) return blockRequest(res);
  if (req.method !== "POST") return res.status(405).json({ error: "use_post" });
  let b = req.body || {};
  if (typeof b === "string") { try { b = JSON.parse(b); } catch (e) { b = {}; } }
  const text = clean(b.text).slice(0, 3000);
  const hint = clean(b.hint).slice(0, 80);
  if (text.length < 3) return res.status(400).json({ error: "no_text" });
  if (limited(req)) return res.status(429).json({ error: "slow_down" });
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return res.status(200).json({ search: "", reason: "no_key" });
  try {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST", signal: AbortSignal.timeout(15000),
      headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model: process.env.FAST_MODEL || "claude-haiku-5-5", max_tokens: 60, thinking: { type: "disabled" },
        system: "You turn text from a family learning website into one short image search that will find real photos of the main thing the text is about. " +
          "Reply with the search words only: 2 to 8 words, no quotes, no punctuation at the end, no explanation. " +
          "Keep the exact names, makers, places, models and years from the text when they help (for example: 1940s Georgene Raggedy Ann doll, Apollo 11 command module, Wright Flyer 1903). " +
          "Use only what the text says; never add facts. If the text is about several things, pick the main one. " +
          "If the text asks for something unsafe or not suitable for children, reply with: none",
        messages: [{ role: "user", content: (hint ? "The visitor also typed: " + hint + "\n\n" : "") + "Text:\n" + text }]
      })
    });
    if (!r.ok) return res.status(200).json({ search: "", reason: "ai_" + r.status });
    const d = await r.json();
    let s = clean((d.content || []).map(c => c.text || "").join(" ")).replace(/^["'“”]+|["'“”.]+$/g, "").slice(0, 80);
    if (/^none$/i.test(s)) return res.status(200).json({ search: "", reason: "declined" });
    return res.status(200).json({ search: s });
  } catch (e) {
    return res.status(200).json({ search: "", reason: "error" });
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
