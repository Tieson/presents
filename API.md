# API (společné pro Node i PHP)

Všechny cesty jsou relativní k `/api/`. Těla požadavků i odpovědí jsou JSON, pokud není uvedeno jinak.
Chyby mají tvar `{ "error": "kod_chyby", "message": "lidsky čitelný text" }`.

## Veřejné (příjemce)

| Metoda | Cesta | Popis |
|---|---|---|
| GET | `gifts/{code}` | Obálka dárku: `{ code, title, hasPassword, locked, openAt, serverNow }`. `title` je `null`, pokud ho tvůrce skryl. |
| POST | `gifts/{code}/open` | Tělo `{ password }` nebo `{ token }` (dříve vydaný token, aby příjemce nemusel heslo psát znovu). Vrací `{ gift, token, fileToken, fileTokenSeconds }`. `token` (60 dní) nahrazuje heslo, `fileToken` (10 minut) patří do adres souborů. `401 bad_password`, `423 locked` (+ `openAt`, `serverNow`), `404 not_found`. Přihlášená dílna, které box patří, obejde s `{ preview: true }` zámek i heslo. |
| POST | `gifts/{code}/file-token` | Nový `{ fileToken, fileTokenSeconds }`. Hlavička `X-Gift-Token: {token}`. `401 bad_token`, `423 locked`. |
| GET | `gifts/{code}/items/{itemId}/file?t={fileToken}[&dl=1]` | PDF položky. Server znovu ověří token i časový zámek. Dlouhodobý `token` tu neplatí. |
| POST/DELETE | `gifts/{code}/subscribe` | `{ endpoint }` z `PushSubscription`: obdarovaný chce systémové upozornění, až dárek půjde rozbalit nebo až tvůrce zazvoní. Jen známé push služby, jinak `400 bad_endpoint`. `503 push_off`. |
| GET | `gifts/{code}?poll=1` | Totéž co meta, ale nepočítá se jako návštěva. Čekající stránka se tak každých 20 s ptá na `ringAt`. |
| GET | `gifts/{code}/clip?t={fileToken}` | Hlasový nebo video vzkaz tvůrce. |
| GET | `gifts/{code}/photo?t={fileToken}` | Fotka boxu (JPEG/PNG/WebP). Stejná kontrola tokenu a zámku. V `open` je jen `gift.photo = { caption, frame, w, h }`, id souboru se nezveřejňuje. |

`gift` = `{ code, title, message, signature, items: [{ id, name, description, file: { name, size } | null }] }`

## Dílny (účty bez hesla)

Všechny zápisy (vše kromě `GET` a cest `gifts/…`) potřebují hlavičku `X-Admin: 1` (ochrana proti CSRF).
Přihlášení drží HttpOnly cookie `xd_ws` (rok). Bez ní vrací chráněné cesty `401 unauthorized`.

| Metoda | Cesta | Popis |
|---|---|---|
| GET | `push/inbox?e={endpoint}` | Text posledního upozornění pro daný odběr (service worker po prázdném pushi). |
| GET/POST | `cron` | Pošle upozornění boxům, kterým právě nastal čas odemčení. `Authorization: Bearer CRON_SECRET` nebo `?key=CRON_SECRET` (když je `CRON_SECRET` nastavený). Vrátí `{ ok, sent, unsealed }` (`unsealed` = kolik starších souborů ještě čeká na zašifrování). |
| GET | `info` | `{ mail, signupCode, push }` (`push` = veřejný VAPID klíč nebo `null`): jestli server posílá e-maily a jestli zakládání chce kód. Bez přihlášení. |
| POST | `workshop` | Založí dílnu. Tělo `{ name?, email?, theme?, signupCode? }` (`signupCode` jen pokud je nastavený `SIGNUP_CODE`). Vrátí `{ workshop, mailed }` včetně `key` a přihlásí. `mailed` = odešel uvítací e-mail s odkazem. `400 bad_email`, `403 bad_signup_code`. |
| POST | `workshop/recover` | `{ email }`: pošle jeden e-mail s odkazy do všech dílen s touto adresou, nejvýš jednou za minutu. Odpověď je vždy `{ ok: true }`, ať adresa dílnu má, nebo ne. `400 bad_email`, `503 mail_off`. Bez přihlášení. |
| POST | `workshop/login` | `{ key }` z tajného odkazu `…/dilna#klic=KEY`. Přihlásí, vrátí `{ workshop }`. `401 bad_key`. |
| POST | `workshop/logout` | Odhlásí toto zařízení. |
| GET | `workshop` | `{ workshop }` |
| PUT | `workshop` | `{ name?, email? }` |
| POST/DELETE | `workshop/subscribe` | `{ endpoint }`: upozornění pro tvůrce (první otevření a první rozbalení každého boxu). |
| POST | `admin/gifts/{code}/ring` | „Zazvonit“: e-mail obdarovanému (má-li box `recipientEmail`) + push jeho prohlížečům + `ringAt` pro otevřenou stránku. `{ ok, ringAt, mailed, pushed }`, `429 too_soon` (1× za minutu). |
| POST | `workshop/send-link` | Pošle odkaz na uložený e-mail. `{ ok, email }`. `400 no_email`, `429 too_soon` (víc než 1 e-mail za minutu), `502 mail_failed`, `503 mail_off`. |
| POST | `workshop/rotate-key` | Nový klíč, starý přestane platit a ostatní zařízení se odhlásí. Vrátí `{ workshop, mailed }` s novým `key`. Má-li dílna e-mail, pošle na něj nový odkaz. |
| DELETE | `workshop` | Smaže dílnu se všemi boxy a PDF. |

