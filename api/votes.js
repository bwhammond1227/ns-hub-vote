// Vote for the Next NS Hub — ballot API.
// GET  /api/votes → { cities: [...], total_votes, sample: false }
//   Each city: { id, name, country, flag, pitch, seeded, nominated_by,
//                voters: [voter...], vote_count, pct }
//   Standings order: community-nominated cities first (votes desc within
//   the group), then the seeded suggestion cities (votes desc within the
//   group). The 9 seeded cities start at 0 votes — every count shown is a
//   real vote.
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

// San Blas, El Salvador ships pre-loaded as the first community
// nomination (Ben's pick): seeded: false, 0 votes, and the earliest seq,
// so it tops the ballot by default. It is NOT a permanent pin — any
// nomination that strictly passes it in votes ranks above it.
function defaultSanBlas(seq) {
  return {
    id: "san-blas",
    name: "San Blas",
    country: "El Salvador",
    flag: "🇸🇻",
    pitch: "Surf coast beach town in La Libertad — warm Pacific breaks, black sand, pupusas, and Bitcoin country.",
    seeded: false,
    nominated_by: null,
    seq,
    votes: []
  };
}

// Montevideo, Uruguay is the third suggested city (Ben's pick): seeded,
// 0 votes, slotted between Lisbon and Chiang Mai. Stored docs that
// predate it gain it in normalize() at the same position.
const MONTEVIDEO = ["montevideo", "Montevideo", "Uruguay", "🇺🇾",
  "Miles of Rambla waterfront, Ciudad Vieja soul, mate at sunset — South America's chillest capital."];

// The starting ballot: 9 suggested cities, all at ZERO votes. They carry
// seeded: true so the standings can keep community nominations ranked
// above them (see standings()). San Blas (seq 0) sits above them; the
// seeded cities follow at seq 1..9.
function seed() {
  const defs = [
    ["bali", "Bali", "Indonesia", "🇮🇩",
      "Cheap, warm, surf at lunch, and a builder scene that already exists."],
    ["lisbon", "Lisbon", "Portugal", "🇵🇹",
      "EU base, easy visas, good flights to everywhere, ocean and pastéis."],
    MONTEVIDEO,
    ["chiang-mai", "Chiang Mai", "Thailand", "🇹🇭",
      "Lowest burn in Asia, huge nomad infrastructure, mountains up the road."],
    ["buenos-aires", "Buenos Aires", "Argentina", "🇦🇷",
      "Big-city energy on a weak peso, late dinners, US-friendly time zones."],
    ["tbilisi", "Tbilisi", "Georgia", "🇬🇪",
      "One-year visa-free for most passports, cheap, mountains and wine country."],
    ["cape-town", "Cape Town", "South Africa", "🇿🇦",
      "Summer while the north freezes, surf and Table Mountain, English everywhere."],
    ["da-nang", "Da Nang", "Vietnam", "🇻🇳",
      "Beach city prices, fast-growing, an hour from everywhere in SE Asia."],
    ["mexico-city", "Mexico City", "Mexico", "🇲🇽",
      "Americas time zones, world-class food scene, huge airport hub."]
  ];
  return {
    next_seq: defs.length + 1,
    cities: [defaultSanBlas(0)].concat(defs.map((d, i) => ({
      id: d[0],
      name: d[1],
      country: d[2],
      flag: d[3],
      pitch: d[4],
      seeded: true,
      nominated_by: null,
      seq: i + 1,
      votes: []
    })))
  };
}

