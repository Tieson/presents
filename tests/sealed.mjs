// Encryption at rest: what a thief of the database and the files would see, and the conversion of data saved before it.

const pdf = Buffer.from("%PDF-1.4 tajny poukaz na masaz %%EOF");
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("JFIF tajna fotka z dovolene")]);

function client(base) {
  let cookie = "";
  return async (method, path, body, headers = {}) => {
    const raw = Buffer.isBuffer(body);
    const r = await fetch(`${base}/api/${path}`, {
      method, body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
      headers: { ...(cookie ? { cookie } : {}), "X-Admin": "1", "content-type": raw ? "application/octet-stream" : "application/json", ...headers }
    });
    const sc = r.headers.get("set-cookie"); if (sc) cookie = sc.split(";")[0];
    return { s: r.status, d: (r.headers.get("content-type") || "").includes("json") ? await r.json() : Buffer.from(await r.arrayBuffer()) };
  };
}

/** Two boxes with everything a box can hold, seen and unwrapped once. Returns what is needed to find it all again. */
export async function fill(base) {
  const A = client(base), guest = client(base);
  let r = await A("POST", "workshop", { name: "Tajná dílna", email: "tajny@example.com" });
  const key = r.d.workshop.key;
  const file = (await A("POST", "admin/files", pdf, { "X-File-Name": encodeURIComponent("Tajná masáž.pdf") })).d.id;
  const photo = (await A("POST", "admin/files", jpeg)).d.id;
  const code = (await A("POST", "admin/gifts", { title: "Tajný dárek" })).d.code;
  r = await A("PUT", `admin/gifts/${code}`, {
    title: "Tajný dárek", message: "Tajné věnování", anytime: true, password: "tajneheslo", recipientEmail: "obdarovany@example.com",
    items: [{ id: "abcd1", name: "Tajná masáž", file: { id: file } }], photo: { file: { id: photo }, caption: "Tajný popisek" }
  });
  const late = (await A("POST", "admin/gifts", { title: "Tajný na později", openAt: "2040-12-24T17:00:00.000Z" })).d.code;
  await guest("GET", `gifts/${code}`);
  await guest("POST", `gifts/${code}/open`, { password: "tajneheslo" }, { "user-agent": "TajnyProhlizec/1.0", "x-forwarded-for": "203.0.113.77" });
  return { key, code, late, file, photo };
}

/** Everything fill() made must still be there */
export async function readBack(base, x, ok, label) {
  const A = client(base), guest = client(base);
  let r = await A("POST", "workshop/login", { key: x.key });
  ok(r.s === 200 && r.d.workshop.name === "Tajná dílna" && r.d.workshop.email === "tajny@example.com", `${label}: dílna se otevře tajným odkazem`);
  r = await A("GET", "admin/gifts");
  ok(r.d.gifts?.length === 2 && r.d.gifts.find(g => g.code === x.code)?.title === "Tajný dárek", `${label}: oba dárky jsou v seznamu`);
  ok(r.d.gifts?.find(g => g.code === x.code)?.stats.opens >= 1, `${label}: počty zobrazení zůstaly`);
  r = await A("GET", `admin/gifts/${x.code}/opens`);
  const first = r.d.opens?.at(-1);                                   // every readBack() adds another unwrap
  ok(first?.ip === "203.0.113.77" && first.ua === "TajnyProhlizec/1.0", `${label}: záznam rozbalení zůstal`);
  r = await A("GET", `admin/files/${x.file}`); ok(r.s === 200 && Buffer.isBuffer(r.d) && r.d.equals(pdf), `${label}: tvůrce si zobrazí poukaz`);
  r = await guest("GET", `gifts/${x.late}`); ok(r.s === 200 && r.d.locked, `${label}: zamčený dárek je dál zamčený`);
  r = await guest("POST", `gifts/${x.code}/open`, { password: "spatne" }); ok(r.s === 401, `${label}: špatné heslo neprojde`);
  r = await guest("POST", `gifts/${x.code}/open`, { password: "tajneheslo" });
  const t = encodeURIComponent(r.d.fileToken || "");
  ok(r.s === 200 && r.d.gift.message === "Tajné věnování" && r.d.gift.items[0].file?.name === "Tajná masáž.pdf", `${label}: nepřihlášený s kódem a heslem dárek otevře`);
  r = await guest("GET", `gifts/${x.code}/items/abcd1/file?t=${t}`); ok(r.s === 200 && r.d.equals?.(pdf), `${label}: …zobrazí i poukaz`);
  r = await guest("GET", `gifts/${x.code}/photo?t=${t}`); ok(r.s === 200 && r.d.equals?.(jpeg), `${label}: …a fotku`);
}

/** The thief's view: nothing of what was typed or uploaded, nor the codes, may stand in the stored bytes */
export function spy(dump, x, ok, label) {
  const text = dump.map(b => Buffer.from(b).toString("latin1") + Buffer.from(b).toString("utf8")).join("\n");
  const found = ["Tajn", "tajn", "%PDF-", "JFIF", "example.com", "203.0.113", "Prohlizec", "pbkdf2", x.code, x.late, x.key].filter(w => text.includes(w));
  ok(dump.length > 5 && !found.length, found.length ? `${label}: v uložených datech je čitelné ${found.join(", ")}` : `${label}: v ${dump.length} uložených záznamech není nic čitelného`);
}
