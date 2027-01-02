/**
 * Encryption at rest: wraps a storage (fs.js, vercel.js) so that whoever steals the database, the files
 * or their backup reads nothing. The key never lies next to the data: it is derived from APP_SECRET, which
 * lives in the server's environment (on Vercel: Settings → Environment Variables).
 *
 *  - boxes, workshops, file names, the log of unwraps, push subscriptions: AES-256-GCM, the record keeps
 *    only what the storage needs to find it ({ code: <pseudonym>, owner, x: <ciphertext> })
 *  - uploaded files (vouchers, photos, recordings): AES-256-GCM of the whole file
 *  - gift codes: stored as a pseudonym, HMAC(key, code). A code opens a box, so a readable one in a stolen
 *    database would be as good as the gift itself. Hashes of e-mail addresses are keyed the same way.
 *  - the additional data (kind|id) ties a ciphertext to its record, so records can't be swapped around
 *
 * Not hidden: how many boxes a workshop has, sizes, numbers of views and the times of unlocking.
 * Whoever takes over the running server together with APP_SECRET can read the data, as the server itself does:
 * it has to send e-mails with links and show a box to someone who only has its code.
 *
 * Data saved before this existed is converted by itself: records at the first request (the others wait for it),
 * files a few at a time in tick(). Same format and file names in php/api.php.
 */
import { dataKeys, seal, unseal, hmac } from "../security.js";

const LOCK_MS = 5 * 60 * 1000;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const bytes = async body => (Buffer.isBuffer(body) ? body : Buffer.from(await new Response(body).arrayBuffer()));