// Docs written by the old build carried fake sample counts (sample_count
// plus fid-0 "sample" voters). Normalize any loaded doc to the new rules:
// seeded flag derived from the old sample flag, sample counts and sample
// voters stripped. Real votes and nominations are preserved, so a stored
// doc never needs manual clearing for this change.
function normalize(doc) {
  if (!doc || !Array.isArray(doc.cities)) return seed();
  for (const c of doc.cities) {
    if (c.seeded === undefined) c.seeded = c.nominated_by ? false : true;
    delete c.sample;
    delete c.sample_count;
    c.votes = (c.votes || []).filter(v => v && v.fid !== 0);
  }
  // Insertion order: older docs have no seq — assign in array order so
  // existing ballots keep their relative order, then keep the counter
  // ahead of every assigned seq.
  let maxSeq = -1;
  for (const c of doc.cities) {
    if (typeof c.seq === "number" && isFinite(c.seq)) {
      if (c.seq > maxSeq) maxSeq = c.seq;
    }
  }
  for (const c of doc.cities) {
    if (typeof c.seq !== "number" || !isFinite(c.seq)) c.seq = ++maxSeq;
  }
  if (typeof doc.next_seq !== "number" || !isFinite(doc.next_seq) || doc.next_seq <= maxSeq) {
    doc.next_seq = maxSeq + 1;
  }
  // The default San Blas nomination ships with the app: inject it into
  // stored docs that predate it, with a seq below every existing city so
  // it leads the nominated group on ties. Real votes and other
  // nominations are untouched. If someone already nominated a city named
  // San Blas, that entry IS San Blas — leave it alone.
  const hasSanBlas = doc.cities.some(c => c.id === "san-blas" || slug(c.name) === "san-blas");
  if (!hasSanBlas) {
    const minSeq = doc.cities.reduce((m, c) => Math.min(m, c.seq), 0);
    doc.cities.unshift(defaultSanBlas(minSeq - 1));
  }
  // Montevideo ships as the third suggested city: stored docs that
  // predate it gain it between the 2nd and 3rd seeded cities (by seq),
  // with a midpoint seq so nothing else has to move. Real votes and
  // nominations are untouched. If someone already nominated a city
  // named Montevideo, that entry IS Montevideo — leave it alone.
  const hasMontevideo = doc.cities.some(c => c.id === "montevideo" || slug(c.name) === "montevideo");
  if (!hasMontevideo) {
    const seeded = doc.cities.filter(c => c.seeded)
      .sort((a, b) => a.seq - b.seq);
    let mvSeq;
    if (seeded.length >= 3) {
      const lo = seeded[1].seq, hi = seeded[2].seq;
      if (hi - lo > 0.001) {
        mvSeq = lo + (hi - lo) / 2;
      } else {
        // No room between the 2nd and 3rd suggestions: renumber the
        // seeded group in its current order with wide gaps (seqs only
        // break ties within a group, so nothing else changes).
        seeded.forEach((c, i) => { c.seq = (i + 1) * 10; });
        mvSeq = 25;
      }
    } else if (seeded.length) {
      mvSeq = seeded[seeded.length - 1].seq + 1;
    } else {
      mvSeq = doc.next_seq;
    }
    doc.cities.push({
      id: MONTEVIDEO[0], name: MONTEVIDEO[1], country: MONTEVIDEO[2],
      flag: MONTEVIDEO[3], pitch: MONTEVIDEO[4],
      seeded: true, nominated_by: null, seq: mvSeq, votes: []
    });
    const maxSeq = doc.cities.reduce((m, c) => Math.max(m, c.seq), -Infinity);
    if (doc.next_seq <= maxSeq) doc.next_seq = Math.floor(maxSeq) + 1;
  }
  return doc;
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
      try { return normalize(JSON.parse(out.result)); } catch (e) { /* fall through to seed */ }
    }
    const doc = seed();
    await redisCmd(env, ["SET", KEY, JSON.stringify(doc)]);
    return doc;
  }
  if (!memDoc) {
    try {
      const fs = require("fs");
      memDoc = normalize(JSON.parse(fs.readFileSync("/tmp/ns-hub-vote.json", "utf8")));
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

// A voter matches by fid; guests carry a stable negative fid from
// localStorage, fid 0 is never a real voter.
function isSameVoter(v, user) {
  return user.fid !== 0 && v.fid === user.fid;
}

function countOf(city) {
  return (city.votes || []).length;
}

function pubCity(city, total) {
  const count = countOf(city);
  return {
    id: city.id,
    name: city.name,
    country: city.country,
    flag: city.flag || "",
    pitch: city.pitch || "",
    seeded: !!city.seeded,
    img: city.img || null,
    seq: typeof city.seq === "number" ? city.seq : 0,
    sample: false,
    nominated_by: city.nominated_by || null,
    voters: (city.votes || []).slice(0, 8),
    vote_count: count,
    pct: total > 0 ? Math.round((count / total) * 1000) / 10 : 0
  };
}

// Standings order (Ben's rule): community nominations ALWAYS rank above
// the seeded suggestion cities, regardless of vote counts. Within each
// group, order is votes descending, ties broken by insertion order
// (seq ascending) — so the pre-loaded San Blas (earliest seq) leads the
// nominations until another nomination strictly passes it in votes.
function standings(doc) {
  const total = doc.cities.reduce((s, c) => s + countOf(c), 0);
  const cities = doc.cities.map(c => pubCity(c, total))
    .sort((a, b) =>
      (a.seeded ? 1 : 0) - (b.seeded ? 1 : 0) ||
      b.vote_count - a.vote_count ||
      a.seq - b.seq ||
      a.name.localeCompare(b.name));
  return { cities, total_votes: total, sample: false };
}

function removeVoteEverywhere(doc, user) {
  for (const c of doc.cities) {
    c.votes = c.votes.filter(v => !isSameVoter(v, user));
  }
}

function slug(s) {
  return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
}

// ---------- nomination photos ----------
// When a city is nominated, auto-fetch a real photo for its card: the
// place's Wikipedia/Wikimedia image first, Openverse as a fallback.
// Stored on the city record as `img`; `img_tried` stops repeat lookups
// for places with no findable photo.
async function fetchJson(url, ms) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms || 2500);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { "User-Agent": "NSHubVote/1.0 (Farcaster mini app)" } });
    if (!r.ok) return null;
    return await r.json();
  } catch (e) { return null; } finally { clearTimeout(t); }
}

