/* The PDF voucher as a real letter: it comes out of the box folded in three, tied with the box's ribbon and
   sealed. Pulling it (finger, mouse, two fingers, a tap) breaks the seal and unfolds it to the full screen.
   Then it is a sheet of paper – or a pile of them – handled by gestures; the buttons stay hidden until a tap.
   Springs, zooming and moving come from viewer.js, the pages are painted by pdf.js.

   Folds of the letter, along the longer side:  | flap 26 % | middle 37 % | last 37 % |  */
(function () {
  const { esc } = window.XD;
  const { icon, ICONS, clamp } = window.XDviewer;
  const MAX_PIXELS = 14e6;                         // phones refuse bigger canvases
  const A4 = [595.28, 841.89];
  const engine = () => import("./pdf.js");
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  const FOLD = [[0, .26], [.26, .37], [.63, .37]];      // start and length of the three parts
  const ease = t => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
  const unsealed = new Set();                    // letters whose seal is already broken


  /** opener: the button on the page; file: { get() → Response, save() downloads it }; name: title of the item;
      look: { id, vars, seal, ribbon } – the box it came from (colours, letter on the seal, tied with a ribbon?) */
  function open(opener, file, name, look = {}) {
    const sheets = [];                             // { el, page, vw, vh (pt), w, h (px at zoom 1), px, canvas, task }
    let doc = null, idx = 0, step = innerWidth, from = 0, wheelAt = 0, wheelSum = 0;
    let letter = null, across = false;             // the folded letter; across = a wide voucher, its folds stand upright
    let flat = false, pulling = false, auto = false, broken = unsealed.has(look.id), small = 1, homeZ = 0;
    let shown = true, wasShown = true, tappedAt = 0, textTimer = 0;
    let prints = null, printing = false;

    // p = page on top, u = how far the letter is unfolded, q = the pile showing under it, a = opacity while it is lifted
    const springs = { p: [120, .95, .001], u: [36, 1, .002], q: [60, 1, .01], a: [120, 1] };
    const v = window.XDviewer.open({
      className: "is-voucher",
      label: `Poukaz: ${name}`,
      hit: ".vv-sheet, .vv-letter",
      max: 5,
      pinchAway: true,
      springs,
      stage: `<div class="kv-move"></div>`,
      controls: `
        <div class="vv-wait" role="status"><span class="spinner" aria-hidden="true"></span><span class="visually-hidden">Otevírám poukaz…</span></div>
        <button type="button" class="vv-pull" hidden>Potáhni a rozbal</button>
        <p class="vv-count" aria-live="polite" hidden></p>
        <button type="button" class="kv-btn vv-prev" aria-label="Předchozí stránka" title="Předchozí stránka" hidden>${icon("M14.5 5.5L8 12l6.5 6.5")}</button>
        <button type="button" class="kv-btn vv-next" aria-label="Další stránka" title="Další stránka" hidden>${icon("M9.5 5.5L16 12l-6.5 6.5")}</button>
        <div class="vv-tools">
          <div class="vv-group">
            <button type="button" class="kv-btn" data-do="out" aria-label="Oddálit" title="Oddálit">${icon(ICONS.out)}</button>
            <button type="button" class="kv-btn" data-do="in" aria-label="Přiblížit" title="Přiblížit">${icon(ICONS.in)}</button>
          </div>
          <div class="vv-group">
            <button type="button" class="kv-btn" data-do="print" aria-label="Vytisknout" title="Vytisknout">${icon("M7 9V4h10v5M7 17H5a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-2M7 14h10v6H7z")}</button>
            <button type="button" class="kv-btn" data-do="save" aria-label="Stáhnout PDF" title="Stáhnout PDF">${icon(ICONS.save)}</button>
          </div>
        </div>`,

      size() {
        step = innerWidth + 40;
        for (const s of sheets) fit(s);
        sizeLetter();
        clearance();
        return sheets[idx];
      },
      bake(z) {
        for (const s of sheets) {
          s.el.style.width = `${s.w * z}px`; s.el.style.height = `${s.h * z}px`;
          s.el.style.setProperty("--total-scale-factor", s.w * z / s.vw);
        }
        if (letter) { letter.style.width = `${sheets[idx].w * z}px`; letter.style.height = `${sheets[idx].h * z}px`; }
      },
      fixed: () => !flat,
      lean: () => !flat,
      draw(cur, baked, closing) {
        move.style.opacity = closing ? clamp((cur.z - homeZ) / .1, 0, 1) : clamp(cur.a, 0, 1);
        if (auto && cur.z > .7) { auto = false; v.goal.u = 1; }
        if (!flat && !closing && !pulling && v.goal.u === 1 && cur.u > .997) spread();
        if (!flat) { drawLetter(cur, baked, closing); return; }
        const top = sheets[idx], still = Math.abs(cur.p - idx) < .01;
        sheets.forEach((s, i) => {
          const off = i - cur.p, el = s.el.style;
          // those before lie turned away on the left, those after wait in the pile and peek out a little
          const bigger = s.w > top.w * 1.05 || s.h > top.h * 1.05;
          const seen = i === idx || (cur.z < 1.05 && off > -1 && off < 2.4 && !(still && bigger));
          el.visibility = seen ? "" : "hidden";
          if (!seen) return;
          const d = clamp(off, 0, 2) * cur.q, side = i % 2 ? 1 : -1;
          el.transform = off < 0
            ? `translate(-50%,-50%) translate(${off * step * baked}px,${off * 26 * baked}px) rotate(${off * 9}deg)`
            : `translate(-50%,-50%) translate(${d * 3 * side}px,${d * 3}px) rotate(${d * .7 * side}deg)`;
        });
      },
      home() {
        const b = opener.isConnected && opener.getBoundingClientRect(), s = sheets[idx];
        homeZ = !b || !b.width ? .3 : b.width / (s.w * (across ? FOLD[1][1] : 1) * small);
        homeZ = Math.min(homeZ, .8);
        if (!b || !b.width) return { x: 0, y: innerHeight * .4, z: homeZ, r: 0 };
        return { x: b.left + b.width / 2 - innerWidth / 2, y: b.top + b.height / 2 - innerHeight / 2, z: homeZ, r: 0 };
      },
      /* the mouse moves the paper; once the buttons are out, it can also select text (a voucher's code) */
      skip: e => shown && e.pointerType === "mouse" && !!e.target.closest(".vv-text span"),
      beside() { if (!flat || shown) return false; buttons(true); return true; },
      tap(p, second) {
        tappedAt = performance.now();
        if (!flat) { unfold(); return; }
        const a = p.target.closest("a[href]");
        if (a) { if (/^https?:/.test(a.href)) window.open(a.href, "_blank", "noopener"); else location.href = a.href; return; }
        if (second) { buttons(wasShown); v.zoomToggle(2.4, p); return; }
        wasShown = shown;
        buttons(!shown);
      },
      grab(dx, dy) {
        if (!flat) return pull(dx, dy);
        return sheets.length > 1 && Math.abs(dx) > Math.abs(dy) ? turn() : null;
      },
      spread: () => (flat ? null : pull()),
      /* like in a document: the wheel moves, with Ctrl (or a pinch on a touchpad) it zooms */
      wheel(e, dx, dy) {
        if (!flat) { if (Math.abs(dx) + Math.abs(dy) > 3) unfold(); return true; }
        if (e.ctrlKey) return false;
        if (v.goal.z > 1) { v.panBy(-dx, -dy); return true; }
        const t = performance.now();
        if (t - wheelAt > 250) wheelSum = 0;
        else if (wheelSum === null) { wheelAt = t; return true; }                  // one page per spin
        wheelAt = t;
        wheelSum += Math.abs(dy) > Math.abs(dx) ? dy : dx;
        if (Math.abs(wheelSum) > 60) { go(idx + Math.sign(wheelSum)); wheelSum = null; }
        return true;
      },
      key(e) {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "p") { print(); return true; }
        if (e.ctrlKey || e.metaKey || e.altKey) return false;
        if (!flat) {
          if (!/^(Arrow|Page|[+=]$)/.test(e.key)) return false;
          unfold();
          return true;
        }
        const whole = v.goal.z === 1;
        const to = e.key === "PageDown" || (whole && (e.key === "ArrowRight" || e.key === "ArrowDown")) ? idx + 1
          : e.key === "PageUp" || (whole && (e.key === "ArrowLeft" || e.key === "ArrowUp")) ? idx - 1
          : e.key === "Home" ? 0 : e.key === "End" ? sheets.length - 1 : null;
        if (to === null) return false;
        go(to);
        return true;
      },
      onRest(z) { if (sheets[idx]) paint(sheets[idx], z); },
      /* folded up again on its way back */
      onClosing() {
        clearTimeout(textTimer);
        hint.hidden = true;
        if (letter) { springs.u = [170, 1, .004]; v.goal.u = 0; if (flat) fold(); }
      },
      onFinish() {
        clearTimeout(textTimer);
        for (const s of sheets) { s.task?.cancel(); if (s.canvas) s.canvas.width = 0; }
        doc?.loadingTask.destroy();
        dropPrints();
      }
    });
    if (!v) return;
    const { $, dlg } = v;
    const hint = $(".vv-pull"), stage = $(".kv-stage");
    const move = $(".kv-move"), wait = $(".vv-wait"), count = $(".vv-count"), prev = $(".vv-prev"), next = $(".vv-next"), bPrint = $("[data-do=print]");

    /** the whole page, as big as the screen allows */
    function fit(s) {
      const k = Math.min((innerWidth - (innerWidth < 600 ? 16 : 48)) / s.vw, (innerHeight - (innerHeight < 500 ? 14 : 32)) / s.vh);
      s.w = s.vw * k; s.h = s.vh * k;
    }
    /** buttons that lie over the page get a dark ground, beside it they are just gold lines */
    function clearance() {
      const s = sheets[idx], x = (innerWidth - s.w) / 2, y = (innerHeight - s.h) / 2;
      for (const b of [...dlg.querySelectorAll(".kv-btn"), count]) {
        const r = b.getBoundingClientRect();
        b.classList.toggle("over", r.width > 0 && r.right > x && r.left < innerWidth - x && r.bottom > y && r.top < innerHeight - y);
      }
    }
    function buttons(on) {
      shown = on;
      dlg.classList.toggle("quiet", !on);
    }
    /* whoever moves around with the keyboard must see where they are */
    dlg.addEventListener("focusin", e => { if (!shown && e.target.matches(".kv-btn:focus-visible")) buttons(true); });
    /* text picked with the mouse only while the buttons are out; a plain click on it puts them away */
    stage.addEventListener("mousedown", e => { if (!shown) e.preventDefault(); });
    stage.addEventListener("click", e => {
      clearTimeout(textTimer);
      if (!shown || !flat || e.detail !== 1 || performance.now() - tappedAt < 80 || !e.target.closest(".vv-text span")) return;
      textTimer = setTimeout(() => { if (getSelection()?.isCollapsed !== false) buttons(false); }, 320);
    });

    /* ---------- the folded letter ----------
       u = how far it is unfolded: the ribbon slides off, the seal breaks, the flap turns over, then the last part */
    function makeLetter() {
      const mark = esc(look.seal || "✦");
      const seal = part => `<span class="vv-seal ${part}"><b>${mark}</b></span>`;
      letter = document.createElement("div");
      letter.className = "vv-letter";
      for (const [k, val] of Object.entries(look.vars || {})) if (/^--(rb|pl|pp|seal)/.test(k)) letter.style.setProperty(k, val);
      letter.innerHTML = `
        <div class="vv-cast"></div>
        <div class="vv-part mid"><div class="vv-in"><canvas></canvas><i></i></div></div>
        <div class="vv-part last"><div class="vv-in"><canvas></canvas><i></i></div><div class="vv-out">${seal("b")}<i></i></div></div>
        <div class="vv-part flap"><div class="vv-in"><canvas></canvas><i></i></div><div class="vv-out"><p class="vv-name"><span>${esc(name)}</span></p>${seal("a")}<i></i></div></div>
        <div class="vv-tie">${look.ribbon === false ? "" : `<span class="l"></span><span class="r"></span>`}${seal("")}</div>`;
      letter.setAttribute("aria-hidden", "true");
      move.append(letter);
      const q = c => letter.querySelector(c);
      Object.assign(letter, { flap: q(".flap"), last: q(".last"), tie: q(".vv-tie"), cast: q(".vv-cast"), l: q(".vv-tie .l"), r: q(".vv-tie .r"), whole: q(".vv-tie .vv-seal"),
        papers: [q(".flap canvas"), q(".mid canvas"), q(".last canvas")] });
      if (broken) letter.tie.hidden = true;
    }
    /** folded, it is held a little further away so it never fills the screen */
    function sizeLetter() {
      if (!letter) return;
      const s = sheets[idx];
      across = s.vw > s.vh * 1.05;
      letter.classList.toggle("across", across);
      const w = s.w * (across ? FOLD[1][1] : 1), h = s.h * (across ? 1 : FOLD[1][1]);
      small = Math.min(1, 540 / w, 480 / h, (innerWidth - 56) / w, (innerHeight - 150) / h);
      letter.style.setProperty("--d", `${Math.sqrt(w * h) * .24}px`);             // size of the seal, the rest follows
      hint.style.top = `${innerHeight / 2 + h * small / 2 + 22}px`;
    }
    /** the painted page cut into the three parts */
    function slice(s) {
      if (!letter || !s?.canvas?.width) return;
      const src = s.canvas, k = Math.min(1, s.w * Math.min(devicePixelRatio || 1, 3) / src.width);
      letter.papers.forEach((c, i) => {
        const [from, len] = FOLD[i];
        const [x, y, w, h] = across ? [from * src.width, 0, len * src.width, src.height] : [0, from * src.height, src.width, len * src.height];
        c.width = Math.round(w * k); c.height = Math.round(h * k);
        c.getContext("2d").drawImage(src, x, y, w, h, 0, 0, c.width, c.height);
      });
    }
    function drawLetter(cur, baked, closing) {
      if (!letter) return;
      const u = clamp(cur.u, 0, 1), s = sheets[idx];
      const rib = ease(u / .24), a = ease((u - .1) / .5), b = ease((u - .46) / .54), all = (a + b) / 2;
      const fold = (el, deg, z) => { el.style.transform = `translateZ(${z}px) rotate${across ? "Y" : "X"}(${across ? -deg : deg}deg)`; };
      const mid = (.5 - FOLD[1][0] - FOLD[1][1] / 2) * (1 - all) * 100;                     // keeps the folded letter in the middle
      const len = Math.max(s.w, s.h) * baked, k = small + (1 - small) * all;
      letter.style.transform = `translate(-50%,-50%) perspective(${len * 2.4}px) scale(${k}) rotateX(${cur.tx}deg) rotateY(${cur.ty}deg) translate${across ? "X" : "Y"}(${mid}%)`;
      fold(letter.flap, -180 * (1 - a), 3 * (1 - a));
      fold(letter.last, 180 * (1 - b), .6 * (1 - b));
      letter.flap.style.setProperty("--shade", Math.sin(a * Math.PI) * .28);
      letter.last.style.setProperty("--shade", Math.sin(b * Math.PI) * .28);
      const reach = t => Math.max(0, -Math.cos(t * Math.PI));                              // how far the turned part sticks out: that much casts a shadow
      const from = FOLD[1][0] * (1 - reach(a)) * 100, to = FOLD[2][1] * (1 - reach(b)) * 100;
      letter.cast.style.inset = across ? `0 ${to}% 0 ${from}%` : `${from}% 0 ${to}% 0`;
      if (!broken || !letter.tie.hidden) {
        letter.whole.style.visibility = u > .085 || broken ? "hidden" : "";
        letter.tie.style.opacity = 1 - rib;
        if (letter.l) for (const [el, way] of [[letter.l, -1], [letter.r, 1]]) {
          el.style.transform = across ? `translate(${rib * 24}px,${way * rib * 75}%) rotate(${way * rib * 12}deg)` : `translate(${way * rib * 75}%,${rib * 34}px) rotate(${way * rib * 8}deg)`;
        }
        if (rib === 1) letter.tie.hidden = true;
      }
      if (!broken && u > .12) { broken = true; unsealed.add(look.id); navigator.vibrate?.(14); }
      if (u > .03 || closing) hint.classList.add("gone");
    }
    /** pulling the letter open; the paper follows the hand. Without a direction: two fingers moving apart */
    function pull(dx, dy) {
      const start = v.cur.u, far = Math.hypot(dx, dy) || 1, wx = dx / far, wy = dy / far;
      const way = clamp(Math.min(sheets[idx].w, sheets[idx].h) * small * 1.15, 220, 620);
      const along = (x, y) => x * wx + y * wy;
      pulling = true; auto = false;
      return {
        move(x, y) {
          const d = y === undefined ? x * .75 : along(x, y) / way;
          v.cur.u = v.goal.u = clamp(start + d, broken ? .13 : 0, 1);
          v.vel.u = 0;
        },
        end(x, y, vx, vy) {
          pulling = false;
          const speed = vx || vy ? along(vx, vy) : 0;
          v.goal.u = broken || v.cur.u > .1 || speed > .35 ? 1 : 0;
          if (speed > 0) v.vel.u = Math.min(3, speed * 1000 / way);
        }
      };
    }
    function unfold() {
      if (flat || v.isClosed()) return;
      auto = false;
      v.goal.u = 1;
      v.settle();
    }
    /** unfolded: the letter gives way to the real pages */
    function spread() {
      flat = true;
      letter.style.visibility = "hidden";
      hint.hidden = true;
      v.goal.tx = v.goal.ty = 0; v.goal.q = 1;
      const s = sheets[idx].el;
      s.tabIndex = -1;
      if (document.activeElement === hint || document.activeElement === document.body || !dlg.contains(document.activeElement)) s.focus({ preventScroll: true });
      v.settle();
    }
    function fold() {
      flat = false;
      slice(sheets[idx]);
      letter.tie.hidden = true;
      letter.style.visibility = "";
      for (const s of sheets) s.el.style.visibility = "hidden";
      v.cur.u = 1;
    }
    hint.addEventListener("click", unfold);

    /** the sheet on top follows the hand and is laid aside; the next one lies under it */
    function turn() {
      from = v.cur.p;
      buttons(false);
      return {
        move(dx) {
          let p = from - dx / step;
          const end = sheets.length - 1;
          if (p < 0) p *= .3; else if (p > end) p = end + (p - end) * .3;
          v.cur.p = v.goal.p = p; v.vel.p = 0;
        },
        end(dx, dy, vx) { go(idx + (Math.abs(vx) > .4 ? -Math.sign(vx) : Math.abs(dx) > innerWidth * .22 ? -Math.sign(dx) : 0)); }
      };
    }

    async function start() {
      const [pdf, res] = await Promise.all([engine(), file.get()]);
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.message || "");
      const d = await pdf.load(await res.arrayBuffer());
      if (v.isClosed()) { d.loadingTask.destroy(); return; }
      doc = d;
      for (let i = 0; i < doc.numPages; i++) {
        const el = document.createElement("div");
        el.className = "vv-sheet";
        el.style.zIndex = doc.numPages - i;
        el.style.visibility = "hidden";
        el.setAttribute("role", "group");
        el.setAttribute("aria-label", doc.numPages > 1 ? `Strana ${i + 1} z ${doc.numPages}` : "Poukaz");
        move.append(el);
        sheets.push({ el, i, vw: A4[0], vh: A4[1], w: 0, h: 0, px: 0 });
      }
      await measure(sheets[0]);
      if (v.isClosed()) return;
      fit(sheets[0]);
      paint(sheets[0], 1).then(show, () => fail(BROKEN));           // painted while the letter is still closed
      makeLetter();
      wait.hidden = true;
      dlg.classList.add("ready");
      buttons(false);
      const still = reduce.matches;
      v.goal.a = 1;
      v.goal.u = still ? 1 : 0;
      auto = !still && broken;
      hint.hidden = still || broken;
      v.lift(50, -40);
      v.cur.a = 0;
      if (!hint.hidden) { hint.focus({ preventScroll: true }); nudge(1700); nudge(4600); }
    }
    /** nobody pulls? the letter stirs a little */
    function nudge(ms) {
      setTimeout(() => {
        if (v.isClosed() || flat || pulling || v.goal.u || v.cur.u > .01) return;
        v.vel.tx = 90; v.vel.ty = -110;
        v.settle();
      }, ms);
    }

    async function measure(s) {
      if (s.page) return;
      s.page = await doc.getPage(s.i + 1);
      const vp = s.page.getViewport({ scale: 1 });
      const changed = vp.width !== s.vw || vp.height !== s.vh;
      s.vw = vp.width; s.vh = vp.height;
      s.el.classList.toggle("across", s.vw > s.vh * 1.05);
      return changed;
    }
    /** paints the page for the given zoom, unless it already is at least that sharp */
    async function paint(s, z) {
      const want = Math.min(s.w * z * Math.min(devicePixelRatio || 1, 3), Math.sqrt(MAX_PIXELS * s.vw / s.vh));
      if (s.px >= want * .95) return;
      s.task?.cancel();
      s.px = want;
      const canvas = document.createElement("canvas");
      const viewport = s.page.getViewport({ scale: want / s.vw });
      canvas.width = Math.round(viewport.width); canvas.height = Math.round(viewport.height);
      const task = s.task = s.page.render({ canvas, viewport });
      try { await task.promise; } catch (e) {
        if (e?.name !== "RenderingCancelledException") throw e;
        return;
      } finally { if (s.task === task) s.task = null; }
      if (v.isClosed()) return;
      if (s.canvas) { s.canvas.replaceWith(canvas); s.canvas.width = 0; } else { s.el.prepend(canvas); overlay(s); }
      s.canvas = canvas;
      if (!flat && s === sheets[idx]) slice(s);
    }
    /** invisible text to select and read out, and the links of the PDF */
    async function overlay(s) {
      const text = document.createElement("div");
      text.className = "vv-text";
      s.el.append(text);
      try {
        await (await engine()).textLayer(s.page, text);
        const vp = s.page.getViewport({ scale: 1 });
        for (const a of await s.page.getAnnotations()) {
          if (a.subtype !== "Link" || !a.url) continue;
          const [x1, y1, x2, y2] = vp.convertToViewportRectangle(a.rect);
          const link = document.createElement("a");
          link.href = a.url; link.target = "_blank"; link.rel = "noopener"; link.draggable = false;
          link.setAttribute("aria-label", a.contentsObj?.str || a.url);
          link.style.cssText = `left:${Math.min(x1, x2) / vp.width * 100}%;top:${Math.min(y1, y2) / vp.height * 100}%;width:${Math.abs(x2 - x1) / vp.width * 100}%;height:${Math.abs(y2 - y1) / vp.height * 100}%`;
          s.el.append(link);
        }
      } catch { /* the picture of the page is enough */ }
    }

    /** arrows and counter; paints the current page and its neighbours, forgets the distant ones */
    async function show() {
      const n = sheets.length;
      prev.hidden = next.hidden = count.hidden = n < 2;
      prev.setAttribute("aria-disabled", idx === 0);
      next.setAttribute("aria-disabled", idx === n - 1);
      clearance();
      count.innerHTML = `${idx + 1}<i aria-hidden="true">/</i><span class="visually-hidden"> z </span>${n}`;
      sheets.forEach((s, i) => {
        s.el.setAttribute("aria-hidden", i !== idx);
        s.el.inert = i !== idx;
        if (Math.abs(i - idx) > 1 && s.canvas) { s.canvas.width = 0; s.canvas.remove(); s.canvas = null; s.px = 0; s.el.replaceChildren(); }
      });
      const at = idx;
      for (const i of [at, at + 1, at - 1]) {
        const s = sheets[i];
        if (!s || v.isClosed() || at !== idx) continue;
        try {
          if (await measure(s)) v.refit();
          if (at === idx && !s.canvas) await paint(s, 1);
        } catch { /* a broken page stays blank */ }
      }
    }
    function go(i) {
      if (!sheets.length || v.isClosed()) return;
      const to = clamp(i, 0, sheets.length - 1), turned = to !== idx;
      idx = to;
      v.goal.p = idx; v.goal.z = 1;
      if (turned) getSelection()?.removeAllRanges();
      v.refit();
      if (turned) show();
    }
    prev.addEventListener("click", () => go(idx - 1));
    next.addEventListener("click", () => go(idx + 1));
    /* a tap on a link is handled in tap(); only the keyboard clicks it directly */
    stage.addEventListener("click", e => { if (e.detail > 0 && e.target.closest("a")) e.preventDefault(); });

    /* ---------- printing: only the pages, at their real size on A4 ---------- */
    async function print() {
      if (printing || !doc) return;
      printing = true;
      bPrint.setAttribute("aria-busy", "true");
      try {
        prints ??= await makePrints();
        if (v.isClosed()) { dropPrints(); return; }
        document.body.append(prints);
        document.documentElement.classList.add("vv-printing");
        window.print();
      } catch { fail("Poukaz se nepodařilo připravit k tisku. Stáhni si PDF a vytiskni ho z něj."); }
      finally { printing = false; bPrint.removeAttribute("aria-busy"); }
    }
    async function makePrints() {
      const box = document.createElement("div");
      box.className = "vv-print";
      for (const s of sheets) {
        await measure(s);
        const scale = Math.min(220 / 72, Math.sqrt(MAX_PIXELS / (s.vw * s.vh)));
        const viewport = s.page.getViewport({ scale });
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(viewport.width); canvas.height = Math.round(viewport.height);
        await s.page.render({ canvas, viewport, intent: "print" }).promise;
        const blob = await new Promise(r => canvas.toBlob(r, "image/png"));
        canvas.width = 0;
        const page = document.createElement("div"), img = new Image();
        page.className = s.vw > s.vh ? "land" : "";
        img.src = URL.createObjectURL(blob);
        img.alt = "";
        img.style.width = `${s.vw}pt`;
        await img.decode();
        page.append(img);
        box.append(page);
      }
      return box;
    }
    /* kept until the voucher is closed: some phones build the print preview only after print() returns */
    function dropPrints() {
      prints?.querySelectorAll("img").forEach(i => URL.revokeObjectURL(i.src));
      prints?.remove();
      prints = null;
      document.documentElement.classList.remove("vv-printing");
    }
    bPrint.addEventListener("click", print);
    $("[data-do=save]").addEventListener("click", file.save);

    function fail(text) {
      if (v.isClosed()) return;
      wait.hidden = false;
      wait.className = "vv-wait vv-error";
      wait.innerHTML = `<p>${esc(text)}</p><button type="button" class="btn small gold">Stáhnout PDF</button>`;
      wait.querySelector("button").addEventListener("click", file.save);
      if (doc) setTimeout(() => { wait.hidden = true; }, 6000);
    }
    const BROKEN = "Poukaz se tu nepodařilo zobrazit. Stáhni si ho jako PDF.";
    start().catch(e => fail(e?.message && !e.name?.includes("Exception") && e.constructor === Error && e.message || BROKEN));
  }

  /** the present was wrapped again → so are its letters */
  window.XDvoucher = { open, reseal: () => unsealed.clear(), warm: () => engine().catch(() => {}) };
})();
