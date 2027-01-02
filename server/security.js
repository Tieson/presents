import crypto from "node:crypto";

const ITER = 210000;

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.pbkdf2Sync(String(pw), salt, ITER, 32, "sha256");
  return `pbkdf2_sha256$${ITER}$${salt.toString("base64")}$${hash.toString("base64")}`;
}

export function verifyPassword(pw, stored) {
  if (!stored || typeof stored !== "string") return false;
  const [algo, iter, saltB64, hashB64] = stored.split("$");
  if (algo !== "pbkdf2_sha256") return false;
  const expected = Buffer.from(hashB64, "base64");
  const got = crypto.pbkdf2Sync(String(pw), Buffer.from(saltB64, "base64"), Number(iter), expected.length, "sha256");
  return got.length === expected.length && crypto.timingSafeEqual(got, expected);
}

export function normalizePassword(pw) {
  return String(pw ?? "").trim().toLowerCase();
}

const b64url = buf => Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export function hmac(secret, data) {
  return b64url(crypto.createHmac("sha256", secret).update(data).digest());
}

export function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** token = "<exp>.<sig>" ; sig = HMAC(secret, scope|exp) */
export function signToken(secret, scope, ttlSec) {
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  return `${exp}.${hmac(secret, `${scope}|${exp}`)}`;
}

export function checkToken(secret, scope, token) {
  if (!token || typeof token !== "string") return false;
  const [expStr, sig] = token.split(".");
  const exp = Number(expStr);
  if (!exp || exp < Date.now() / 1000) return false;
  return safeEqual(sig || "", hmac(secret, `${scope}|${exp}`));
}

export function randomId(bytes = 9) {
  return b64url(crypto.randomBytes(bytes));
}

/* Memorable codes built from Czech-friendly syllables: "bekalo-mitusa" */
const CONS = "bdhjklmnprstvz";
const VOW = "aeiou";
function word(n) {
  let w = "";
  for (let i = 0; i < n; i++) {
    w += CONS[crypto.randomInt(CONS.length)] + VOW[crypto.randomInt(VOW.length)];
  }
  return w;
}
export function generateCode() {
  return `${word(3)}-${word(3)}`;
}

/** Accepts "Bekalo Mitusa", "bekalomitusa", "bekalo-mitusa" → "bekalo-mitusa" */
export function normalizeCode(raw) {
  const s = String(raw ?? "").toLowerCase().replace(/[^a-z]/g, "");
  if (!/^[a-z]{12}$/.test(s)) return null;
  return `${s.slice(0, 6)}-${s.slice(6)}`;
}

/* ---------- workshop keys ---------- */

/** Secret key for a workshop: 24 random bytes → 32 url-safe characters */
export function generateKey() {
  return b64url(crypto.randomBytes(24));
}
export const isKeyShaped = k => typeof k === "string" && /^[A-Za-z0-9_-]{32}$/.test(k);

export function sha256hex(s) {
  return crypto.createHash("sha256").update(String(s)).digest("hex");
}

/** AES-256-GCM with a key derived from APP_SECRET. Output: base64(iv[12] | tag[16] | ciphertext).
    Same format as php/api.php (openssl aes-256-gcm), so data moves between backends. */
function aesKey(secret) {
  return crypto.createHash("sha256").update(`xd-key-enc|${secret}`).digest();
}
export function encrypt(secret, plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", aesKey(secret), iv);
  const ct = Buffer.concat([c.update(String(plain), "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64");
}
export function decrypt(secret, data) {
  try {
    const buf = Buffer.from(String(data), "base64");
    const d = crypto.createDecipheriv("aes-256-gcm", aesKey(secret), buf.subarray(0, 12));
    d.setAuthTag(buf.subarray(12, 28));
    return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString("utf8");
  } catch { return null; }
}

/* ---------- encryption at rest (server/storage/sealed.js, php/api.php) ---------- */

/** Two independent keys from APP_SECRET: one encrypts, the other turns gift codes into pseudonyms */
export function dataKeys(secret) {
  const derive = use => crypto.createHmac("sha256", secret).update(use).digest();
  return { enc: derive("xd-data-enc-v1"), id: derive("xd-data-id-v1") };
}
/** AES-256-GCM: iv[12] | tag[16] | ciphertext. `aad` says what the data belongs to and must match when reading. */
export function seal(key, aad, buf) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key, iv).setAAD(Buffer.from(aad, "utf8"));
  const ct = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]);
}
export function unseal(key, aad, buf) {
  const d = crypto.createDecipheriv("aes-256-gcm", key, buf.subarray(0, 12), { authTagLength: 16 }).setAAD(Buffer.from(aad, "utf8"));
  d.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]);
}
