// Vote for the Next NS Hub — ballot API.
// GET  /api/votes → { cities: [...], total_votes, sample: true }
//   Each city: { id, name, country, flag, pitch, sample, nominated_by,
//                votes: [voter...], vote_count, pct }
//   Sorted by vote_count desc (the standings).
// POST /api/votes {action:"vote",     city_id, user}  — cast or SWITCH the
//   caller's single vote to that city (removed from any other city).
// POST /api/votes {action:"nominate", name, country, pitch, user} — adds a
//   new candidate city with the nominator's vote attached (their vote moves).
//
// This is a preference poll, not an election: one person, one vote, and the
// vote can be changed at any time.
//
// Storage: Upstash Redis REST when KV_REST_API_URL/KV_REST_API_TOKEN (or the
// UPSTASH_REDIS_REST_URL/TOKEN names) are set — one JSON doc at hubvote:v1.
// Without them (local preview), falls back to a JSON file in /tmp plus
// in-memory state, so the app runs end to end with no env vars.
// Identity: the client sends its Farcaster context user; when NEYNAR_API_KEY
// is set the server re-resolves the profile from the FID via Neynar, so
// display names and avatars cannot be spoofed from the client. The app works
// fine without the key (guest identity in a plain browser).

const KEY = "hubvote:v1";
const NEYNAR = "https://api.neynar.com/v2/farcaster";

// Sample people used to seed the tally. Clearly fictional; the UI labels the
// seeded numbers "Sample tally" and sample accounts carry a (sample) tag.
const SAMPLE_PEOPLE = [
  { fid: 0, username: "sample_maya", display_name: "Maya (sample)", pfp_url: "" },
  { fid: 0, username: "sample_tom", display_name: "Tom (sample)", pfp_url: "" },
  { fid: 0, username: "sample_priya", display_name: "Priya (sample)", pfp_url: "" },
  { fid: 0, username: "sample_leo", display_name: "Leo (sample)", pfp_url: "" },
  { fid: 0, username: "sample_sana", display_name: "Sana (sample)", pfp_url: "" },
  { fid: 0, username: "sample_kenji", display_name: "Kenji (sample)", pfp_url: "" },
  { fid: 0, username: "sample_ana", display_name: "Ana (sample)", pfp_url: "" },
  { fid: 0, username: "sample_omar", display_name: "Omar (sample)", pfp_url: "" }
];

// Deterministic pseudo-spread of sample voters across a city, so avatar
// stacks look real without storing dozens of fake voter records per city.
function sampleVoters(cityIndex, count) {
  const shown = Math.min(count, SAMPLE_PEOPLE.length);
  const out = [];
  for (let i = 0; i < shown; i++) out.push(SAMPLE_PEOPLE[(cityIndex * 3 + i) % SAMPLE_PEOPLE.length]);
  return out;
}

function seed() {
  const defs = [
    ["bali", "Bali", "Indonesia", "🇮🇩",
      "Cheap, warm, surf at lunch, and a builder scene that already exists.", 42],
    ["lisbon", "Lisbon", "Portugal", "🇵🇹",
      "EU base, easy visas, good flights to everywhere, ocean and pastéis.", 38],
    ["chiang-mai", "Chiang Mai", "Thailand", "🇹🇭",
      "Lowest burn in Asia, huge nomad infrastructure, mountains up the road.", 31],
    ["buenos-aires", "Buenos Aires", "Argentina", "🇦🇷",
      "Big-city energy on a weak peso, late dinners, US-friendly time zones.", 24],
    ["tbilisi", "Tbilisi", "Georgia", "🇬🇪",
      "One-year visa-free for most passports, cheap, mountains and wine country.", 19],
    ["cape-town", "Cape Town", "South Africa", "🇿🇦",
      "Summer while the north freezes, surf and Table Mountain, English everywhere.", 17],
    ["da-nang", "Da Nang", "Vietnam", "🇻🇳",
      "Beach city prices, fast-growing, an hour from everywhere in SE Asia.", 12],
    ["mexico-city", "Mexico City", "Mexico", "🇲🇽",
      "Americas time zones, world-class food scene, huge airport hub.", 9]
  ];
  return {
    cities: defs.map((d, i) => ({
      id: d[0],
      name: d[1],
      country: d[2],
      flag: d[3],
      pitch: d[4],
      sample: true,
      sample_count: d[5],
      nominated_by: null,
      votes: sampleVoters(i, d[5])
    }))
  };
}

// ---------- storage ----------
function redisEnv() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url, token } : null;
}

async function redisCmd(env, cmd) {
  const r = await fetch(env.url, {
    method: "POST",
    headers: { Authorization: "Bearer " + env.token, "Content-Type": "application/json" },
    body: JSON.stringify(cmd)
  });
  if (!r.ok) throw new Error("redis " + r.status);
  return r.json();
}

let memDoc = null;
async function loadDoc() {
  const env = redisEnv();
  if (env) {
    const out = await redisCmd(env, ["GET", KEY]);
    if (out && out.result) {
      try { return JSON.parse(out.result); } catch (e) { /* fall through to seed */ }
    }
    const doc = seed();
    await redisCmd(env, ["SET", KEY, JSON.stringify(doc)]);
    return doc;
  }
  if (!memDoc) {
    try {
      const fs = require("fs");
      memDoc = JSON.parse(fs.readFileSync("/tmp/ns-hub-vote.json", "utf8"));
    } catch (e) {
      memDoc = seed();
    }
  }
  return memDoc;
}

