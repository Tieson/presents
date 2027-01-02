/**
 * Serverless storage for Vercel:
 *  - data in Upstash Redis (REST API; Vercel Marketplace → Upstash / "KV").
 *    Keys start with `keyPrefix` (REDIS_KEY_PREFIX, default "xd:"), so the database can be shared.
 *      xd:workshops  hash  id → workshop JSON
 *      xd:keys       hash  sha256(secret key) → workshop id
 *      xd:emails     hash  sha256(e-mail) → JSON array of workshop ids (access by e-mail)
 *      xd:mailed:<h> string, expires by itself: an access e-mail went to this address a moment ago
 *      xd:gifts      hash  code → box JSON          xd:own:<id>   set of the workshop's box codes
 *      xd:files      hash  id → file meta JSON      xd:ownf:<id>  set of the workshop's file ids
 *      xd:stats:<code> hash  views, opens, firstViewAt, lastViewAt, firstOpenAt, lastOpenAt
 *                     (separate from the box, so a visit never overwrites the creator's edit)
 *      xd:opens:<code> list  log of unwraps (JSON: time, IP, browser), newest first, at most OPENS_KEPT
 *      xd:due        zset  code → unlock time (ms): boxes that still have to notify when they unlock
 *      xd:subs:<scope> hash sha256(endpoint) → push subscription JSON   (scope g:<code> | w:<workshop id>)
 *      xd:inbox      hash  sha256(endpoint) → last notification text for the service worker
 *      xd:sealed     string, says the data is encrypted and with which key
 *  - uploaded files in a *private* Vercel Blob store; they always go through the API after
 *    the password + unlock check, the blob URL never reaches the browser.
 *    (BLOB_ACCESS=public works for a public store too.)
 *
 * sealed.js sits on top: the JSON above then holds only ids and a ciphertext (`x`), every box code is
 * a pseudonym and every blob is encrypted. Files from before have `plain` in their meta until converted.
 */
const OPENS_KEPT = 200;