`workshop` = `{ id, name, email, key, createdAt, giftCount, usedBytes, limits: { gifts, storageBytes, uploadBytes } }`

## Boxy a PDF dílny

Vyžadují přihlášenou dílnu. Cizí box nebo PDF vrací `404`, jako by neexistoval.

| Metoda | Cesta | Popis |
|---|---|---|
| GET | `admin/gifts` | seznam boxů dílny (souhrn) |
| POST | `admin/gifts` | vytvoří nový box, vrátí ho celý. `409 limit` při překročení `MAX_GIFTS` |
| GET | `admin/gifts/{code}` | celý box |
| PUT | `admin/gifts/{code}` | uloží box. `password`: řetězec = nastavit nové, `null` = bez hesla, vynecháno = beze změny. Připojit jde jen PDF vlastní dílny. |
| DELETE | `admin/gifts/{code}` | smaže box i jeho PDF |
| GET | `admin/gifts/{code}/opens` | záznam rozbalení, nejnovější první (nejvýš 200): `{ opens: [{ at, ip, place, ua, lang, via }] }` |
| POST | `admin/gifts/{code}/regenerate-code` | nový kód (adresa), vrátí box |
| POST | `admin/files` | tělo = surové PDF nebo obrázek (`application/octet-stream`), hlavička `X-File-Name` (URL-encoded), u obrázku volitelně `X-Image-Width` / `X-Image-Height`. Typ server pozná z prvních bajtů (PDF, JPEG, PNG, WebP; nic jiného, ani SVG). Vrátí `{ id, name, size, type, w, h }`. `415 bad_type`, `413 too_large` / `413 quota` |
| GET | `admin/files/{id}` | náhled PDF nebo fotky pro dílnu |

## Jak jsou data uložená

Všechno níže je na disku i v Redisu zašifrované (`server/storage/sealed.js`, stejně v `php/api.php`):

- Klíče: `šifrovací = HMAC-SHA256(APP_SECRET, "xd-data-enc-v1")`, `otiskový = HMAC-SHA256(APP_SECRET, "xd-data-id-v1")`.
- `otisk(druh, hodnota)` = prvních 32 písmen a číslic z base64url(`HMAC-SHA256(otiskový, "druh|hodnota")`). Kód dárku se ukládá jako `otisk("gift", kód)`.
- Záznam: `{ …id, x }`, kde `x = base64(iv12 | tag16 | AES-256-GCM(JSON))`. K záznamu ho váže AAD: `gift|<otisk>`, `workshop|<id>`, `file|<id>`, `open|<otisk>`, `sub|<scope>|<hash>`, `inbox|<hash>`.
- Soubor: `iv12 | tag16 | AES-256-GCM(obsah)`, AAD `body|<id>`, na disku `files/<id>.bin`.
- Značka `.sealed` (v Redisu `<prefix>sealed`) = `v1.<otisk("check", "key")>`, s `+files` po převodu všech starších souborů. Nesedí-li, API vrací `500 wrong_secret`.

## Uložená dílna

```json
{
  "id": "…",
  "name": "Tomova dílna",
  "email": "",
  "keyHash": "<sha256 hex klíče>",
  "keyEnc": "<base64(iv12 | tag16 | AES-256-GCM(klíč))>",
  "usedBytes": 12345,
  "mailedAt": "…",
  "createdAt": "…", "updatedAt": "…"
}
```

Index e-mailů pro přístup e-mailem: `otisk("mail", sha256("email|" + email.toLowerCase()))` → seznam id dílen (soubory `emails/<otisk>.json`, v Redisu hash `<prefix>emails`).