async function saveDoc(doc) {
  const env = redisEnv();
  if (env) {
    await redisCmd(env, ["SET", KEY, JSON.stringify(doc)]);
    return;
  }
  memDoc = doc;
  try {
    require("fs").writeFileSync("/tmp/ns-hub-vote.json", JSON.stringify(doc));
  } catch (e) { /* in-memory only */ }
}

// ---------- helpers ----------
async function resolveUser(user) {
  const fid = Number(user && user.fid) || 0;
  const fallback = {
    fid,
    username: String((user && user.username) || "guest").slice(0, 64),
    display_name: String((user && user.display_name) || (user && user.username) || "Guest").slice(0, 64),
    pfp_url: String((user && user.pfp_url) || "").slice(0, 512)
  };
  const key = process.env.NEYNAR_API_KEY;
  if (!key || !fid || fid < 0) return fallback;
  try {
    const r = await fetch(NEYNAR + "/user/bulk?fids=" + fid, {
      headers: { "x-api-key": key, accept: "application/json" }
    });
    if (!r.ok) return fallback;
    const data = await r.json();
    const u = data && data.users && data.users[0];
    if (!u) return fallback;
    return {
      fid,
      username: u.username || fallback.username,
      display_name: u.display_name || fallback.display_name,
      pfp_url: u.pfp_url || fallback.pfp_url
    };
  } catch (e) {
    return fallback;
  }
}

// A real (non-sample) voter matches by fid; guests carry a stable negative
// fid from localStorage, sample voters are fid 0 and never match.
function isSameVoter(v, user) {
  return user.fid !== 0 && v.fid === user.fid;
}

function realVotes(city) {
  return city.votes.filter(v => v.fid !== 0);
}

function countOf(city) {
  return (city.sample_count || 0) + realVotes(city).length;
}

function pubCity(city, total) {
  const count = countOf(city);
  return {
    id: city.id,
    name: city.name,
    country: city.country,
    flag: city.flag || "",
    pitch: city.pitch || "",
    sample: !!city.sample,
    nominated_by: city.nominated_by || null,
    // Avatar stack: real voters first (they are the social proof), then a
    // few sample faces so seeded cities do not look empty.
    voters: realVotes(city).concat(city.votes.filter(v => v.fid === 0)).slice(0, 8),
    vote_count: count,
    pct: total > 0 ? Math.round((count / total) * 1000) / 10 : 0
  };
}

function standings(doc) {
  const total = doc.cities.reduce((s, c) => s + countOf(c), 0);
  const cities = doc.cities.map(c => pubCity(c, total))
    .sort((a, b) => b.vote_count - a.vote_count || a.name.localeCompare(b.name));
  return { cities, total_votes: total, sample: true };
}

function removeVoteEverywhere(doc, user) {
  for (const c of doc.cities) {
    c.votes = c.votes.filter(v => !isSameVoter(v, user));
  }
}

function slug(s) {
  return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
}

// ---------- handler ----------
module.exports = async (req, res) => {
  res.setHeader("Content-Type", "application/json");
  try {
    const doc = await loadDoc();

    if (req.method === "GET") {
      res.status(200).send(JSON.stringify(standings(doc)));
      return;
    }

    if (req.method !== "POST") {
      res.status(405).send(JSON.stringify({ error: "method not allowed" }));
      return;
    }

    let body = req.body;
    if (typeof body === "string") {
      try { body = JSON.parse(body); } catch (e) { body = {}; }
    }
    body = body || {};
    const user = await resolveUser(body.user || {});
    const action = body.action;

    if (action === "vote") {
      const city = doc.cities.find(c => c.id === body.city_id);
      if (!city) {
        res.status(404).send(JSON.stringify({ error: "That city is not on the ballot." }));
        return;
      }
      if (user.fid === 0) {
        res.status(400).send(JSON.stringify({ error: "No identity to vote with." }));
        return;
      }
      removeVoteEverywhere(doc, user);
      city.votes.push(user);
      await saveDoc(doc);
      const out = standings(doc);
      out.your_vote = city.id;
      res.status(200).send(JSON.stringify(out));
      return;
    }

    if (action === "nominate") {
      const name = String(body.name || "").trim().slice(0, 40);
      const country = String(body.country || "").trim().slice(0, 40);
      const pitch = String(body.pitch || "").trim().slice(0, 140);
      if (!name) {
        res.status(400).send(JSON.stringify({ error: "Name the city." }));
        return;
      }
      if (!pitch) {
        res.status(400).send(JSON.stringify({ error: "Give it a one-line pitch." }));
        return;
      }
      if (user.fid === 0) {
        res.status(400).send(JSON.stringify({ error: "No identity to nominate with." }));
        return;
      }
      const dupe = doc.cities.find(c => slug(c.name) === slug(name));
      if (dupe) {
        res.status(409).send(JSON.stringify({
          error: name + " is already on the ballot — vote for it there.",
          existing_id: dupe.id
        }));
        return;
      }
      let id = slug(name) || ("city" + Date.now().toString(36));
      if (doc.cities.some(c => c.id === id)) id = id + "-" + Date.now().toString(36);
      removeVoteEverywhere(doc, user);
      doc.cities.push({
        id,
        name,
        country,
        flag: "",
        pitch,
        sample: false,
        sample_count: 0,
        nominated_by: user,
        votes: [user]
      });
      await saveDoc(doc);
      const out = standings(doc);
      out.your_vote = id;
      out.added_id = id;
      res.status(200).send(JSON.stringify(out));
      return;
    }

    res.status(400).send(JSON.stringify({ error: "unknown action" }));
  } catch (e) {
    res.status(500).send(JSON.stringify({ error: "votes error: " + (e && e.message || e) }));
  }
};