export function sealedStorage(inner, secret, { log = console } = {}) {
  const keys = dataKeys(secret);
  const pseudonym = (kind, v) => hmac(keys.id, `${kind}|${v}`).replace(/[^A-Za-z0-9]/g, "").slice(0, 32);
  const gid = code => pseudonym("gift", code);
  const mid = hash => pseudonym("mail", hash);
  const sid = scope => (scope.startsWith("g:") ? `g:${gid(scope.slice(2))}` : scope);

  const close = (aad, value) => seal(keys.enc, aad, Buffer.from(JSON.stringify(value), "utf8")).toString("base64");
  const open = (aad, rec) => (rec?.x ? JSON.parse(unseal(keys.enc, aad, Buffer.from(rec.x, "base64")).toString("utf8")) : null);

  const giftRec = g => { const id = gid(g.code); return { code: id, owner: g.owner, x: close(`gift|${id}`, g) }; };
  const openGift = rec => (rec ? open(`gift|${rec.code}`, rec) : null);
  const shopRec = w => ({ id: w.id, x: close(`workshop|${w.id}`, w) });
  const fileRec = m => ({ id: m.id, owner: m.owner, x: close(`file|${m.id}`, m) });
  const subRec = (scope, hash, sub) => ({ x: close(`sub|${scope}|${hash}`, sub) });

  /* ---------- first contact with the data: the right key? still to be converted? ---------- */
  const mark = `v1.${pseudonym("check", "key")}`;
  let readyP = null, filesDone = false;
  const ready = () => (readyP ??= prepare().catch(err => { readyP = null; throw err; }));

  function settled(m) {
    if (!m) return false;
    if (m.split("+")[0] !== mark) {
      throw Object.assign(new Error("Data jsou zašifrovaná jiným APP_SECRET, než má tenhle server. Vrať původní hodnotu."), { code: "wrong_secret" });
    }
    filesDone = m.endsWith("+files");
    return true;
  }
  async function prepare() {
    for (let i = 0; ; i++) {
      if (settled(await inner.getMark())) return;
      if (await inner.claimMail("sealing", LOCK_MS)) break;
      if (i >= 100) throw new Error("Převod dat na šifrovaná ještě běží.");
      await sleep(300);
    }
    try {
      if (settled(await inner.getMark())) return;
      await convertRecords();
      await inner.setMark(mark);
    } finally { await inner.releaseMail("sealing"); }
  }

  /** The original is deleted only after its encrypted copy has been read back and matches */
  function verify(what, a, b) {
    if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`Převod na šifrovaná data: ${what} se po uložení liší, původní zůstává.`);
  }
  async function convertRecords() {
    let n = 0;
    for (const [id, w] of await inner.listAll("workshops")) {
      if (!w.x) { await inner.putWorkshop(shopRec(w)); verify("dílna", w, open(`workshop|${id}`, await inner.getWorkshop(id))); n++; }
      for (const { hash, ...sub } of await inner.listSubs(`w:${id}`)) if (!sub.x) await inner.addSub(`w:${id}`, hash, subRec(`w:${id}`, hash, sub));
    }
    const due = new Set(await inner.dueCodes(Number.MAX_SAFE_INTEGER));
    for (const [code, g] of await inner.listAll("gifts")) {
      if (g.x) continue;
      const id = gid(code), scope = `g:${id}`;
      await inner.deleteGift(id);                                   // half a copy from an interrupted run
      await inner.putStats(id, await inner.getStats(code));
      for (const e of (await inner.listOpens(code)).reverse()) await inner.addOpen(id, { x: close(`open|${id}`, e) });
      for (const { hash, ...sub } of await inner.listSubs(`g:${code}`)) await inner.addSub(scope, hash, subRec(scope, hash, sub));
      if (due.has(code)) await inner.setDue(id, Date.parse(g.openAt) || Date.now());
      await inner.putGift(giftRec(g));
      verify("dárek", g, openGift(await inner.getGift(id)));
      await inner.deleteGift(code);
      await inner.setDue(code, null);
      await inner.deleteSubs(`g:${code}`);
      n++;
    }
    for (const [hash, ids] of await inner.listAll("emails")) {
      if (hash.length !== 64) continue;                             // sha256 = the old, unkeyed hash
      await inner.setEmailOwners(mid(hash), ids);
      await inner.setEmailOwners(hash, []);
    }
    for (const [id, m] of await inner.listAll("files")) {
      if (m.x) continue;
      const { url, access, ...meta } = m;
      await inner.putFileMeta({ ...fileRec(meta), plain: true, url, access });   // `plain`: the file itself is still to do
      verify("soubor", meta, open(`file|${id}`, await inner.getFileMeta(id)));
      n++;
    }
    if (n) log.info?.(`Šifrování dat: převedeno ${n} záznamů.`);
  }
  /** Encrypts files saved before; stops after `budgetMs`. Returns how many are still readable in the storage. */
  async function tick(budgetMs = 0) {
    await ready();
    if (filesDone) return 0;
    const until = Date.now() + budgetMs;
    const todo = (await inner.listAll("files")).filter(([, m]) => m.plain);
    let left = todo.length;
    if (left && !(await inner.claimMail("sealing-files", LOCK_MS))) return left;
    try {
      for (const [id] of todo) {
        if (Date.now() >= until) break;
        try {
          const old = await inner.readFile(id);
          if (old) {
            const buf = await bytes(old.body);
            await inner.replaceFile(id, seal(keys.enc, `body|${id}`, buf), back => unseal(keys.enc, `body|${id}`, back).equals(buf));
          } else log.error?.(`Šifrování souborů: soubor ${id} v úložišti chybí.`);
          left--;
        } catch (err) { log.error?.(`Šifrování souborů: ${err.message}`); }          // the readable one stays, next time again
      }
    } finally { if (todo.length) await inner.releaseMail("sealing-files"); }
    if (!left) { await inner.setMark(`${mark}+files`); filesDone = true; }
    return left;
  }

  return {
    tick,
    /* workshops */
    async getWorkshop(id) { await ready(); return open(`workshop|${id}`, await inner.getWorkshop(id)); },
    async putWorkshop(w) { await ready(); await inner.putWorkshop(shopRec(w)); },
    async deleteWorkshop(id) { await ready(); await inner.deleteWorkshop(id); },
    async getKeyOwner(hash) { await ready(); return inner.getKeyOwner(hash); },          // sha256 of 192 random bits: nothing to guess
    async setKeyOwner(hash, id) { await ready(); await inner.setKeyOwner(hash, id); },
    async deleteKeyOwner(hash) { await ready(); await inner.deleteKeyOwner(hash); },
    async getEmailOwners(hash) { await ready(); return inner.getEmailOwners(mid(hash)); },
    async setEmailOwners(hash, ids) { await ready(); await inner.setEmailOwners(mid(hash), ids); },
    async claimMail(hash, gapMs) { return inner.claimMail(mid(hash), gapMs); },
    async releaseMail(hash) { await inner.releaseMail(mid(hash)); },

    /* gifts */
    async listGiftsByOwner(owner) { await ready(); return (await inner.listGiftsByOwner(owner)).map(openGift); },
    async countGiftsByOwner(owner) { await ready(); return inner.countGiftsByOwner(owner); },
    async getGift(code) { await ready(); return openGift(await inner.getGift(gid(code))); },
    async putGift(g) { await ready(); await inner.putGift(giftRec(g)); },
    async deleteGift(code) { await ready(); await inner.deleteGift(gid(code)); },

    /* notifications */
    async setDue(code, ms) { await ready(); await inner.setDue(gid(code), ms); },
    async dueCodes(nowMs) {
      await ready();
      const out = [];
      for (const id of await inner.dueCodes(nowMs)) {
        const g = openGift(await inner.getGift(id));
        if (g) out.push(g.code); else await inner.setDue(id, null);
      }
      return out;
    },
    async claimDue(code) { await ready(); return inner.claimDue(gid(code)); },
    async addSub(scope, hash, sub) { await ready(); await inner.addSub(sid(scope), hash, subRec(sid(scope), hash, sub)); },
    async listSubs(scope) {
      await ready();
      return (await inner.listSubs(sid(scope))).map(({ hash, ...rec }) => ({ hash, ...open(`sub|${sid(scope)}|${hash}`, rec) }));
    },
    async removeSub(scope, hash) { await ready(); await inner.removeSub(sid(scope), hash); },
    async deleteSubs(scope) { await ready(); await inner.deleteSubs(sid(scope)); },
    async putInbox(hash, msg) { await ready(); await inner.putInbox(hash, { x: close(`inbox|${hash}`, msg) }); },
    async getInbox(hash) { await ready(); return open(`inbox|${hash}`, await inner.getInbox(hash)); },

    /* stats */
    async bumpStats(code, kind, at) { await ready(); return inner.bumpStats(gid(code), kind, at); },
    async getStats(code) { await ready(); return inner.getStats(gid(code)); },
    async getStatsMany(codes) { await ready(); return inner.getStatsMany(codes.map(gid)); },
    async addOpen(code, entry) { await ready(); await inner.addOpen(gid(code), { x: close(`open|${gid(code)}`, entry) }); },
    async listOpens(code) { await ready(); return (await inner.listOpens(gid(code))).map(rec => open(`open|${gid(code)}`, rec)); },

    /* files */
    async saveFile(meta, buf) { await ready(); await inner.saveFile(fileRec(meta), seal(keys.enc, `body|${meta.id}`, buf)); },
    async getFileMeta(id) { await ready(); return open(`file|${id}`, await inner.getFileMeta(id)); },
    async listFilesByOwner(owner) { await ready(); return (await inner.listFilesByOwner(owner)).map(rec => open(`file|${rec.id}`, rec)); },
    async readFile(id) {
      await ready();
      const r = await inner.readFile(id);
      if (!r) return null;
      const meta = open(`file|${id}`, r.meta);
      return { meta, body: r.meta.plain ? r.body : unseal(keys.enc, `body|${id}`, await bytes(r.body)) };
    },
    async deleteFile(id) { await ready(); await inner.deleteFile(id); }
  };
}
