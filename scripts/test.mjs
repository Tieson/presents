// npm test           → all parts side by side, each in its own process:
//                        files   API over the file storage          redis   API over Redis + Blob (in-memory fakes)
//                        mail    e-mails over SMTP                  notify  cron, ring, Web Push
//                        sealed  encryption at rest, conversion     php     the PHP backend (when php is installed)
// npm test -- files  → just the named parts
// npm test -- <url>  → runs the same tests against any running backend (e.g. PHP)
// npm test -- <url> --mail 2525  → also the e-mail tests; the backend must send SMTP to 127.0.0.1:2525,
//                      have APP_URL=https://darky.example.cz and a 1 s gap between e-mails (MAIL_GAP_SECONDS=1)
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { run } from "../tests/api.mjs";
import { runMail, smtpSink, MAIL_APP_URL } from "../tests/mail.mjs";
import { runNotify, pushSink } from "../tests/notify.mjs";
import { fill, readBack, spy } from "../tests/sealed.mjs";

const args = process.argv.slice(2);
const url = args.find(a => /^https?:/.test(a));
const mailPort = args.includes("--mail") ? Number(args[args.indexOf("--mail") + 1] || 2525) : 0;
// --notify <smtpPort>:<pushPort>:<VAPID public key>  (backend: SMTP → smtpPort, PUSH_TEST_SINK=http://127.0.0.1:<pushPort>/, CRON_SECRET=cron-test)
const notifyArg = args.includes("--notify") ? args[args.indexOf("--notify") + 1].split(":") : null;
const PARTS = ["files", "redis", "mail", "notify", "sealed", "php"];
const parts = PARTS.filter(p => args.includes(p)), on = p => parts.includes(p);
let failedTotal = 0;

