// Vote for the Next NS Hub — share page for vote casts.
// GET /api/share → a tiny HTML page whose fc:miniapp embed image is the
// standings card (/api/card) and whose button launches the app. A cast
// embedding this URL shows ONE picture — the standings card — and tapping
// anywhere on it opens the ballot.

module.exports = (req, res) => {
  const host = req.headers.host || "ns-hub-vote.vercel.app";
  const origin = "https://" + host;
  const cardUrl = origin + "/api/card";
  const embed = {
    version: "1",
    imageUrl: cardUrl,
    button: {
      title: "Vote for your city",
      action: {
        type: "launch_miniapp",
        name: "Vote for the Next NS Hub",
        url: origin + "/",
        splashImageUrl: origin + "/splash.png",
        splashBackgroundColor: "#855DCD"
      }
    }
  };
  const html = "<!doctype html><html><head><meta charset=\"utf-8\">" +
    "<title>Vote for the Next NS Hub</title>" +
    "<meta property=\"og:title\" content=\"Vote for the Next NS Hub\">" +
    "<meta property=\"og:description\" content=\"Forest City was first. Astana is now. Vote on where Network School goes next.\">" +
    "<meta property=\"og:image\" content=\"" + cardUrl + "\">" +
    "<meta name=\"fc:miniapp\" content='" + JSON.stringify(embed) + "'>" +
    "</head><body style=\"font-family:sans-serif;background:#855DCD;color:#fff;display:flex;align-items:center;justify-content:center;height:100vh;margin:0\">" +
    "<p>Open the ballot and vote for your city.</p></body></html>";
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "public, s-maxage=300, stale-while-revalidate=3600");
  res.status(200).send(html);
};
