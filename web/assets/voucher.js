/* The PDF voucher opened right on the page: the whole sheet fills the screen, no reader around it.
   Turning pages (arrows, swipe, wheel), zooming and moving come from viewer.js; pages are painted by pdf.js. */
(function () {
  const { esc } = window.XD;
  const { icon, ICONS, clamp } = window.XDviewer;
  const MAX_PIXELS = 14e6;                         // phones refuse bigger canvases
  const A4 = [595.28, 841.89];
  const wide = matchMedia("(min-aspect-ratio: 1/1)");
  const engine = () => import("./pdf.js");

  /** opener: the button on the page; path: the file's address below api/; name: title of the item */
  function open(opener, path, name) {
    const sheets = [];                             // { el, page, vw, vh (pt), w, h (px at zoom 1), px, canvas, task }
    let doc = null, idx = 0, step = innerWidth, from = 0, wheelAt = 0, wheelSum = 0;
    let prints = null, printing = false;

    const v = window.XDviewer.open({
      className: "is-voucher",
      label: `Poukaz: ${name}`,
      hit: ".vv-sheet",
      max: 5,
      springs: { p: [150, .95], a: [120, 1] },     // p = page showing, a = opacity while it is lifted / put back
      stage: `<div class="kv-move"></div>`,
      controls: `
        <div class="vv-wait" role="status"><span class="spinner" aria-hidden="true"></span><span class="visually-hidden">Otevírám poukaz…</span></div>
        <p class="vv-count" aria-live="polite" hidden></p>
        <button type="button" class="kv-btn vv-gold vv-prev" aria-label="Předchozí stránka" title="Předchozí stránka" hidden>${icon("M14.5 5.5L8 12l6.5 6.5")}</button>
        <button type="button" class="kv-btn vv-gold vv-next" aria-label="Další stránka" title="Další stránka" hidden>${icon("M9.5 5.5L16 12l-6.5 6.5")}</button>
        <div class="vv-tools">
          <div class="vv-group">
            <button type="button" class="kv-btn vv-gold" data-do="out" aria-label="Oddálit" title="Oddálit">${icon(ICONS.out)}</button>
            <button type="button" class="kv-btn vv-gold" data-do="in" aria-label="Přiblížit" title="Přiblížit">${icon(ICONS.in)}</button>
          </div>
          <div class="vv-group">
            <button type="button" class="kv-btn vv-gold" data-do="print" aria-label="Vytisknout" title="Vytisknout">${icon("M7 9V4h10v5M7 17H5a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-2M7 14h10v6H7z")}</button>
            <a class="kv-btn vv-gold" href="api/${esc(path)}&amp;dl=1" aria-label="Stáhnout PDF" title="Stáhnout PDF">${icon(ICONS.save)}</a>
          </div>
        </div>`,

      size() {
        step = innerWidth + 40;
        for (const s of sheets) fit(s);
        return sheets[idx];
      },
      bake(z) {
        for (const s of sheets) {
          s.el.style.width = `${s.w * z}px`; s.el.style.height = `${s.h * z}px`;
          s.el.style.setProperty("--total-scale-factor", s.w * z / s.vw);
        }
      },
      draw(cur, baked) {
        sheets.forEach((s, i) => {
          const off = i - cur.p;
          s.el.style.visibility = Math.abs(off) < 1 && (i === idx || cur.z < 1.05) ? "" : "hidden";
          s.el.style.transform = `translate(-50%,-50%) translateX(${off * step * baked}px)`;
          s.el.style.opacity = clamp(cur.a, 0, 1);
        });
      },
      home() {
        const b = opener.isConnected && opener.getBoundingClientRect(), s = sheets[idx];
        if (!b || !b.width) return { x: 0, y: innerHeight * .4, z: .3, r: 0 };
        return { x: b.left + b.width / 2 - innerWidth / 2, y: b.top + b.height / 2 - innerHeight / 2, z: b.width / s.w, r: 0 };
      },
      /* text can be selected with a mouse (a voucher's code); elsewhere the mouse moves the sheet */
      skip: e => e.pointerType === "mouse" && !!e.target.closest(".vv-text span"),
      tap(p, second) {
        const a = p.target.closest("a[href]");
        if (a) { if (/^https?:/.test(a.href)) window.open(a.href, "_blank", "noopener"); else location.href = a.href; return; }
        if (second) v.zoomToggle(2.4, p);
      },
      swipe: {
        on: () => sheets.length > 1,
        start() { from = v.cur.p; },
        move(dx) {
          let p = from - dx / step;
          const end = sheets.length - 1;
          if (p < 0) p *= .3; else if (p > end) p = end + (p - end) * .3;
          v.cur.p = v.goal.p = p; v.vel.p = 0;
        },
        end(dx, vx) { go(idx + (Math.abs(vx) > .4 ? -Math.sign(vx) : Math.abs(dx) > innerWidth * .22 ? -Math.sign(dx) : 0)); }
      },
      /* like in a document: the wheel moves, with Ctrl (or a pinch on a touchpad) it zooms */
      wheel(e, dx, dy) {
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
        const flat = v.goal.z === 1;
        const to = e.key === "PageDown" || (flat && (e.key === "ArrowRight" || e.key === "ArrowDown")) ? idx + 1
          : e.key === "PageUp" || (flat && (e.key === "ArrowLeft" || e.key === "ArrowUp")) ? idx - 1
          : e.key === "Home" ? 0 : e.key === "End" ? sheets.length - 1 : null;
        if (to === null) return false;
        go(to);
        return true;
      },
      onRest(z) { if (sheets[idx]) paint(sheets[idx], z); },
      onClosing() { v.goal.a = 0; },
      onFinish() {
        for (const s of sheets) { s.task?.cancel(); if (s.canvas) s.canvas.width = 0; }
        doc?.loadingTask.destroy();
        dropPrints();
      }
    });
    if (!v) return;
    const { $, dlg } = v;
    const move = $(".kv-move"), wait = $(".vv-wait"), count = $(".vv-count"), prev = $(".vv-prev"), next = $(".vv-next"), bPrint = $("[data-do=print]"), tools = $(".vv-tools");

    /** the whole page on the screen; beside it (or below, on an upright phone) stays room for the buttons */
    function fit(s) {
      const low = innerHeight < 500;
      const roomW = innerWidth - (wide.matches ? (low ? 128 : 172) : innerWidth < 600 ? 20 : 64);
      const roomH = innerHeight - (wide.matches ? (low ? 16 : 32) : 2 * (innerHeight - tools.getBoundingClientRect().top + 10));
      const k = Math.min(roomW / s.vw, roomH / s.vh);
      s.w = s.vw * k; s.h = s.vh * k;
    }

    async function start() {
      const [pdf, res] = await Promise.all([engine(), window.XD.fetch(path)]);
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.message || "");
      const d = await pdf.load(await res.arrayBuffer());
      if (v.isClosed()) { d.loadingTask.destroy(); return; }
      doc = d;
      for (let i = 0; i < doc.numPages; i++) {
        const el = document.createElement("div");
        el.className = "vv-sheet";
        el.setAttribute("role", "group");
        el.setAttribute("aria-label", doc.numPages > 1 ? `Strana ${i + 1} z ${doc.numPages}` : "Poukaz");
        move.append(el);
        sheets.push({ el, i, vw: A4[0], vh: A4[1], w: 0, h: 0, px: 0 });
      }
      await measure(sheets[0]);
      fit(sheets[0]);
      await paint(sheets[0], 1);
      if (v.isClosed()) return;
      wait.hidden = true;
      dlg.classList.add("ready");
      v.goal.a = 1;
      v.lift();
      v.cur.a = 0;
      show();
    }

    async function measure(s) {
      if (s.page) return;
      s.page = await doc.getPage(s.i + 1);
      const vp = s.page.getViewport({ scale: 1 });
      const changed = vp.width !== s.vw || vp.height !== s.vh;
      s.vw = vp.width; s.vh = vp.height;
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
    $(".kv-stage").addEventListener("click", e => { if (e.detail > 0 && e.target.closest("a")) e.preventDefault(); });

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

    function fail(text) {
      if (v.isClosed()) return;
      wait.hidden = false;
      wait.className = "vv-wait vv-error";
      wait.innerHTML = `<p>${esc(text)}</p><a class="btn small gold" href="api/${esc(path)}&amp;dl=1">Stáhnout PDF</a>`;
      if (doc) setTimeout(() => { wait.hidden = true; }, 6000);
    }
    start().catch(e => fail(e?.message && !e.name?.includes("Exception") && e.constructor === Error && e.message || "Poukaz se tu nepodařilo zobrazit. Stáhni si ho jako PDF."));
  }

  window.XDvoucher = { open, warm: () => engine().catch(() => {}) };
})();
