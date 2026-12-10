// See the Real Thing — "Made for This Page": reads the page's own words, writes a detailed picture prompt, and draws it.
// POST { title, url, text, topic, style: "real"|"diagram", fresh }   -> { src, prompt, caption, saved }
// POST { mode: "save", key, src }  (the page shrinks a new picture to a small JPEG and hands it back to be saved)
//
// Vercel settings:
//   ANTHROPIC_API_KEY   required (writes the picture prompt from the page copy)
//   GEMINI_API_KEY      required (draws the picture; same paid key as your other Learn...Wow! image tools)
//   PAGE_IMAGE_MODEL    optional (default gemini-2.5-flash-image)
//   Upstash database    optional but recommended: connect learnwow-usage in the Storage tab, so each page's picture
//                       is made once and saved for 30 days (next visitors see it instantly, at no extra cost).
// Rules: family-friendly, no company characters, logos or brand names, no famous people's faces, and never an AI
// look-alike of a real branded collectible (for those, the picture shows the setting, and real photos are below).

const MODEL = process.env.CLAUDE_MODEL || "claude-sonnet-5-5";
const FAST = process.env.CLAUDE_CHECK_MODEL || "claude-haiku-5-5";
const IMAGE_MODEL = process.env.PAGE_IMAGE_MODEL || "gemini-2.5-flash-image";
const DAYS30 = 60 * 60 * 24 * 30;
const HOURLY = 8; // new pictures per person per hour (saved pictures don't count)
const hits = new Map();
const BAD = /\b(nude|naked|nsfw|sex|erotic|gore|blood|weapon|gun|bomb|nazi|torture|corpse)\b/i;

const clean = (s, n) => String(s == null ? "" : s).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const norm = s => String(s || "").toLowerCase().replace(/^https?:\/\//, "").replace(/[?#].*$/, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 120);

const STYLE = {
  real: "A photorealistic picture, in full natural color, like a great museum or magazine photo. It must contain NO text, letters, labels, numbers, signs or logos anywhere.",
  diagram: "A clean educational cutaway or labeled diagram, like a museum poster or science textbook illustration, on a plain light background. Include 4 to 8 short callout labels with thin leader lines. Every label must be a simple, correctly spelled word or two. No other text except one short title at the top."
};

const TOOL = {
  name: "picture_plan",
  description: "A plan for one educational picture that matches this web page.",
  input_schema: {
    type: "object",
    properties: {
      ok: { type: "boolean", description: "false only if no safe, accurate, family-friendly picture can be made for this page" },
      subject: { type: "string", description: "What the picture shows, in 3 to 8 plain words" },
      prompt: { type: "string", description: "The detailed picture prompt, 90 to 220 words: subject, viewpoint, setting, era, materials, colors, lighting, and the accuracy details that matter. For a diagram, list the exact labels." },
      caption: { type: "string", description: "One plain-English sentence for visitors saying what the picture shows" }
    },
    required: ["ok", "subject", "prompt", "caption"]
  }
};

const SYSTEM = `You write picture prompts for Learn...Wow!, an educational website for curious adults and families.
You get the words from one web page (and sometimes the exact topic a visitor is looking at in the tool on that page). Plan ONE picture that helps a visitor understand what this page is about.
- If a visitor topic is given, the picture is about that topic. Otherwise pick the single most important, most visual subject on the page.
- Be accurate. Only include details you are sure are true (real shapes, materials, eras, how it works). If unsure, keep the detail general instead of guessing.
- Never show company-owned characters (Disney, Marvel, Thomas the Tank Engine and the like), logos, brand names, or the faces of famous or real people.
- Never make an AI look-alike of a real branded product or collectible (a Lionel train, a Barbie doll, a Fender guitar). For those, picture the setting or the idea instead (for example a 1950s living room with a family gathered around a toy train layout, with no brand shown), because real photos of the actual item appear separately.
- Family-friendly. No violence, injuries, weapons in use, scary or adult content, current politics or religion debates. If the page is about a sensitive subject, choose a calm, respectful, educational image (a place, an object, a map), or set ok to false.
- Write the prompt in plain, vivid language an image AI understands. The style is given separately; don't repeat style rules.`;

function limited(req) {
  const ip = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || "x";
  const now = Date.now(), hr = 3600000;
  const list = (hits.get(ip) || []).filter(t => now - t < hr);
  if (list.length >= HOURLY) { hits.set(ip, list); return true; }
  list.push(now); hits.set(ip, list);
  if (hits.size > 5000) hits.clear();
  return false;
}

async function plan(page, model) {
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": process.env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({
      model, max_tokens: 1200, system: SYSTEM,
      ...(/haiku/i.test(model) ? { thinking: { type: "disabled" } } : {}),
      tools: [TOOL], tool_choice: { type: "tool", name: "picture_plan" },
      messages: [{ role: "user", content:
        `Picture style: ${page.style === "diagram" ? "labeled cutaway or diagram" : "realistic photo"}\n` +
        (page.topic ? `Visitor is looking at: ${page.topic}\n` : "") +
        `Page title: ${page.title}\nPage words:\n${page.text}` }]
    }),
    signal: AbortSignal.timeout(30000)
  });
  if (!r.ok) throw new Error("plan_" + r.status);
  const d = await r.json();
  const b = (d.content || []).find(x => x.type === "tool_use");
  if (!b || !b.input || typeof b.input.prompt !== "string") throw new Error("plan_shape");
  return b.input;
}

