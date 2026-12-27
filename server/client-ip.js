// The visitor's IP address, for the log of unwraps. Forwarded headers are believed only when they come from
// our own reverse proxy: anyone can send them, so only the last address (added by that proxy) counts.
const clean = ip => String(ip || "").trim().replace(/^::ffff:(?=\d+\.)/i, "").replace(/%.*$/, "");
const isPrivate = ip => /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|::1$|f[cd][0-9a-f]{2}:|fe80:)/i.test(ip);

/** Node's http request (own server, possibly behind nginx / Caddy) */
export function ipFromNode(req) {
  const peer = clean(req.socket?.remoteAddress);
  const last = clean(String(req.headers["x-forwarded-for"] || "").split(",").pop());
  return last && (!peer || isPrivate(peer)) ? last : peer;
}

/** Vercel sets these headers itself (a visitor can't forge them) and adds a rough place */
export function visitorFromVercel(request) {
  const h = request.headers;
  let city = "";
  try { city = decodeURIComponent(h.get("x-vercel-ip-city") || ""); } catch { /* unreadable name */ }
  return {
    ip: clean(h.get("x-real-ip") || (h.get("x-forwarded-for") || "").split(",")[0]),
    place: [city, h.get("x-vercel-ip-country")].filter(Boolean).join(", ")
  };
}