async function suite(label, base, fn = run) {
  console.log(`\n${label} – ${base}\n`);
  const { passed, failed } = await fn(base);
  console.log(`\n${passed} prošlo, ${failed} selhalo`);
  failedTotal += failed;
}
const listen = srv => new Promise(r => srv.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${srv.address().port}`)));

if (url) {
  await suite("API testy", url);
  if (mailPort) {
    const sink = await smtpSink(mailPort);
    await suite(`E-maily (SMTP sink na portu ${mailPort})`, url, b => runMail(b, sink));
    sink.close();
  }
  if (notifyArg) {
    const [mp, pp, publicKey] = notifyArg;
    const mail = await smtpSink(Number(mp)), push = await pushSink(Number(pp));
    await suite("Upozornění (e-mail + Web Push)", url, b => runNotify(b, { mail, push, publicKey }));
    mail.close(); push.close();
  }
} else if (parts.length !== 1) {
  const { spawn } = await import("node:child_process");
  const runs = (parts.length ? parts : PARTS).map(p => new Promise(done => {
    const c = spawn(process.execPath, [process.argv[1], p]); let out = "";
    for (const s of [c.stdout, c.stderr]) s.on("data", d => { out += d; });
    c.on("close", status => done({ p, out, status }));
  }));
  for (const r of runs) { const { p, out, status } = await r; process.stdout.write(`\n=== ${p} ===\n${out}`); if (status) { failedTotal++; console.log(`\n✗ část „${p}“ selhala`); } }
  console.log(failedTotal ? "" : "\nVšechny části prošly.");
} else {
  process.env.APP_SECRET = "test-secret-0123456789";
  const { createApp, apiPath } = await import("../server/app.js");
  const { fsStorage } = await import("../server/storage/fs.js");
  const { vercelStorage } = await import("../server/storage/vercel.js");
  const { sha256hex } = await import("../server/security.js");
  const { sealedStorage } = await import("../server/storage/sealed.js");
  const { ipFromNode, visitorFromVercel } = await import("../server/client-ip.js");
  const { Readable } = await import("node:stream");

  // minimal Node http → Web handler bridge for an explicit app instance
  const serve = app => http.createServer(async (req, res) => {
    const u = new URL(req.url, "http://localhost");
    const r = await app(new Request(u, { method: req.method, headers: req.headers, body: ["GET", "HEAD"].includes(req.method) ? undefined : Readable.toWeb(req), duplex: "half" }), apiPath(u.href), { ip: ipFromNode(req) });
    const h = {}; r.headers.forEach((v, k) => { h[k] = v; });
    res.writeHead(r.status, h);
    if (r.body) Readable.fromWeb(r.body).pipe(res); else res.end();
  });

  const check = (ok, msg) => { console.log((ok ? "  ✓ " : "  ✗ ") + msg); if (!ok) failedTotal++; };
  const SECRET = process.env.APP_SECRET, quiet = { info() {}, error() {} };
  const sealed = (inner, secret = SECRET) => sealedStorage(inner, secret, { log: quiet });

  // 1) file storage
  if (on("files")) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "xd-test-"));
    const s1 = serve(createApp({ storage: sealed(fsStorage(tmp)), secret: SECRET }));
    await suite("Node + souborové úložiště", await listen(s1));
    s1.close(); fs.rmSync(tmp, { recursive: true, force: true });
  }

  // a fake Upstash REST endpoint + fake Blob
  const hashes = new Map(), sets = new Map(), lists = new Map();
  const H = k => hashes.get(k) ?? hashes.set(k, new Map()).get(k);
  const S = k => sets.get(k) ?? sets.set(k, new Set()).get(k);
  const zsets = new Map();
  const Z = k => zsets.get(k) ?? zsets.set(k, new Map()).get(k);
  const strings = new Map(), values = new Map();         // SET NX PX (locks) | plain SET
  function exec([cmd, key, ...a]) {
    switch (cmd) {
      case "SET": {                                   // SET key value NX PX ms
        if (a.length === 1) { values.set(key, String(a[0])); return "OK"; }
        if ((strings.get(key) || 0) > Date.now()) return null;
        strings.set(key, Date.now() + Number(a[3])); return "OK";
      }
      case "GET": return values.get(key) ?? null;
      case "HGET": return H(key).get(a[0]) ?? null;
      case "HSET": H(key).set(a[0], String(a[1])); return 1;
      case "HSETNX": if (H(key).has(a[0])) return 0; H(key).set(a[0], String(a[1])); return 1;
      case "HINCRBY": { const v = Number(H(key).get(a[0]) || 0) + Number(a[1]); H(key).set(a[0], String(v)); return v; }
      case "HGETALL": return [...(hashes.get(key) || new Map())].flat();
      case "HDEL": return H(key).delete(a[0]) ? 1 : 0;
      case "HMGET": return a.map(f => H(key).get(f) ?? null);
      case "SADD": S(key).add(a[0]); return 1;
      case "SREM": return S(key).delete(a[0]) ? 1 : 0;
      case "SMEMBERS": return [...S(key)];
      case "SCARD": return S(key).size;
      case "ZADD": { const z = Z(key); z.set(a[1], Number(a[0])); return 1; }
      case "ZREM": return Z(key).delete(a[0]) ? 1 : 0;
      case "ZRANGEBYSCORE": { const max = a[1] === "+inf" ? Infinity : Number(a[1]); return [...Z(key)].filter(([, sc]) => sc >= Number(a[0] === "-inf" ? -Infinity : a[0]) && sc <= max).sort((x, y) => x[1] - y[1]).map(([m]) => m); }
      case "LPUSH": lists.set(key, [String(a[0]), ...(lists.get(key) || [])]); return lists.get(key).length;
      case "LTRIM": lists.set(key, (lists.get(key) || []).slice(Number(a[0]), Number(a[1]) + 1)); return "OK";
      case "LRANGE": return (lists.get(key) || []).slice(Number(a[0]), Number(a[1]) + 1);
      case "DEL": for (const k of [key, ...a]) { hashes.delete(k); sets.delete(k); zsets.delete(k); lists.delete(k); strings.delete(k); values.delete(k); } return 1;
      default: throw new Error(`unsupported ${cmd}`);
    }
  }
  // drop empty hashes/sets, like Redis does
  const tidy = () => { for (const m of [hashes, sets, zsets]) for (const [k, v] of m) if (!v.size) m.delete(k); };
  const redisSrv = http.createServer((req, res) => {
    let body = ""; req.on("data", c => body += c); req.on("end", () => {
      const parsed = JSON.parse(body);
      try {
        if (req.url.endsWith("/pipeline")) res.end(JSON.stringify(parsed.map(c => ({ result: exec(c) }))));
        else res.end(JSON.stringify({ result: exec(parsed) }));
      } catch (e) { res.end(JSON.stringify({ error: e.message })); }
      tidy();
    });
  });
  const redisUrl = await listen(redisSrv);
  const blobs = new Map();
  const blobImpl = {
    put: async (p, buf) => { const url = `blob://${p}-${Math.random().toString(36).slice(2)}`; blobs.set(url, Buffer.from(buf)); return { url }; },
    get: async url => blobs.has(url) ? { statusCode: 200, stream: Readable.toWeb(Readable.from([blobs.get(url)])) } : null,
    del: async url => { blobs.delete(url); }
  };

  // 2) Vercel storage
  if (on("redis")) {
  const s2 = serve(createApp({ storage: sealed(vercelStorage({ redisUrl, redisToken: "t", blobImpl, keyPrefix: "present:" })), secret: SECRET }));
  // record every key the app touches, to prove it stays inside its namespace in a shared database
  const touched = new Set();
  redisSrv.prependListener("request", req => { let b = ""; req.on("data", c => b += c); req.on("end", () => { try {
    const p = JSON.parse(b);
    for (const [cmd, k, ...rest] of req.url.endsWith("/pipeline") ? p : [p]) { touched.add(k); if (cmd === "DEL") rest.forEach(x => touched.add(x)); }
  } catch {} }); });
  await suite("Node + Vercel úložiště (Redis/Blob v paměti, prefix klíčů present:)", await listen(s2));
  const leftovers = [...hashes.values()].reduce((n, m) => n + m.size, 0) + [...sets.values()].reduce((n, s) => n + s.size, 0) + [...zsets.values()].reduce((n, z) => n + z.size, 0) + [...lists.values()].reduce((n, l) => n + l.length, 0) + blobs.size;
  check(leftovers === 0, leftovers === 0 ? "po smazání dílen nezůstala v Redisu ani Blobu žádná data" : `v úložišti zůstalo ${leftovers} záznamů`);
  const outside = [...touched].filter(k => !String(k).startsWith("present:"));
  check(touched.size > 0 && outside.length === 0, outside.length ? `klíče mimo prefix: ${outside.join(", ")}` : `všech ${touched.size} použitých klíčů v Redisu začíná na present:`);
  s2.close();

  // 3) the real config path: Redis credentials only under a Vercel integration prefix
  const { redisFromEnv } = await import("../server/storage/env-detect.js");
  const det = redisFromEnv({ present_KV_REST_API_URL: redisUrl, present_KV_REST_API_TOKEN: "t", present_KV_REST_API_READ_ONLY_TOKEN: "ro" });
  check(det?.url === redisUrl && det.prefix === "present_", "najde Redis z proměnných present_KV_REST_API_*");
  let amb = null; try { redisFromEnv({ a_KV_REST_API_URL: "x", a_KV_REST_API_TOKEN: "y", b_KV_REST_API_URL: "z", b_KV_REST_API_TOKEN: "w" }); } catch (e) { amb = e.message; }
  check(/STORAGE_ENV_PREFIX/.test(amb || ""), "dvě databáze s různým prefixem → srozumitelná chyba");
  for (const k of Object.keys(process.env)) if (/KV_REST_API|UPSTASH_REDIS|^STORAGE$|^DATA_DIR$/.test(k)) delete process.env[k];
  Object.assign(process.env, { VERCEL: "1", present_KV_REST_API_URL: redisUrl, present_KV_REST_API_TOKEN: "t", REDIS_KEY_PREFIX: "present:" });
  const { getApp } = await import("../server/config.js");
  const r = await getApp()(new Request("http://h/api/workshop", { method: "POST", headers: { "x-admin": "1", "content-type": "application/json" }, body: JSON.stringify({ name: "Přes prefix" }) }), "workshop");
  const body = await r.json();
  check(r.status === 201 && body.workshop?.name === "Přes prefix" && [...hashes.keys()].includes("present:workshops"), "getApp na Vercelu s proměnnými present_… založí dílnu v Redisu");
  // Redis storage: notification schedule, subscriptions, inbox, stats
  const vs = vercelStorage({ redisUrl, redisToken: "t", blobImpl, keyPrefix: "present:" });
  await vs.setDue("aaa-bbb", 1000); await vs.setDue("ccc-ddd", Date.now() + 1e6);
  const due = await vs.dueCodes(Date.now());
  const c1 = await vs.claimDue("aaa-bbb"), c2 = await vs.claimDue("aaa-bbb");
  check(due.length === 1 && due[0] === "aaa-bbb" && c1 && !c2, "Redis: plán upozornění, jen jeden si ho převezme");
  await vs.addSub("g:aaa-bbb", "h1", { endpoint: "https://fcm.googleapis.com/x" }); await vs.putInbox("h1", { title: "T" });
  const subs = await vs.listSubs("g:aaa-bbb"), inbox = await vs.getInbox("h1");
  await vs.deleteSubs("g:aaa-bbb"); await vs.setDue("ccc-ddd", null);
  check(subs.length === 1 && subs[0].endpoint && inbox?.title === "T" && !(await vs.getInbox("h1")) && !(await vs.listSubs("g:aaa-bbb")).length, "Redis: odběry a schránka upozornění");
  const m1 = await vs.claimMail("e1", 60), m2 = await vs.claimMail("e1", 60);
  await new Promise(f => setTimeout(f, 80));
  const m3 = await vs.claimMail("e1", 60000); await vs.releaseMail("e1"); const m4 = await vs.claimMail("e1", 60000);
  check(m1 && !m2 && m3 && m4, "Redis: přístup e-mailem si převezme jen jeden, po chvíli nebo po chybě zase jde");
  const n1 = await vs.bumpStats("aaa-bbb", "open", "2026-01-01T00:00:00.000Z"), n2 = await vs.bumpStats("aaa-bbb", "open", "2026-01-02T00:00:00.000Z");
  const st = await vs.getStats("aaa-bbb");
  check(n1 === 1 && n2 === 2 && st.opens === 2 && st.firstOpenAt === "2026-01-01T00:00:00.000Z" && st.lastOpenAt === "2026-01-02T00:00:00.000Z", "Redis: statistiky (první/poslední)");
  for (let i = 1; i <= 205; i++) await vs.addOpen("aaa-bbb", { at: String(i) });
  const log = await vs.listOpens("aaa-bbb");
  check(log.length === 200 && log[0].at === "205" && log[199].at === "6", "Redis: záznam rozbalení, nejnovější první, nejvýš 200");
  await vs.deleteGift("aaa-bbb");
  check(!(await vs.listOpens("aaa-bbb")).length, "Redis: záznam rozbalení zmizí s boxem");
  const vis = visitorFromVercel(new Request("http://h/", { headers: { "x-real-ip": "203.0.113.7", "x-vercel-ip-city": "Hradec%20Kr%C3%A1lov%C3%A9", "x-vercel-ip-country": "CZ" } }));
  check(vis.ip === "203.0.113.7" && vis.place === "Hradec Králové, CZ", "Vercel: IP adresa a přibližné místo");
  const from = (peer, xff) => ipFromNode({ socket: { remoteAddress: peer }, headers: xff ? { "x-forwarded-for": xff } : {} });
  check(from("::ffff:198.51.100.4", "1.1.1.1") === "198.51.100.4" && from("172.17.0.1", "1.1.1.1, 203.0.113.9") === "203.0.113.9" && from("::1") === "::1", "IP adresa: X-Forwarded-For platí jen od vlastní proxy");
  const left4 = [...hashes.keys(), ...sets.keys(), ...zsets.keys()].filter(k => !/^present:(workshops|keys|emails)$/.test(k));
  check(!(await vs.getStats("aaa-bbb")).opens && !left4.some(k => /due|subs|inbox|stats/.test(k)), "Redis: po úklidu nic nezůstalo");

  }

  // 4) e-mails: real nodemailer → local SMTP sink
  const { createMailer, mailConfigFromEnv } = await import("../server/mail.js");
  if (on("mail")) {
  const sink = await smtpSink();
  const mcfg = mailConfigFromEnv({ SMTP_HOST: "127.0.0.1", SMTP_PORT: String(sink.port), SMTP_SECURE: "none", SMTP_USER: "dilna", SMTP_PASS: "heslo", MAIL_FROM: "Dárková dílna <dilna@example.cz>", APP_URL: MAIL_APP_URL + "/" });
  check(mailConfigFromEnv({ SMTP_HOST: "x", MAIL_FROM: "a@b.cz" }) === null, "bez APP_URL zůstanou e-maily vypnuté");
  const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), "xd-mail-"));
  const s3 = serve(createApp({ storage: sealed(fsStorage(tmp2)), secret: process.env.APP_SECRET, mailer: createMailer(mcfg), mailGapMs: 1000 }));
  await suite("Node + e-maily (nodemailer → SMTP sink)", await listen(s3), b => runMail(b, sink));
  check(sink.messages.length >= 5, `SMTP sink přijal ${sink.messages.length} e-mailů`);
  const left = ["workshops", "keys", "emails"].map(d => fs.readdirSync(path.join(tmp2, d)).length).reduce((a, b) => a + b, 0);
  check(left === 0, left ? `po smazání zůstalo ${left} souborů` : "po smazání dílen nezůstal žádný index e-mailů");
  s3.close(); sink.close(); fs.rmSync(tmp2, { recursive: true, force: true });

  }

  // 5) notifications: cron e-mail at unlock, ring, Web Push (VAPID) to recipient + creator
  if (on("notify")) {
  const { createPusher, generateVapidKeys } = await import("../server/push.js");
  const vapid = generateVapidKeys();
  const nmail = await smtpSink(), npush = await pushSink();
  const tmp3 = fs.mkdtempSync(path.join(os.tmpdir(), "xd-notify-"));
  const ncfg = mailConfigFromEnv({ SMTP_HOST: "127.0.0.1", SMTP_PORT: String(nmail.port), SMTP_SECURE: "none", MAIL_FROM: "Dílna <dilna@example.cz>", APP_URL: MAIL_APP_URL });
  const s4 = serve(createApp({
    storage: sealed(fsStorage(tmp3)), secret: process.env.APP_SECRET, mailer: createMailer(ncfg), cronSecret: "cron-test",
    pusher: createPusher({ publicKey: vapid.publicKey, privateKey: vapid.privateKey, subject: "mailto:dilna@example.cz", testSink: npush.url })
  }));
  await suite("Node + upozornění (cron, zvonek, Web Push)", await listen(s4), b => runNotify(b, { mail: nmail, push: npush, publicKey: vapid.publicKey }));
  const left3 = ["workshops", "keys", "emails", "gifts", "stats", "due", "subs", "inbox"].map(d => { try { return fs.readdirSync(path.join(tmp3, d)).length; } catch { return 0; } }).reduce((a, b) => a + b, 0);
  check(left3 === 0, left3 ? `po smazání zůstalo ${left3} souborů (plány, odběry…)` : "po smazání dílny nezůstaly plány, odběry ani schránky");
  s4.close(); nmail.close(); npush.close(); fs.rmSync(tmp3, { recursive: true, force: true });
  }

  // 6) encryption at rest: what a thief sees, data from before it, the wrong key, previews, PHP over the same data
  const { default: cp } = await import("node:child_process");
  const hasPhp = cp.spawnSync("php", ["-v"]).status === 0;
  const php = async (data, fn, env = {}) => {
    const port = 20000 + Math.floor(Math.random() * 20000);
    const srv = cp.spawn("php", ["-d", "post_max_size=20M", "-S", `127.0.0.1:${port}`, "-t", "php", "php/router.php"], { env: { ...process.env, APP_SECRET: SECRET, DATA_DIR: data, PHP_CLI_SERVER_WORKERS: "4", ...env }, stdio: "ignore", cwd: path.resolve(import.meta.dirname, "..") });
    for (let i = 0; i < 50; i++) { try { await fetch(`http://127.0.0.1:${port}/api/info`); break; } catch { await new Promise(f => setTimeout(f, 100)); } }
    try { return await fn(`http://127.0.0.1:${port}`); } finally { srv.kill(); }
  };
  if (on("php")) {
    const pd = fs.mkdtempSync(path.join(os.tmpdir(), "xd-php-"));
    if (hasPhp) {
      const { generateVapidKeys } = await import("../server/push.js");
      const sink = await smtpSink(), nmail = await smtpSink(), npush = await pushSink(), vapid = generateVapidKeys();
      const smtp = port => ({ SMTP_HOST: "127.0.0.1", SMTP_PORT: String(port), SMTP_SECURE: "none", MAIL_FROM: "Dílna <dilna@example.cz>", APP_URL: MAIL_APP_URL });
      const at = n => path.join(pd, n);
      await Promise.all([
        php(at("a"), b => suite("PHP: API", b)),
        php(at("b"), b => suite("PHP: e-maily", b, x => runMail(x, sink)), { ...smtp(sink.port), MAIL_GAP_SECONDS: "1" }),
        php(at("c"), b => suite("PHP: upozornění", b, x => runNotify(x, { mail: nmail, push: npush, publicKey: vapid.publicKey })),
          { ...smtp(nmail.port), CRON_SECRET: "cron-test", VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey, PUSH_TEST_SINK: npush.url })
      ]);
      sink.close(); nmail.close(); npush.close();
      const left = fs.readdirSync(pd, { recursive: true, withFileTypes: true }).filter(f => f.isFile() && !f.name.startsWith(".")).map(f => f.name);
      check(!left.length, left.length ? `PHP: po smazání dílen zůstalo ${left.join(", ")}` : "PHP: po smazání dílen nezůstala žádná data");
    } else console.log("  (PHP tu není, jeho testy přeskočeny)");
    fs.rmSync(pd, { recursive: true, force: true });
  }
  if (on("sealed")) {
  console.log("\nŠifrování uložených dat\n");
  const dumpDir = d => fs.readdirSync(d, { recursive: true, withFileTypes: true }).filter(f => f.isFile())
    .flatMap(f => [Buffer.from(f.name), fs.readFileSync(path.join(f.parentPath ?? f.path, f.name))]);
  const dumpRedis = prefix => [...[...hashes, ...sets, ...lists, ...zsets, ...values].filter(([k]) => k.startsWith(prefix))
    .map(([k, v]) => Buffer.from(k + JSON.stringify(typeof v === "string" ? v : [...v]))), ...[...blobs].flatMap(([u, b]) => [Buffer.from(u), b])];
  const rs = prefix => vercelStorage({ redisUrl, redisToken: "t", blobImpl, keyPrefix: prefix });
  const over = async (storage, fn) => { const srv = serve(createApp({ storage, secret: SECRET, log: quiet })); try { return await fn(await listen(srv)); } finally { srv.close(); } };

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xd-sealed-"));
  const fresh = await over(sealed(fsStorage(dir)), fill);
  spy(dumpDir(dir), fresh, check, "soubory na disku");
  await over(sealed(fsStorage(dir)), b => readBack(b, fresh, check, "nová data"));

  const old = fs.mkdtempSync(path.join(os.tmpdir(), "xd-old-")), before = await over(fsStorage(old), fill);
  check(dumpDir(old).some(b => b.includes("%PDF-")), "starší data: před převodem čitelná (test hledá správně)");
  const oldPhp = fs.mkdtempSync(path.join(os.tmpdir(), "xd-oldphp-")); fs.cpSync(old, oldPhp, { recursive: true });
  await over(sealed(fsStorage(old)), b => readBack(b, before, check, "starší data na disku"));
  const byMail = async st => (await st.getEmailOwners(sha256hex("email|tajny@example.com"))).length === 1;
  check(await byMail(sealed(fsStorage(old))), "starší data: dílna jde dál najít podle e-mailu");
  check(await sealed(fsStorage(old)).tick(60000) === 0, "starší data: všechny soubory jsou zašifrované");
  spy(dumpDir(old), before, check, "starší data na disku po převodu");

  blobs.clear();
  const was = await over(rs("old:"), fill);
  check(blobs.size === 2 && [...blobs.values()].some(b => b.includes("%PDF-")), "starší data v Redisu a Blobu: před převodem čitelná");
  const first = sealed(rs("old:")), again = sealed(rs("old:"));
  await Promise.all([first.getGift(was.code), again.getGift(was.code)]);           // two instances at once
  await over(first, b => readBack(b, was, check, "starší data v Redisu"));
  const due2 = await rs("old:").dueCodes(Date.parse("2041-01-01"));
  check(due2.length === 1 && !due2.includes(was.late), "starší data: plán upozornění zůstal, bez čitelného kódu");
  check(await again.tick(60000) === 0 && blobs.size === 2, "starší data: soubory v Blobu převedené, původní smazané");
  spy(dumpRedis("old:"), was, check, "Redis a Blob po převodu");
  check(await byMail(again), "Redis po převodu: dílna jde dál najít podle e-mailu");
  await over(again, b => readBack(b, was, check, "Redis a Blob po převodu"));

  const refused = await over(sealed(fsStorage(dir), "jiny-tajny-klic-0123456789"), b => fetch(`${b}/api/gifts/${fresh.code}`).then(async r => [r.status, (await r.json()).error]));
  check(refused[0] === 500 && refused[1] === "wrong_secret", "jiný APP_SECRET: server to řekne a na data nesáhne");
  const gf = path.join(dir, "gifts"), [g1, g2] = fs.readdirSync(gf).map(f => path.join(gf, f));
  const [r1, r2] = [g1, g2].map(f => JSON.parse(fs.readFileSync(f)));
  fs.writeFileSync(g1, JSON.stringify({ ...r1, x: r2.x }));
  const swapped = await sealed(fsStorage(dir)).listGiftsByOwner(r1.owner).then(() => false, () => true);
  check(swapped, "podvržený záznam (obsah z jiného dárku) se neotevře");
  fs.writeFileSync(g1, JSON.stringify(r1));

  if (hasPhp) {
    await php(oldPhp, b => readBack(b, before, check, "PHP: starší data"));
    spy(dumpDir(oldPhp), before, check, "PHP: starší data po převodu");
    await over(sealed(fsStorage(oldPhp)), b => readBack(b, before, check, "data převedená v PHP čte Node"));
    check(await byMail(sealed(fsStorage(oldPhp))), "data převedená v PHP: dílna jde dál najít podle e-mailu");
    await php(dir, b => readBack(b, fresh, check, "data z Node čte PHP"));
    const pd = fs.mkdtempSync(path.join(os.tmpdir(), "xd-php-"));
    const px = await php(pd, fill);
    spy(dumpDir(pd), px, check, "PHP: soubory na disku");
    await over(sealed(fsStorage(pd)), b => readBack(b, px, check, "data z PHP čte Node"));
    fs.rmSync(pd, { recursive: true, force: true });
  } else console.log("  (PHP tu není, jeho testy přeskočeny)");
  for (const d of [dir, old, oldPhp]) fs.rmSync(d, { recursive: true, force: true });
  }
  redisSrv.close();
}

process.exit(failedTotal ? 1 : 0);