async function draw(prompt, style) {
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${IMAGE_MODEL}:generateContent`, {
    method: "POST",
    headers: { "x-goog-api-key": process.env.GEMINI_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt + "\n\n" + STYLE[style] + " Family-friendly. No logos, brand names, watermarks or famous people. 16:9 wide picture." }] }],
      generationConfig: { responseModalities: ["TEXT", "IMAGE"], imageConfig: { aspectRatio: "16:9" } }
    }),
    signal: AbortSignal.timeout(55000)
  });
  if (!r.ok) throw new Error("draw_" + r.status);
  const d = await r.json();
  const parts = (((d.candidates || [])[0] || {}).content || {}).parts || [];
  const img = parts.map(p => p.inlineData || p.inline_data).find(x => x && x.data);
  if (!img) return null;
  return "data:" + (img.mimeType || img.mime_type || "image/png") + ";base64," + img.data;
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST" });
  if (!allowedRequest(req)) return res.status(403).json({ error: "not_allowed", message: "This only works on NuSpark websites." });
  let body = req.body || {};
  if (typeof body === "string") { try { body = JSON.parse(body); } catch (e) { body = {}; } }

  const style = body.style === "diagram" ? "diagram" : "real";
  const topic = clean(body.topic, 80);
  const pageKey = norm(body.url) || norm(body.title);
  const key = "lwpic:v1:" + pageKey + ":" + style + (topic ? ":" + norm(topic) : "");

  // Save a picture the page just shrank (only right after this server made it)
  if (body.mode === "save") {
    const k = "lwpic:v1:" + String(body.key || "").replace(/^lwpic:v1:/, "").slice(0, 300);
    const src = String(body.src || "");
    if (!/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(src) || src.length > 950000) return res.status(400).json({ ok: false });
    const pend = await kvGet("lwpend:" + k);
    if (!pend) return res.status(200).json({ ok: false });
    await kvSet(k, { src, prompt: pend.prompt, caption: pend.caption }, DAYS30);
    await kvSet("lwpend:" + k, 0, 1);
    return res.status(200).json({ ok: true });
  }

  if (!process.env.ANTHROPIC_API_KEY || !process.env.GEMINI_API_KEY) return res.status(200).json({ error: "not_set_up" });
  const title = clean(body.title, 200), text = clean(body.text, 4000);
  if (!pageKey || (title + text).length < 40) return res.status(200).json({ error: "no_page" });

  if (!body.fresh) {
    const saved = await kvGet(key);
    if (saved && saved.src) return res.status(200).json(Object.assign({ saved: true, key }, saved));
  }
  if (limited(req)) return res.status(429).json({ error: "slow_down" });

  try {
    let p;
    try { p = await plan({ title, text, topic, style }, MODEL); } catch (e) { p = await plan({ title, text, topic, style }, FAST); }
    if (!p.ok) return res.status(200).json({ error: "declined" });
    const prompt = clean(p.prompt, 1600), caption = clean(p.caption, 240);
    if (BAD.test(prompt)) return res.status(200).json({ error: "declined" });
    const src = await draw(prompt, style);
    if (!src) return res.status(200).json({ error: "no_picture" });
    const out = { src, prompt, caption, key, saved: false };
    if (src.length < 950000) await kvSet(key, { src, prompt, caption }, DAYS30);
    else await kvSet("lwpend:" + key, { prompt, caption }, 600);
    return res.status(200).json(out);
  } catch (e) {
    return res.status(200).json({ error: "failed" });
  }
};

// ---------- saving (Upstash, optional) ----------
function kvReady() { return !!(process.env.KV_REST_API_URL && process.env.KV_REST_API_TOKEN); }
async function kvCmd(cmd) {
  if (!kvReady()) return null;
  try {
    const r = await fetch(process.env.KV_REST_API_URL, {
      method: "POST",
      headers: { Authorization: "Bearer " + process.env.KV_REST_API_TOKEN, "content-type": "application/json" },
      body: JSON.stringify(cmd)
    });
    if (!r.ok) return null;
    return (await r.json()).result;
  } catch (e) { return null; }
}
async function kvGet(k) { const v = await kvCmd(["GET", k]); if (!v) return null; try { return JSON.parse(v); } catch (e) { return null; } }
async function kvSet(k, v, sec) { return kvCmd(["SET", k, JSON.stringify(v), "EX", String(sec)]); }

// ---------- website lock ----------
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