Klíč šifruje AES-256-GCM s klíčem `sha256("xd-key-enc|" + APP_SECRET)`. Formát je stejný v Node i PHP.
Přihlašovací cookie = `<id>.<exp>.<HMAC(APP_SECRET, "ws|id|keyHash[0..16]|exp")>`, takže výměna klíče zneplatní všechna starší přihlášení.

## Datový model boxu (uložený)

```json
{
  "code": "bekalo-mitusa",
  "owner": "<id dílny>",
  "title": "Dárek pro sestřičku",
  "showTitle": true,
  "message": "…",
  "signature": "…",
  "passwordHash": "pbkdf2_sha256$210000$<salt b64>$<hash b64>" ,
  "anytime": false,
  "openAt": "2026-12-24T17:00:00.000Z",
  "manualUnlock": false,
  "appearance": { "paper": "burgundy", "pattern": "stripes", "patternColor": null, "patternOpacity": null, "ribbon": "gold", "ribbonStyle": "cross", "bow": "classic", "deco": "none", "seal": "V" },
  "reveal": "all",
  "items": [{ "id": "…", "name": "…", "description": "…", "file": { "id": "…", "name": "poukaz.pdf", "size": 12345 } }],
  "theme": "christmas",
  "recipientEmail": "kata@example.cz",
  "notifiedAt": null,
  "ringAt": null,
  "photo": { "file": { "id": "…", "name": "hory.jpg", "size": 234567, "type": "image/jpeg", "w": 1600, "h": 1067 }, "caption": "Krkonoše 2025", "frame": "polaroid" },
  "createdAt": "…", "updatedAt": "…"
}
```

`appearance`:
- `paper` ∈ burgundy, scarlet, emerald, fir, midnight, plum, charcoal, ivory, frost, champagne, gold, blush, silver, kraft
- `pattern` ∈ plain, stripes, dots, tartan, stars, snow, trees, baubles, holly, candy, gingerbread, deer, hearts
- `patternColor` ∈ white, cream, gold, silver, bronze, red, green, navy, brown, black, nebo `null` = výchozí barva papíru
- `patternOpacity` = 5–90 (%), nebo `null` = výchozí výraznost papíru
- `ribbon` ∈ gold, silver, copper, red, burgundy, pink, green, navy, white, black · `ribbonStyle` ∈ cross, single, none
- `bow` ∈ classic, double, rosette, small, simple, none · `deco` ∈ none, holly, pine, candy, bauble, star, bells, orange · `seal` = 0–2 znaky

`theme` ∈ christmas, birthday, wedding, general (výchozí christmas). Dílna má `theme` taky: poslední zvolenou příležitost, `PUT workshop { theme }`. A `notifyOpen` (e-mail tvůrci při prvním rozbalení, výchozí `true`).
`recipientEmail`: komu v čas odemčení přijde e-mail; `notifiedAt`: kdy odešel (při novém budoucím čase se vynuluje).
Statistiky (`stats` v `GET admin/gifts` a `admin/gifts/{code}`): `{ views, opens, firstViewAt, lastViewAt, firstOpenAt, lastOpenAt }`. Ukládají se zvlášť (Redis `stats:<code>`, soubor `stats/<code>.json`), aby návštěva nikdy nepřepsala tvůrcovu úpravu.
Záznam rozbalení (`opens`): při každém rozbalení čas, IP adresa, `ua` (User-Agent), `lang` (jazyk prohlížeče), `place` (přibližné místo, posílá ho jen Vercel) a `via` ∈ `password`, `token` (stejný prohlížeč už dárek rozbalil dřív), `none` (dárek bez hesla). Tvůrcovy náhledy se nezapisují. Ukládá se v Redisu `opens:<code>` nebo v souboru `opens/<code>.jsonl` a maže se s boxem nebo při výměně kódu.

`photo` (nebo `null`): obrázek nahraný stejnou dílnou, `caption` do 200 znaků, `frame` ∈ polaroid, postcard. V `PUT` vynechané `photo` = beze změny, `null` = odebrat (soubor se smaže).
`reveal` ∈ `all` (najednou), `sequential` (postupně), `choice` (vybere příjemce). Neplatné hodnoty server nahradí výchozími; boxy uložené před zavedením těchto polí je dostanou automaticky.
Veřejné `GET gifts/{code}` vrací i `appearance` (krabice se kreslí před otevřením), `open` vrací v `gift` i `reveal` a `appearance`.

Dárek je odemčený, když platí `manualUnlock || anytime || now >= openAt` (čas serveru).
Hash hesla používá PBKDF2-SHA256 ve stejném formátu v Node i PHP, takže data jsou mezi backendy přenositelná.
Heslo se před odesláním normalizuje v prohlížeči (malá písmena, bez diakritiky, bez mezer na okrajích).