export function vercelStorage({ redisUrl, redisToken, blobToken, blobAccess = "private", keyPrefix = "xd:", blobImpl = null }) {
  if (!redisUrl || !redisToken) throw new Error("Missing Upstash Redis env (UPSTASH_REDIS_REST_URL / _TOKEN or KV_REST_API_URL / _TOKEN)");

  async function redis(...cmd) {
    const r = await fetch(redisUrl, {
      method: "POST",
      headers: { authorization: `Bearer ${redisToken}`, "content-type": "application/json" },
      body: JSON.stringify(cmd)
    });
    const data = await r.json();
    if (data.error) throw new Error(`Redis: ${data.error}`);
    return data.result;
  }
  const parse = v => (v ? JSON.parse(v) : null);
  /** several commands in one round trip (Upstash /pipeline) */
  async function pipeline(cmds) {
    if (!cmds.length) return [];
    const r = await fetch(redisUrl.replace(/\/+$/, "") + "/pipeline", {
      method: "POST",
      headers: { authorization: `Bearer ${redisToken}`, "content-type": "application/json" },
      body: JSON.stringify(cmds)
    });
    const data = await r.json();
    if (!Array.isArray(data)) throw new Error(`Redis: ${data?.error || "pipeline"}`);
    return data.map(d => { if (d.error) throw new Error(`Redis: ${d.error}`); return d.result; });
  }
  /** HGETALL → object (Upstash returns a flat [k, v, k, v] list) */
  const hash = list => { const o = {}; for (let i = 0; i + 1 < (list || []).length; i += 2) o[list[i]] = list[i + 1]; return o; };
  const statsOf = h => ({
    views: Number(h.views) || 0, opens: Number(h.opens) || 0,
    firstViewAt: h.firstViewAt || null, lastViewAt: h.lastViewAt || null,
    firstOpenAt: h.firstOpenAt || null, lastOpenAt: h.lastOpenAt || null
  });
  const K = name => keyPrefix + name;     // every Redis key goes through here (shared databases)

  let blobMod;
  const blob = async () => blobImpl || (blobMod ??= await import("@vercel/blob"));   // blobImpl: tests only

  return {
    /* encryption at rest: what sealed.js needs to convert older data */
    async getMark() { return (await redis("GET", K("sealed"))) || null; },
    async setMark(v) { await redis("SET", K("sealed"), v); },
    /** kind: workshops | gifts | files | emails → [[id, record], …] */
    async listAll(kind) { return Object.entries(hash(await redis("HGETALL", K(kind)))).map(([k, v]) => [k, parse(v)]); },

    /* workshops */
    async getWorkshop(id) { return parse(await redis("HGET", K("workshops"), id)); },
    async putWorkshop(w) { await redis("HSET", K("workshops"), w.id, JSON.stringify(w)); },
    async deleteWorkshop(id) {
      await redis("HDEL", K("workshops"), id);
      await redis("DEL", K(`own:${id}`), K(`ownf:${id}`));
    },
    async getKeyOwner(hash) { return (await redis("HGET", K("keys"), hash)) || null; },
    async setKeyOwner(hash, id) { await redis("HSET", K("keys"), hash, id); },
    async deleteKeyOwner(hash) { await redis("HDEL", K("keys"), hash); },
    async getEmailOwners(hash) { return parse(await redis("HGET", K("emails"), hash)) || []; },
    async setEmailOwners(hash, ids) {
      if (ids.length) await redis("HSET", K("emails"), hash, JSON.stringify(ids));
      else await redis("HDEL", K("emails"), hash);
    },
    async claimMail(hash, gapMs) { return (await redis("SET", K(`mailed:${hash}`), 1, "NX", "PX", gapMs)) === "OK"; },   // only one caller wins
    async releaseMail(hash) { await redis("DEL", K(`mailed:${hash}`)); },

    /* gifts */
    async listGiftsByOwner(owner) {
      const codes = (await redis("SMEMBERS", K(`own:${owner}`))) || [];
      if (!codes.length) return [];
      const vals = await redis("HMGET", K("gifts"), ...codes);
      return vals.map(parse).filter(g => g && g.owner === owner);
    },
    async countGiftsByOwner(owner) { return Number(await redis("SCARD", K(`own:${owner}`))) || 0; },
    async getGift(code) { return parse(await redis("HGET", K("gifts"), code)); },
    async putGift(g) {
      await redis("HSET", K("gifts"), g.code, JSON.stringify(g));
      if (g.owner) await redis("SADD", K(`own:${g.owner}`), g.code);
    },
    async deleteGift(code) {
      const g = await this.getGift(code);
      await redis("HDEL", K("gifts"), code);
      await redis("DEL", K(`stats:${code}`), K(`opens:${code}`));
      if (g?.owner) await redis("SREM", K(`own:${g.owner}`), code);
    },

    /* notifications */
    async setDue(code, ms) { if (ms == null) await redis("ZREM", K("due"), code); else await redis("ZADD", K("due"), ms, code); },
    async dueCodes(nowMs) { return (await redis("ZRANGEBYSCORE", K("due"), "-inf", nowMs)) || []; },
    async claimDue(code) { return Number(await redis("ZREM", K("due"), code)) === 1; },   // only one caller wins
    async addSub(scope, hash, sub) { await redis("HSET", K(`subs:${scope}`), hash, JSON.stringify(sub)); },
    async listSubs(scope) { const h = hash(await redis("HGETALL", K(`subs:${scope}`))); return Object.entries(h).map(([k, v]) => ({ hash: k, ...JSON.parse(v) })); },
    async removeSub(scope, hash) { await redis("HDEL", K(`subs:${scope}`), hash); await redis("HDEL", K("inbox"), hash); },
    async deleteSubs(scope) {
      const subs = await this.listSubs(scope);
      for (const s of subs) await redis("HDEL", K("inbox"), s.hash);
      await redis("DEL", K(`subs:${scope}`));
    },
    async putInbox(hash, msg) { await redis("HSET", K("inbox"), hash, JSON.stringify(msg)); },
    async getInbox(hash) { return parse(await redis("HGET", K("inbox"), hash)); },

    /* stats */
    async bumpStats(code, kind, at) {
      const k = K(`stats:${code}`), f = kind === "open" ? "Open" : "View";
      const [n] = await pipeline([["HINCRBY", k, kind === "open" ? "opens" : "views", 1], ["HSETNX", k, `first${f}At`, at], ["HSET", k, `last${f}At`, at]]);
      return Number(n);                     // the new count (1 = the very first)
    },
    async getStats(code) { return statsOf(hash(await redis("HGETALL", K(`stats:${code}`)))); },
    async putStats(code, s) { await pipeline(Object.entries(s).filter(([, v]) => v).map(([f, v]) => ["HSET", K(`stats:${code}`), f, v])); },
    async getStatsMany(codes) { return (await pipeline(codes.map(c => ["HGETALL", K(`stats:${c}`)]))).map(r => statsOf(hash(r))); },

    async addOpen(code, entry) { await pipeline([["LPUSH", K(`opens:${code}`), JSON.stringify(entry)], ["LTRIM", K(`opens:${code}`), 0, OPENS_KEPT - 1]]); },
    async listOpens(code) { return ((await redis("LRANGE", K(`opens:${code}`), 0, OPENS_KEPT - 1)) || []).map(parse); },

    /* files */
    async putBlob(meta, buf) {
      const { put } = await blob();
      const sealed = meta.x && !meta.plain, type = sealed ? "application/octet-stream" : meta.type || "application/pdf";
      const ext = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" }[type] || "pdf";
      const name = sealed ? `files/${meta.id}.bin` : `${ext === "pdf" ? "vouchers" : "photos"}/${meta.id}.${ext}`;
      const res = await put(name, buf, { access: blobAccess, addRandomSuffix: true, contentType: type, token: blobToken });
      return { ...meta, url: res.url, access: blobAccess };
    },
    async readBlob({ url, access }) {
      const { get } = await blob();
      const r = await get(url, { access: access || blobAccess, token: blobToken });
      return r && r.statusCode === 200 ? r.stream : null;
    },
    async dropBlob({ url }) {
      const { del } = await blob();
      try { await del(url, { token: blobToken }); } catch { /* already gone */ }
    },
    async saveFile(meta, buf) {
      await this.putFileMeta(await this.putBlob(meta, buf));
      if (meta.owner) await redis("SADD", K(`ownf:${meta.owner}`), meta.id);
    },
    async putFileMeta(meta) { await redis("HSET", K("files"), meta.id, JSON.stringify(meta)); },
    /** swaps a readable file for its encrypted version; `check` gets what was really written */
    async replaceFile(id, buf, check) {
      const old = await this.getFileMeta(id);
      if (!old?.plain) return;
      const { plain, ...meta } = old, next = await this.putBlob(meta, buf);
      const back = await this.readBlob(next);
      if (!back || !check(Buffer.from(await new Response(back).arrayBuffer()))) { await this.dropBlob(next); throw new Error(`soubor ${id} se po zašifrování liší`); }
      if (!(await this.getFileMeta(id))) { await this.dropBlob(next); return; }      // deleted meanwhile
      await this.putFileMeta(next);
      await this.dropBlob(old);
    },
    async getFileMeta(id) { return parse(await redis("HGET", K("files"), id)); },
    async listFilesByOwner(owner) {
      const ids = (await redis("SMEMBERS", K(`ownf:${owner}`))) || [];
      if (!ids.length) return [];
      return (await redis("HMGET", K("files"), ...ids)).map(parse).filter(Boolean);
    },
    async readFile(id) {
      const meta = await this.getFileMeta(id);
      if (!meta?.url) return null;
      const body = await this.readBlob(meta);
      return body && { meta, body };
    },
    async deleteFile(id) {
      const meta = await this.getFileMeta(id);
      if (meta?.url) await this.dropBlob(meta);
      await redis("HDEL", K("files"), id);
      if (meta?.owner) await redis("SREM", K(`ownf:${meta.owner}`), id);
    }
  };
}
