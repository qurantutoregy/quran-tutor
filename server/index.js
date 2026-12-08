// Quran Tutor API
// - POST /api/contact        : store a contact-form message (honeypot + validation)
// - POST /api/track/preply   : count a real click on the Preply button.
//                              Clicks are only recorded when they arrive from a
//                              browser click beacon; known bot / crawler /
//                              headless user-agents are rejected, so search
//                              spiders and bots are not counted.
// - GET  /api/stats/preply   : public JSON with the human click total only.
// - GET  /admin/submissions  : private; requires ?token=<ADMIN_TOKEN> or
//                              header x-admin-token. Lists form submissions.
// Storage: Postgres when DATABASE_URL is set (Render), otherwise in-memory
// (local development only).

const express = require("express");
const { Pool } = require("pg");

const app = express();
const PORT = process.env.PORT || 3000;
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || "";

const BOT_UA = /(bot|crawler|spider|crawling|slurp|mediapartners|facebookexternalhit|embedly|quora link preview|pinterest|vkshare|w3c_validator|headless|phantom|selenium|puppeteer|playwright|lighthouse|pingdom|gtmetrix|ahrefs|semrush|mj12|dotbot|petalbot|bytespider|gptbot|claudebot|ccbot|amazonbot|applebot|bingpreview|google-inspectiontool)/i;

let pool = null;
const memory = { contacts: [], clicks: [] };

async function initDb() {
  if (!process.env.DATABASE_URL) {
    console.log("DATABASE_URL not set — using in-memory storage (dev mode).");
    return;
  }
  pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false },
  });
  await pool.query(`CREATE TABLE IF NOT EXISTS contacts (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    message TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS preply_clicks (
    id SERIAL PRIMARY KEY,
    page TEXT,
    user_agent TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`);
  console.log("Postgres ready.");
}

function isBot(req) {
  const ua = req.get("user-agent") || "";
  if (!ua) return true; // real browsers always send a UA
  return BOT_UA.test(ua);
}

app.use((req, res, next) => {
  const origin = req.get("origin") || "";
  const allowed = [
    "https://quran-tutor.onrender.com",
    "http://localhost:8765",
    "http://127.0.0.1:8765",
  ];
  if (allowed.includes(origin)) {
    res.set("Access-Control-Allow-Origin", origin);
  }
  res.set("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type, x-admin-token");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

// sendBeacon posts text/plain by default; accept any JSON-ish body.
app.use(express.json({ type: "*/*", limit: "32kb" }));

app.get("/health", (req, res) => res.json({ ok: true }));

app.post("/api/contact", async (req, res) => {
  try {
    const { name, email, message, company } = req.body || {};
    if (company) return res.json({ ok: true }); // honeypot: silently drop bots
    if (isBot(req)) return res.status(403).json({ ok: false, error: "bot" });
    const clean = (v, max) => String(v || "").trim().slice(0, max);
    const n = clean(name, 120), e = clean(email, 200), m = clean(message, 4000);
    if (!n || !m || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) {
      return res.status(400).json({ ok: false, error: "invalid" });
    }
    if (pool) {
      await pool.query("INSERT INTO contacts (name, email, message) VALUES ($1,$2,$3)", [n, e, m]);
    } else {
      memory.contacts.push({ name: n, email: e, message: m, created_at: new Date().toISOString() });
    }
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: "server" });
  }
});

app.post("/api/track/preply", async (req, res) => {
  try {
    if (isBot(req)) return res.status(204).end(); // not counted, no error shown
    const page = String((req.body && req.body.page) || "").slice(0, 200);
    const ua = (req.get("user-agent") || "").slice(0, 400);
    if (pool) {
      await pool.query("INSERT INTO preply_clicks (page, user_agent) VALUES ($1,$2)", [page, ua]);
    } else {
      memory.clicks.push({ page, user_agent: ua, created_at: new Date().toISOString() });
    }
    res.status(204).end();
  } catch (err) {
    console.error(err);
    res.status(500).end();
  }
});

app.get("/api/stats/preply", async (req, res) => {
  try {
    let clicks;
    if (pool) {
      const r = await pool.query("SELECT COUNT(*)::int AS c FROM preply_clicks");
      clicks = r.rows[0].c;
    } else {
      clicks = memory.clicks.length;
    }
    res.json({ preply_clicks: clicks });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "server" });
  }
});

app.get("/admin/submissions", async (req, res) => {
  const token = req.query.token || req.get("x-admin-token") || "";
  if (!ADMIN_TOKEN || token !== ADMIN_TOKEN) {
    return res.status(401).json({ error: "unauthorized" });
  }
  try {
    if (pool) {
      const r = await pool.query("SELECT id, name, email, message, created_at FROM contacts ORDER BY id DESC LIMIT 200");
      return res.json(r.rows);
    }
    res.json(memory.contacts.slice().reverse());
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "server" });
  }
});

initDb()
  .then(() => app.listen(PORT, () => console.log("Listening on " + PORT)))
  .catch((err) => {
    console.error("DB init failed", err);
    process.exit(1);
  });