async function fetchCityImage(name, country) {
  const tries = [];
  if (country) tries.push(name + ", " + country);
  tries.push(name);
  for (const q of tries) {
    const s = await fetchJson("https://en.wikipedia.org/api/rest_v1/page/summary/" + encodeURIComponent(q.replace(/ /g, "_")), 2500);
    if (s && s.type !== "disambiguation") {
      // Use Wikipedia's own thumbnail URL exactly as given: it is sized
      // to the source image. Rewriting the width up (e.g. to 800px)
      // makes Wikimedia return HTTP 400 for small source images.
      const thumb = s.thumbnail && s.thumbnail.source;
      if (thumb) return thumb.split("?")[0];
      if (s.originalimage && s.originalimage.source) return s.originalimage.source.split("?")[0];
    }
  }
  const ov = await fetchJson("https://api.openverse.org/v1/images/?page_size=1&license_type=all&filter_dead=false&q=" + encodeURIComponent((name + " " + (country || "") + " city").trim()), 2500);
  if (ov && ov.results && ov.results[0] && ov.results[0].url) return ov.results[0].url;
  return null;
}

async function ensureImages(doc) {
  let changed = false;
  for (const c of doc.cities) {
    // img_v 2 = fetched with the fixed thumbnail logic. Anything older
    // (missing, or stored by the v1 upscaling logic that produced
    // broken 800px URLs) is re-fetched once.
    if (!c.seeded && c.img_v !== 2) {
      c.img_v = 2;
      changed = true;
      const img = await fetchCityImage(c.name, c.country);
      if (img) c.img = img;
    }
  }
  if (changed) await saveDoc(doc);
}

// ---------- handler ----------
module.exports = async (req, res) => {
  res.setHeader("Content-Type", "application/json");
  try {
    const doc = await loadDoc();

    if (req.method === "GET") {
      await ensureImages(doc);
      const out = standings(doc);
      // Server-side "your vote" recovery: the client passes its FID and
      // gets its current pick back, instead of scanning the (truncated)
      // voter lists in the browser.
      let fid = 0;
      if (req.query && req.query.fid) fid = Number(req.query.fid) || 0;
      if (!fid && req.url) {
        const m = String(req.url).match(/[?&]fid=(\d+)/);
        if (m) fid = Number(m[1]) || 0;
      }
      if (fid > 0) {
        const mine = doc.cities.find(c => (c.votes || []).some(v => Number(v.fid) === fid));
        if (mine) out.your_vote = mine.id;
      }
      res.status(200).send(JSON.stringify(out));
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
      if (typeof doc.next_seq !== "number" || !isFinite(doc.next_seq)) {
        doc.next_seq = doc.cities.reduce((m, c) => Math.max(m, typeof c.seq === "number" ? c.seq : -1), -1) + 1;
      }
      const city = {
        id,
        name,
        country,
        flag: "",
        pitch,
        seeded: false,
        nominated_by: user,
        seq: doc.next_seq++,
        votes: [user],
        img_v: 2
      };
      city.img = await fetchCityImage(name, country);
      doc.cities.push(city);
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
