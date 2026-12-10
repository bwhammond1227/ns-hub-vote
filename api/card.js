// Vote for the Next NS Hub — standings share card.
// GET /api/card → 1200x800 PNG: the current top 3 cities with vote bars and
// counts, plus a "Vote for your city" pill at the bottom. Used as the single
// image embed when someone casts their vote; tapping it opens the app (the
// cast embeds /api/share, whose embed image is this card).
// The top 3 come straight from /api/votes order, which ranks community
// nominations above the seeded suggestion cities — same as the ballot.

// @vercel/og is ESM-only: loaded with a dynamic import inside the handler.

function h(type, style, children, extra) {
  const props = { style: style || {} };
  if (children !== undefined) props.children = children;
  if (extra) Object.assign(props, extra);
  return { type, props };
}

const PURPLE = "#855DCD";
const DEEP = "#5B3DF0";

function barRow(city, rank, max) {
  const w = max > 0 ? Math.max(4, Math.round((city.vote_count / max) * 100)) : 0;
  return h("div", { display: "flex", flexDirection: "column", marginTop: rank === 0 ? 0 : 30 }, [
    h("div", { display: "flex", alignItems: "center", gap: 16 }, [
      h("div", { fontSize: 44 }, city.flag || "📍"),
      h("div", { fontSize: 46, fontWeight: 800, display: "flex" },
        city.name + (city.country ? ", " + city.country : "")),
      h("div", { fontSize: 34, fontWeight: 700, color: "rgba(255,255,255,0.92)", marginLeft: "auto", display: "flex" },
        city.vote_count + " votes · " + (city.pct < 1 && city.pct > 0 ? "<1" : Math.round(city.pct)) + "%")
    ]),
    h("div", {
      display: "flex", marginTop: 12, height: 22, borderRadius: 999,
      background: "rgba(255,255,255,0.25)", width: "100%"
    }, [
      h("div", { height: 22, borderRadius: 999, background: "#fff", width: w + "%" }, "")
    ])
  ]);
}

module.exports = async (req, res) => {
  const { ImageResponse } = await import("@vercel/og");
  const host = req.headers.host || "ns-hub-vote.vercel.app";
  const origin = (host.startsWith("localhost") || host.startsWith("127.")) ? "http://" + host : "https://" + host;

  let cities = [];
  let total = 0;
  try {
    const r = await fetch(origin + "/api/votes");
    const data = await r.json();
    if (data && data.cities) { cities = data.cities; total = data.total_votes || 0; }
  } catch (e) { /* render the generic card */ }

  const top = cities.slice(0, 3);
  // Bars scale to the largest count in the top 3 (not necessarily the
  // first row: a 1-vote nomination can rank above a 50-vote suggestion).
  const max = top.length ? Math.max.apply(null, top.map(c => c.vote_count)) : 0;

  const tree = h("div", {
    width: 1200, height: 800, display: "flex", flexDirection: "column",
    background: "linear-gradient(135deg, " + PURPLE + ", " + DEEP + ")",
    color: "#fff", padding: "54px 64px", fontFamily: "sans-serif"
  }, [
    h("div", { display: "flex", alignItems: "center", justifyContent: "space-between" }, [
      h("div", { fontSize: 30, fontWeight: 700, letterSpacing: 2 }, "VOTE FOR THE NEXT NS HUB"),
      h("div", { fontSize: 26, color: "rgba(255,255,255,0.9)", display: "flex" },
        total ? total + " votes so far" : "Voting is open")
    ]),
    h("div", { fontSize: 40, fontWeight: 600, color: "rgba(255,255,255,0.92)", marginTop: 10, display: "flex" },
      "Forest City was first. Astana is now. Where next?"),
    h("div", { display: "flex", flexDirection: "column", marginTop: 48 },
      top.length ? top.map((c, i) => barRow(c, i, max))
        : [h("div", { fontSize: 40, display: "flex" }, "The ballot is open — be the first vote.")]),
    h("div", { display: "flex", marginTop: "auto" }, [
      h("div", {
        background: "#fff", color: DEEP, fontSize: 32, fontWeight: 800,
        padding: "16px 44px", borderRadius: 999, display: "flex"
      }, "Vote for your city")
    ])
  ]);

  const img = new ImageResponse(tree, { width: 1200, height: 800 });
  const buf = Buffer.from(await img.arrayBuffer());
  res.setHeader("Content-Type", "image/png");
  res.setHeader("Cache-Control", "public, s-maxage=300, stale-while-revalidate=3600");
  res.status(200).send(buf);
};
