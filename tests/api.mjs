// API end-to-end tests shared by the Node and PHP backends.
// Every "client" has its own cookie jar, like a separate browser.

const pdf = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF");

export async function run(base) {
  let passed = 0, failed = 0;
  const ok = (c, m) => { console.log((c ? "  ✓ " : "  ✗ ") + m); c ? passed++ : failed++; };

  function client() {
    let cookie = "";
    return async function call(method, path, body, { headers = {}, csrf = true } = {}) {
      const h = { ...(cookie ? { cookie } : {}), ...(csrf ? { "X-Admin": "1" } : {}), ...headers };
      let b;
      if (body instanceof Buffer) { b = body; h["content-type"] = "application/octet-stream"; }
      else if (body !== undefined) { b = JSON.stringify(body); h["content-type"] = "application/json"; }
      const r = await fetch(base + "/api/" + path, { method, headers: h, body: b });
      const sc = r.headers.get("set-cookie");
      if (sc) { const v = sc.split(";")[0]; cookie = /=$/.test(v) ? "" : v; }
      const ct = r.headers.get("content-type") || "";
      const d = ct.includes("json") ? await r.json() : await r.arrayBuffer();
      return { s: r.status, d, h: r.headers };
    };
  }
  const anon = client();

  /* ---------- workshops ---------- */
  const A = client(), B = client();
  let r = await A("POST", "workshop", { name: "Tomova dílna", email: "tom@example.com" });
  ok(r.s === 201 && /^[A-Za-z0-9_-]{32}$/.test(r.d.workshop?.key) && r.d.workshop.name === "Tomova dílna", "create workshop → secret key");
  const keyA = r.d.workshop.key;
  r = await A("GET", "workshop"); ok(r.s === 200 && r.d.workshop.key === keyA && r.d.workshop.email === "tom@example.com", "signed in after create, key shown again");
  r = await B("POST", "workshop", {}); ok(r.s === 201 && r.d.workshop.name === "Moje dílna", "second workshop with defaults");
  r = await anon("POST", "workshop", { email: "nope" }); ok(r.s === 400, "bad email rejected");
  r = await anon("POST", "workshop", {}, { csrf: false }); ok(r.s === 403, "CSRF header required");
  r = await anon("GET", "workshop"); ok(r.s === 401, "no session → 401");
  r = await anon("GET", "admin/gifts"); ok(r.s === 401, "admin without session → 401");

  const A2 = client();
  r = await A2("POST", "workshop/login", { key: keyA.slice(0, 31) + (keyA[31] === "A" ? "B" : "A") }); ok(r.s === 401, "wrong key → 401");
  r = await A2("POST", "workshop/login", { key: keyA }); ok(r.s === 200 && r.d.workshop.name === "Tomova dílna", "sign in with key from the link (2nd device)");
  r = await A2("PUT", "workshop", { name: "  Dílna  u  Toma ", email: "" }); ok(r.s === 200 && r.d.workshop.name === "Dílna u Toma" && r.d.workshop.email === "", "rename + clear e-mail");

  /* ---------- boxes ---------- */
  r = await A("POST", "admin/files", pdf, { headers: { "X-File-Name": encodeURIComponent("Poukaz masáž.pdf") } }); ok(r.s === 201, "upload pdf");
  const fid = r.d.id;
  r = await A("POST", "admin/files", Buffer.from("hello")); ok(r.s === 415, "reject non-pdf");
  r = await A("GET", "workshop"); ok(r.d.workshop.usedBytes === pdf.length, "used space counted");
  r = await A("POST", "admin/gifts", { title: "Dárek pro sestřičku" }); ok(r.s === 201 && /^[a-z]{6}-[a-z]{6}$/.test(r.d.code), "create box " + r.d.code);
  const code = r.d.code;
  r = await A("PUT", "admin/gifts/" + code, { title: "Dárek pro sestřičku", showTitle: true, message: "Ahoj", signature: "Tom", anytime: false, openAt: "2030-12-24T17:00:00.000Z", manualUnlock: false, password: "vanoce", items: [{ id: "abcd1", name: "Masáž", description: "60 min", file: { id: fid } }, { id: "abcd2", name: "Večeře", description: "", file: null }] });
  ok(r.s === 200 && r.d.hasPassword && r.d.locked && r.d.items[0].file?.name === "Poukaz masáž.pdf", "save with password, locked");

  /* ---------- isolation between workshops ---------- */
  r = await B("GET", "admin/gifts"); ok(r.s === 200 && r.d.gifts.length === 0, "B sees none of A's boxes");
  r = await B("GET", "admin/gifts/" + code); ok(r.s === 404, "B can't read A's box");
  r = await B("PUT", "admin/gifts/" + code, { title: "hack", items: [] }); ok(r.s === 404, "B can't edit A's box");
  r = await B("DELETE", "admin/gifts/" + code); ok(r.s === 404, "B can't delete A's box");
  r = await B("GET", "admin/files/" + fid); ok(r.s === 404, "B can't read A's PDF");
  r = await B("POST", "admin/gifts", {}); const codeB = r.d.code;
  r = await B("PUT", "admin/gifts/" + codeB, { title: "B", anytime: true, items: [{ id: "steal1", name: "x", file: { id: fid } }] });
  ok(r.s === 200 && r.d.items[0].file === null, "B can't attach A's PDF to own box");
  r = await B("POST", `gifts/${code}/open`, { preview: true }); ok(r.s === 403 && !r.d.gift, "B can't preview A's box");
  r = await B("GET", "gifts/" + code); ok(r.s === 200 && r.d.owner === false, "…and isn't told it's the owner");
  r = await A("GET", "gifts/" + code); ok(r.s === 200 && r.d.owner === true, "the creator is");
  r = await B("PUT", "admin/gifts/" + codeB, { title: "B zamčený", anytime: false, openAt: "2030-12-24T17:00:00.000Z", items: [{ id: "tajne1", name: "Tajný obsah", file: null }] });
  r = await anon("POST", `gifts/${codeB}/open`, { preview: true }, { csrf: false }); ok(r.s === 403 && !r.d.gift, "?preview=1 without a password: no content for strangers");
  r = await A("POST", `gifts/${codeB}/open`, { preview: true }); ok(r.s === 403 && !r.d.gift, "…nor for another workshop");
  r = await anon("POST", `gifts/${codeB}/open`, {}, { csrf: false }); ok(r.s === 423 && !r.d.gift, "plain open of a locked box without a password → 423");

  /* ---------- recipients (public) ---------- */
  r = await anon("GET", "gifts/" + code.toUpperCase().replace("-", " ")); ok(r.s === 200 && r.d.locked && r.d.hasPassword && r.d.title === "Dárek pro sestřičku", "public meta (code normalized)");
  r = await anon("POST", `gifts/${code}/open`, { password: "spatne" }, { csrf: false }); ok(r.s === 401, "wrong password 401");
  r = await anon("POST", `gifts/${code}/open`, { password: "Vánoce".normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase() }, { csrf: false }); ok(r.s === 423 && r.d.openAt, "right password but locked 423");
  r = await A("POST", `gifts/${code}/open`, { preview: true }); ok(r.s === 200 && r.d.preview && r.d.token === null, "owner preview bypasses lock, hands out no token");
  r = await A("PUT", "admin/gifts/" + code, { title: "Dárek pro sestřičku", showTitle: false, anytime: false, openAt: "2030-12-24T17:00:00.000Z", manualUnlock: true, items: [{ id: "abcd2", name: "Večeře", description: "", file: null }, { id: "abcd1", name: "Masáž", description: "60 min", file: { id: fid } }] });
  ok(r.s === 200 && !r.d.locked && r.d.hasPassword && r.d.items[0].id === "abcd2", "manual unlock + reorder, password kept");
  r = await anon("POST", `gifts/${code}/open`, { password: "vanoce" }); ok(r.s === 200 && r.d.gift.title === null && r.d.gift.items.length === 2, "open ok, hidden title, items visible");
  const token = r.d.token, ftok = r.d.fileToken, pdfPath = t => `gifts/${code}/items/abcd1/file?t=${encodeURIComponent(t)}`;
  ok(r.d.fileTokenSeconds === 600 && Math.abs(Number(ftok.split(".")[0]) - Date.now() / 1000 - 600) < 30, "addresses of files are good for 10 minutes");
  r = await anon("POST", `gifts/${code}/open`, { token }); ok(r.s === 200, "reopen with token");
  r = await anon("GET", pdfPath(ftok) + "&dl=1"); ok(r.s === 200 && Buffer.from(r.d).equals(pdf) && /^attachment/.test(r.h.get("content-disposition")), "download pdf");
  ok(r.h.get("cache-control") === "private, no-store" && r.h.get("cross-origin-resource-policy") === "same-origin", "…never cached, not for other sites");
  r = await anon("GET", pdfPath("bad.token")); ok(r.s === 401, "pdf with bad token 401");
  r = await anon("GET", pdfPath("")); ok(r.s === 401, "pdf without a token 401");
  r = await anon("GET", pdfPath(token)); ok(r.s === 401, "the long-lived token opens no file by its address");
  r = await anon("GET", pdfPath(`${Number(ftok.split(".")[0]) + 9999}.${ftok.split(".")[1]}`)); ok(r.s === 401, "its time can't be moved");
  r = await anon("POST", `gifts/${code}/open`, { token: ftok }); ok(r.s === 401, "a file token doesn't open the box");
  r = await anon("POST", `gifts/${code}/file-token`, {}, { csrf: false }); ok(r.s === 401, "no fresh file token without unwrapping");
  r = await anon("POST", `gifts/${code}/file-token`, {}, { csrf: false, headers: { "X-Gift-Token": token } }); ok(r.s === 200 && r.d.fileToken, "fresh file token for who unwrapped it");
  r = await anon("GET", pdfPath(r.d.fileToken)); ok(r.s === 200, "…and it works");

  /* ---------- appearance & reveal ---------- */
  r = await A("PUT", "admin/gifts/" + code, { title: "T", anytime: true, appearance: { paper: "midnight", pattern: "snow", ribbon: "silver", ribbonStyle: "single", seal: "ABC" }, reveal: "sequential", items: [{ id: "abcd2", name: "Večeře" }, { id: "abcd1", name: "Masáž", file: { id: fid } }] });
  ok(r.d.appearance?.paper === "midnight" && r.d.appearance.seal === "AB" && r.d.reveal === "sequential", "save appearance (seal trimmed to 2)");
  r = await A("PUT", "admin/gifts/" + code, { title: "T", anytime: true, appearance: { paper: "<script>", pattern: "x", ribbon: 5, ribbonStyle: "zz", seal: "" }, reveal: "bogus", items: [{ id: "abcd1", name: "Masáž", file: { id: fid } }] });
  ok(r.d.appearance.paper === "burgundy" && r.d.appearance.pattern === "stripes" && r.d.appearance.seal === "" && r.d.reveal === "sequential", "invalid values rejected, reveal kept");
  r = await anon("GET", "gifts/" + code); ok(r.d.appearance?.paper === "burgundy", "public meta has appearance");
  const items1 = [{ id: "abcd1", name: "Masáž", file: { id: fid } }];
  r = await A("PUT", "admin/gifts/" + code, { title: "T", anytime: true, appearance: { paper: "kraft", pattern: "gingerbread", patternColor: "red", patternOpacity: 140, ribbon: "copper", ribbonStyle: "none", bow: "rosette", deco: "holly", seal: "T" }, items: items1 });
  ok(r.d.appearance.paper === "kraft" && r.d.appearance.pattern === "gingerbread" && r.d.appearance.patternColor === "red" && r.d.appearance.patternOpacity === 90
    && r.d.appearance.ribbonStyle === "none" && r.d.appearance.bow === "rosette" && r.d.appearance.deco === "holly", "new papers, patterns, pattern colour + opacity (capped), bows, decorations");
  r = await A("PUT", "admin/gifts/" + code, { title: "T", anytime: true, appearance: { paper: "blush", pattern: "confetti", patternColor: "paper", deco: "partyhat" }, items: items1 });
  ok(r.d.appearance.pattern === "confetti" && r.d.appearance.patternColor === "paper" && r.d.appearance.deco === "partyhat", "occasion patterns, tone-on-tone colour, new decorations");
  r = await A("PUT", "admin/gifts/" + code, { title: "T", anytime: true, appearance: { pattern: "lace", patternColor: "lilac", deco: "rings" }, items: items1 });
  ok(r.d.appearance.pattern === "lace" && r.d.appearance.patternColor === "lilac" && r.d.appearance.deco === "rings", "wedding pattern + decoration");
  r = await A("PUT", "admin/gifts/" + code, { title: "T", anytime: true, appearance: { paper: "kraft", patternColor: "pink<", patternOpacity: "x", bow: "huge", deco: "<img>" }, items: items1 });
  ok(r.d.appearance.patternColor === null && r.d.appearance.patternOpacity === null && r.d.appearance.bow === "classic" && r.d.appearance.deco === "none", "invalid colour/opacity/bow/decoration → defaults");

  /* ---------- photo in the box ---------- */
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("JFIF fake image body")]);
  r = await A("POST", "admin/files", jpeg, { headers: { "X-File-Name": encodeURIComponent("Hory.jpg"), "X-Image-Width": "1200", "X-Image-Height": "800" } });
  ok(r.s === 201 && r.d.type === "image/jpeg" && r.d.w === 1200 && r.d.h === 800, "upload photo (type from the bytes, size from headers)");
  const img = r.d.id;
  r = await A("POST", "admin/files", Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>")); ok(r.s === 415, "SVG / unknown files rejected");
  r = await A("PUT", "admin/gifts/" + code, { title: "T", anytime: true, items: [...items1, { id: "abcd3", name: "Fotka?", file: { id: img } }], photo: { file: { id: fid } } });
  ok(r.d.items[0].file?.id === fid && r.d.items[1].file === null && r.d.photo === null, "photo can't be a PDF, voucher can't be a photo");
  r = await A("PUT", "admin/gifts/" + code, { title: "T", anytime: true, items: items1, photo: { file: { id: img }, caption: "  Na   horách\n2025 ", frame: "postcard" } });
  ok(r.s === 200 && r.d.photo?.file?.id === img && r.d.photo.caption === "Na horách 2025" && r.d.photo.frame === "postcard", "attach photo with caption + frame");
  r = await A("GET", "workshop"); ok(r.d.workshop.usedBytes === pdf.length + jpeg.length, "photo counts towards the space");
  r = await B("PUT", "admin/gifts/" + codeB, { title: "B", items: [], photo: { file: { id: img } } }); ok(r.s === 200 && r.d.photo === null, "B can't use A's photo");
  r = await B("GET", "admin/files/" + img); ok(r.s === 404, "B can't read A's photo");
  r = await A("GET", "admin/files/" + img); ok(r.s === 200 && r.h.get("content-type") === "image/jpeg" && r.h.get("x-content-type-options") === "nosniff", "workshop preview of the photo");
  r = await A("PUT", "admin/gifts/" + code, { title: "T", anytime: true, items: items1 });
  ok(r.d.photo?.file?.id === img, "photo kept when not sent");
  r = await anon("GET", `gifts/${code}/photo`); ok(r.s === 401, "photo without token → 401");
  r = await anon("POST", `gifts/${code}/open`, { password: "vanoce" });
  const ptok = r.d.fileToken;
  ok(r.s === 200 && r.d.gift.photo?.caption === "Na horách 2025" && r.d.gift.photo.frame === "postcard" && r.d.gift.photo.w === 1200 && !JSON.stringify(r.d.gift).includes(img), "opened box has the photo (no file id)");
  r = await anon("GET", `gifts/${code}/photo?t=${encodeURIComponent(ptok)}`);
  ok(r.s === 200 && r.h.get("content-type") === "image/jpeg" && Buffer.from(r.d).equals(jpeg), "photo with token");
  r = await A("PUT", "admin/gifts/" + code, { title: "T", anytime: false, openAt: "2030-12-24T17:00:00.000Z", items: items1 });
  r = await anon("GET", `gifts/${code}/photo?t=${encodeURIComponent(ptok)}`); ok(r.s === 423, "locked box → photo locked too");
  r = await A("PUT", "admin/gifts/" + code, { title: "T", anytime: true, items: items1, photo: null });
  ok(r.d.photo === null, "remove photo");
  r = await A("GET", "admin/files/" + img); ok(r.s === 404, "removed photo deleted");
  r = await A("GET", "workshop"); ok(r.d.workshop.usedBytes === pdf.length, "its space freed");

  /* ---------- voice / video message from the creator ---------- */
  const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(600, 7)]);
  r = await A("POST", "admin/files", webm, { headers: { "X-Media-Kind": "audio", "X-Media-Duration": "12.34" } });
  const clipId = r.d.id;
  ok(r.s === 201 && r.d.type === "audio/webm" && r.d.duration === 12.3, "upload a voice message (type from the bytes + hint)");
  r = await A("POST", "admin/files", webm, { headers: { "X-Media-Kind": "video", "X-Media-Duration": "999" } });
  const vidId = r.d.id;
  ok(r.s === 201 && r.d.type === "video/webm" && r.d.duration === 30, "video message, duration capped at 30 s");
  r = await B("PUT", "admin/gifts/" + codeB, { title: "B", anytime: true, items: [], clip: { file: { id: clipId } } }); ok(r.d.clip === null, "B can't attach A's recording");
  r = await A("PUT", "admin/gifts/" + code, { title: "T", anytime: true, items: items1, clip: { file: { id: fid } } }); ok(r.d.clip === null, "a PDF isn't a message");
  r = await A("PUT", "admin/gifts/" + code, { title: "T", anytime: true, items: items1, clip: { file: { id: clipId } } });
  ok(r.d.clip?.kind === "audio" && r.d.clip.duration === 12.3, "attach the voice message");
  r = await anon("POST", `gifts/${code}/open`, { password: "vanoce" }, { csrf: false }); const ctok = r.d.token, cfile = r.d.fileToken;
  ok(r.d.gift.clip?.kind === "audio" && !r.d.gift.clip.file, "recipient learns there's a message (no file id)");
  r = await anon("GET", `gifts/${code}/clip`); ok(r.s === 401, "message needs the token");
  r = await anon("GET", `gifts/${code}/clip?t=${encodeURIComponent(cfile)}`);
  ok(r.s === 200 && r.h.get("content-type") === "audio/webm" && Buffer.from(r.d).equals(webm) && /sandbox/.test(r.h.get("content-security-policy") || ""), "message plays for the recipient");
  r = await A("PUT", "admin/gifts/" + code, { title: "T", anytime: true, items: items1, clip: { file: { id: vidId } } });
  ok(r.d.clip?.kind === "video", "swap it for the video");
  r = await A("GET", "admin/files/" + clipId); ok(r.s === 404, "the replaced recording is deleted");
  r = await A("PUT", "admin/gifts/" + code, { title: "T", anytime: true, items: items1, clip: null }); ok(r.d.clip === null, "remove the message");
  r = await A("GET", "workshop"); ok(r.d.workshop.usedBytes === pdf.length, "its space freed");

  /* ---------- the recipient's unwrapping video ---------- */
  r = await anon("GET", "gifts/" + code); ok(r.d.askReaction === null, "no reaction asked by default");
  r = await anon("POST", `gifts/${code}/reaction`, webm, { csrf: false, headers: { "X-Gift-Token": ctok } }); ok(r.s === 403, "reaction refused when the creator didn't ask");
  r = await A("PUT", "admin/gifts/" + code, { title: "T", anytime: true, items: items1, askReaction: true }); ok(r.d.askReaction === true, "creator asks for a reaction");
  r = await anon("GET", "gifts/" + code); ok(r.d.askReaction?.seconds === 60 && r.d.askReaction.bytes > 0, "recipient is asked before unwrapping");
  r = await anon("POST", `gifts/${code}/reaction`, webm, { csrf: false }); ok(r.s === 401, "reaction needs the unwrap token");
  r = await anon("POST", `gifts/${code}/reaction`, pdf, { csrf: false, headers: { "X-Gift-Token": ctok } }); ok(r.s === 415, "only a video is accepted");
  r = await anon("POST", `gifts/${code}/reaction`, webm, { csrf: false, headers: { "X-Gift-Token": ctok, "X-Media-Duration": "21.5" } }); ok(r.s === 201, "recipient sends the video");
  r = await anon("GET", "gifts/" + code); ok(r.d.askReaction === null, "…and isn't asked again");
  r = await A("GET", "admin/gifts/" + code); ok(r.d.reaction?.duration === 21.5 && r.d.reaction.file.size === webm.length, "creator sees it on the box");
  r = await A("GET", "admin/gifts"); ok(r.d.gifts.find(g => g.code === code)?.hasReaction === true, "…and in the list");
  r = await A("GET", `admin/gifts/${code}/reaction`); ok(r.s === 200 && r.h.get("content-type") === "video/webm" && Buffer.from(r.d).equals(webm), "creator plays the video");
  r = await B("GET", `admin/gifts/${code}/reaction`); ok(r.s === 404, "another workshop can't");
  r = await anon("GET", `gifts/${code}/reaction`); ok(r.s === 404, "nor can anyone with just the code");
  r = await A("GET", "workshop"); ok(r.d.workshop.usedBytes === pdf.length + webm.length, "the video counts into the workshop's space");
  r = await A("PUT", "admin/gifts/" + code, { title: "T", anytime: true, items: items1 }); ok(r.d.reaction?.file, "saving the box keeps the video");
  r = await A("DELETE", `admin/gifts/${code}/reaction`); ok(r.s === 200 && r.d.reaction === null, "creator deletes the video");
  r = await A("GET", "workshop"); ok(r.d.workshop.usedBytes === pdf.length, "space freed");
  r = await A("PUT", "admin/gifts/" + code, { title: "T", anytime: true, items: items1, askReaction: false });

  /* ---------- duplicate: shares the files, keeps the password, starts fresh ---------- */
  r = await B("POST", `admin/gifts/${code}/duplicate`); ok(r.s === 404, "B can't duplicate A's box");
  r = await A("POST", `admin/gifts/${code}/duplicate`);
  const dup = r.d.code;
  ok(r.s === 201 && dup !== code && r.d.title === "T (kopie)" && r.d.hasPassword && r.d.items.some(i => i.file?.id === fid) && r.d.stats.views === 0 && !r.d.recipientEmail, "duplicate: new code, same content + password, fresh stats");
  r = await anon("POST", `gifts/${dup}/open`, { password: "vanoce" }); ok(r.s === 200 && r.d.gift.items.length === 1 && r.d.gift.items[0].name === "Masáž", "the copy opens with the same password");
  r = await A("PUT", "admin/gifts/" + dup, { title: "Kopie bez PDF", anytime: true, items: [{ id: "abcd2", name: "Večeře" }] });
  r = await A("GET", "admin/files/" + fid); ok(r.s === 200, "dropping the PDF in the copy keeps it for the original");
  r = await A("DELETE", "admin/gifts/" + dup); ok(r.s === 200, "delete the copy");
  r = await A("GET", "admin/files/" + fid); ok(r.s === 200, "…the shared PDF stays");
  r = await A("GET", "workshop"); ok(r.d.workshop.usedBytes === pdf.length, "space counted once");

  /* ---------- code, files, password removal ---------- */
  r = await A("PUT", "admin/gifts/" + code, { title: "X", anytime: true, password: null, items: [{ id: "abcd2", name: "Večeře" }] });
  ok(r.s === 200 && !r.d.hasPassword, "remove password, drop pdf item");
  r = await A("GET", "admin/files/" + fid); ok(r.s === 404, "orphaned pdf deleted");
  r = await A("GET", "workshop"); ok(r.d.workshop.usedBytes === 0, "used space freed");
  r = await anon("POST", `gifts/${code}/open`, {}); ok(r.s === 200, "open without password");
  r = await A("POST", `admin/gifts/${code}/regenerate-code`); ok(r.s === 200 && r.d.code !== code, "regenerate code");
  const code2 = r.d.code;
  r = await anon("GET", "gifts/" + code); ok(r.s === 404, "old code 404");
  r = await A("GET", "admin/gifts"); ok(r.d.gifts.length === 1 && r.d.gifts[0].code === code2 && r.d.gifts[0].appearance, "list has only the renamed box");

  /* ---------- occasions ---------- */
  r = await B("GET", "workshop"); ok(r.d.workshop.theme === "general", "new workshop starts neutral (Pro radost)");
  r = await B("POST", "admin/gifts", {}); ok(r.d.theme === "general", "new box without an occasion → Pro radost");
  await B("DELETE", "admin/gifts/" + r.d.code);
  r = await A("PUT", "workshop", { theme: "wedding" }); ok(r.s === 200 && r.d.workshop.theme === "wedding", "workshop remembers the chosen occasion");
  r = await A("PUT", "workshop", { theme: "halloween" }); ok(r.d.workshop.theme === "general", "unknown occasion → Pro radost (neutral)");
  r = await A("POST", "admin/gifts", { theme: "birthday", openAt: "2031-05-01T16:00:00.000Z" });
  const codeT = r.d.code;
  ok(r.s === 201 && r.d.theme === "birthday" && r.d.openAt === "2031-05-01T16:00:00.000Z" && r.d.locked === true, "box with an occasion and its own unlock time");
  r = await anon("GET", "gifts/" + codeT); ok(r.d.theme === "birthday", "recipient gets the occasion before opening");
  r = await A("PUT", "admin/gifts/" + codeT, { title: "Oslava", anytime: true, theme: "wedding", items: [] }); ok(r.d.theme === "wedding" && r.d.locked === false, "occasion can be changed");
  r = await A("PUT", "admin/gifts/" + codeT, { title: "Oslava", anytime: true, items: [] }); ok(r.d.theme === "wedding", "occasion kept when not sent");

  /* ---------- who looked (views + unwraps) ---------- */
  r = await A("GET", "admin/gifts/" + codeT); ok(r.d.stats?.views === 1 && r.d.stats.opens === 0, "first view counted (recipient), creator's own not");
  await anon("GET", "gifts/" + codeT); await A("GET", "gifts/" + codeT);
  const phone = { "user-agent": "Mozilla/5.0 (iPhone) Test/1.0", "accept-language": "cs-CZ,cs;q=0.9,en;q=0.8", "x-forwarded-for": "1.1.1.1, 203.0.113.9" };
  r = await anon("POST", `gifts/${codeT}/open`, {}, { headers: phone }); ok(r.s === 200 && r.d.gift.theme === "wedding", "unwrap"); const tokT = r.d.token;
  await A("POST", `gifts/${codeT}/open`, { preview: true });
  r = await A("GET", "admin/gifts/" + codeT);
  ok(r.d.stats.views === 2 && r.d.stats.opens === 1 && r.d.stats.firstOpenAt && r.d.stats.firstViewAt <= r.d.stats.lastViewAt, "views + unwraps recorded, creator's preview not");
  r = await A("GET", "admin/gifts"); const rowT = r.d.gifts.find(g => g.code === codeT);
  ok(rowT?.stats?.opens === 1 && rowT.locked === false && rowT.theme === "wedding", "list shows unwraps, lock state and occasion");
  r = await A("GET", `admin/gifts/${codeT}/opens`); const o1 = r.d.opens?.[0];
  ok(r.s === 200 && r.d.opens.length === 1 && o1.ua === phone["user-agent"] && o1.lang === "cs-CZ" && o1.via === "none" && Math.abs(Date.now() - Date.parse(o1.at)) < 60000, "unwrap logged with time, browser and language; creator's preview not");
  ok(/^local/.test(new URL(base).hostname) || /^127\./.test(new URL(base).hostname) ? o1.ip === "203.0.113.9" : !!o1.ip, `unwrap logged with the IP address (${o1.ip})`);
  await anon("POST", `gifts/${codeT}/open`, { token: tokT }, { headers: { "user-agent": "Second/2.0" } });
  r = await A("GET", `admin/gifts/${codeT}/opens`); ok(r.d.opens.length === 2 && r.d.opens[0].ua === "Second/2.0" && r.d.opens[0].via === "token", "every unwrap logged, newest first, a repeated one is marked");
  r = await B("GET", `admin/gifts/${codeT}/opens`); ok(r.s === 404, "B can't read A's log");
  r = await anon("GET", `admin/gifts/${codeT}/opens`); ok(r.s === 401, "log needs the workshop");
  r = await A("DELETE", "admin/gifts/" + codeT); ok(r.s === 200, "delete box (its stats go too)");

  /* ---------- rotate the secret link ---------- */
  r = await A("POST", "workshop/rotate-key"); const keyA2 = r.d.workshop?.key;
  ok(r.s === 200 && keyA2 && keyA2 !== keyA, "rotate key → new link");
  r = await A("GET", "workshop"); ok(r.s === 200 && r.d.workshop.key === keyA2, "this device stays signed in");
  r = await A2("GET", "workshop"); ok(r.s === 401, "other device signed out after rotation");
  r = await client()("POST", "workshop/login", { key: keyA }); ok(r.s === 401, "old link no longer works");
  r = await client()("POST", "workshop/login", { key: keyA2 }); ok(r.s === 200, "new link works");

  /* ---------- delete workshop ---------- */
  r = await A("DELETE", "workshop"); ok(r.s === 200, "delete workshop");
  r = await A("GET", "workshop"); ok(r.s === 401, "signed out after delete");
  r = await anon("GET", "gifts/" + code2); ok(r.s === 404, "its boxes are gone");
  r = await client()("POST", "workshop/login", { key: keyA2 }); ok(r.s === 401, "its link is gone");
  r = await B("GET", "admin/gifts/" + codeB); ok(r.s === 200, "other workshop untouched");
  await B("DELETE", "workshop");

  return { passed, failed };
}
