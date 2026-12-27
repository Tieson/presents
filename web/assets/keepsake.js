/* The photo / postcard taken out of the box: it lifts from the page as a real print, can be tilted,
   turned over (postcard), zoomed (pinch, wheel, double tap, buttons), moved, and thrown back to close.

   Everything on the print is sized in em, so one font-size scales the whole object. While moving it is
   scaled by a transform; once it rests, the zoom is "baked" into the font-size to keep it sharp. */
(function () {
  const { esc } = window.XD;
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  const MAX = 5, STEP = 1.6;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const icon = d => `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

  let isOpen = false;

  /** figure: the .keepsake on the page; photo: { caption, frame, w, h }; greeting: text for a postcard without a caption */
  function open(figure, photo, greeting) {
    if (isOpen) return;
    isOpen = true;
    const thumb = figure.querySelector("img");
    const card = photo.frame === "postcard";
    const what = card ? "Pohled" : "Fotka";
    const ratio = thumb.naturalWidth ? thumb.naturalWidth / thumb.naturalHeight : photo.w && photo.h ? photo.w / photo.h : 4 / 3;
    const text = photo.caption || (card ? greeting : "");

    const dlg = document.createElement("dialog");
    dlg.className = `kv ${card ? "is-postcard" : "is-polaroid"}`;
    dlg.setAttribute("aria-label", photo.caption ? `${what}: ${photo.caption}` : what);
    dlg.innerHTML = `
      <div class="kv-veil"></div>
      <div class="kv-stage">
        <div class="kv-move">
          <div class="kv-print" style="--ratio:${ratio}">
            <div class="kv-face kv-front">
              <div class="kv-img"><img src="${esc(thumb.src)}" alt="${esc(photo.caption || what)}" draggable="false"><i class="kv-sheen"></i></div>
              ${card ? "" : `<p class="kv-caption">${esc(text)}</p>`}
            </div>
            ${card ? `<div class="kv-face kv-back" aria-hidden="true">
              <p class="kv-text"><span>${esc(text)}</span></p>
              <div class="kv-address" aria-hidden="true"><span class="pc-stamp">✦</span><i></i><i></i><i></i></div>
            </div>` : ""}
          </div>
        </div>
      </div>
      <button type="button" class="kv-btn kv-close" aria-label="Zavřít">${icon("M6 6l12 12M18 6L6 18")}</button>
      <div class="kv-bar">
        <button type="button" class="kv-btn" data-do="out" aria-label="Oddálit">${icon("M6 12h12")}</button>
        <button type="button" class="kv-btn" data-do="in" aria-label="Přiblížit">${icon("M12 6v12M6 12h12")}</button>
        ${card ? `<button type="button" class="kv-btn kv-turn" data-do="turn" aria-pressed="false">${icon("M4 12a8 8 0 0 1 14-5.3L20 9M20 4v5h-5M20 12a8 8 0 0 1-14 5.3L4 15M4 20v-5h5")}<span>Otočit</span></button>` : ""}
        <a class="kv-btn" href="${esc(thumb.src)}" download="${card ? "pohled" : "fotka"}.jpg" aria-label="Uložit fotku">${icon("M12 5v10M8 11.5l4 4 4-4M6 19h12")}</a>
      </div>`;
    document.body.append(dlg);
    const $ = s => dlg.querySelector(s);
    const stage = $(".kv-stage"), move = $(".kv-move"), print = $(".kv-print"), veil = $(".kv-veil"), sheen = $(".kv-sheen");
    const bIn = $("[data-do=in]"), bOut = $("[data-do=out]"), bTurn = $("[data-do=turn]");

    /* ---------- state: cur springs towards goal ----------
       x, y = centre from the middle of the screen, z = zoom, r = roll, f = turn over (deg), tx, ty = tilt, o = veil */
    const cur = { x: 0, y: 0, z: 1, r: 0, f: 0, tx: 0, ty: 0, o: 0 };
    const goal = { ...cur }, vel = Object.fromEntries(Object.keys(cur).map(k => [k, 0]));
    let unit = 16, baked = 1, W = 0, H = 0;       // print size at zoom 1
    let raf = 0, last = 0, closing = false, finished = false;
    const openedAt = performance.now();

    function fit() {
      print.style.fontSize = "16px";
      const w = print.offsetWidth, h = print.offsetHeight;
      const roomW = innerWidth - (innerWidth < 600 ? 32 : 120), roomH = innerHeight - (innerHeight < 500 ? 112 : 168);
      unit = 16 * Math.min(roomW / w, roomH / h, 1100 / w);
      W = w * unit / 16; H = h * unit / 16;
      bake(1);
    }
    function bake(z) { baked = z; print.style.fontSize = `${unit * z}px`; }
    /** a long dedication: smaller handwriting until it fits the back */
    function fitText() {
      const box = $(".kv-text"), span = box?.firstElementChild;
      if (!span) return;
      for (let s = 1.25; s > .4; s -= .05) {
        span.style.fontSize = `${s}em`;
        if (span.offsetHeight <= box.clientHeight && span.offsetWidth <= box.clientWidth) break;
      }
    }
    /** where the print lies on the page */
    function home() {
      const fig = figure.isConnected ? figure : null;
      if (!fig) return { x: 0, y: innerHeight * .7, z: .4, r: 0 };
      const b = (card ? fig.querySelector(".pc-img") : fig).getBoundingClientRect();
      const roll = parseFloat(getComputedStyle(fig).getPropertyValue("--r1")) || 0;
      return { x: b.left + b.width / 2 - innerWidth / 2, y: b.top + b.height / 2 - innerHeight / 2, z: fig.offsetWidth / W, r: roll };
    }

    function draw() {
      move.style.transform = `translate(-50%,-50%) translate(${cur.x}px,${cur.y}px) rotate(${cur.r}deg) scale(${cur.z / baked})`;
      print.style.transform = `perspective(75em) rotateX(${cur.tx}deg) rotateY(${cur.f + cur.ty}deg)`;
      sheen.style.transform = `translateX(${(cur.ty * 7 + cur.f * 1.2).toFixed(2)}%)`;
      const lean = Math.abs(cur.ty) + Math.abs(cur.tx) + Math.abs(Math.sin(cur.f * Math.PI / 180)) * 12;
      sheen.style.opacity = clamp(lean / 9, 0, 1) * clamp(2 - cur.z, 0, 1);      // only while it leans, never over a close-up
      veil.style.opacity = clamp(cur.o, 0, 1);
    }
    function tick(t) {
      raf = 0;
      let left = Math.min(.05, (t - last) / 1000 || .016), moving = false;
      last = t;
      for (; left > 0; left -= .008) {
        const dt = Math.min(.008, left);
        for (const k in cur) {
          const s = k === "f" ? 90 : 190, d = 2 * Math.sqrt(s) * (k === "f" ? .8 : .92);
          vel[k] += (s * (goal[k] - cur[k]) - d * vel[k]) * dt;
          cur[k] += vel[k] * dt;
        }
      }
      for (const k in cur) {
        const eps = k === "z" || k === "o" ? .002 : .1;
        if (Math.abs(goal[k] - cur[k]) > eps || Math.abs(vel[k]) > eps * 8) moving = true;
        else { cur[k] = goal[k]; vel[k] = 0; }
      }
      if (!moving && !pointers.size) {
        if (closing) { finish(); return; }
        if (cur.z !== baked) bake(cur.z);
      }
      draw();
      if (moving) wake();
    }
    function wake() {
      if (finished) return;
      if (reduce.matches && !pointers.size) {
        Object.assign(cur, goal);
        for (const k in vel) vel[k] = 0;
        if (closing) { finish(); return; }
        bake(cur.z);
      }
      if (!raf) { if (performance.now() - last > 60) last = performance.now(); raf = requestAnimationFrame(tick); }
    }
    const hold = () => { for (const k of ["x", "y", "z"]) { cur[k] = goal[k]; vel[k] = 0; } draw(); };

    function bounds(z) {
      return { x: Math.max(0, (W * z - innerWidth) / 2 + 24), y: Math.max(0, (H * z - innerHeight) / 2 + 80) };
    }
    function settle() {
      goal.z = clamp(goal.z, 1, MAX);
      if (goal.z < 1.02) goal.z = 1;
      const b = goal.z === 1 ? { x: 0, y: 0 } : bounds(goal.z);
      goal.x = clamp(goal.x, -b.x, b.x);
      goal.y = clamp(goal.y, -b.y, b.y);
      goal.o = 1;
      goal.r = 0;
      if (goal.z > 1) goal.tx = goal.ty = 0;
      dlg.classList.toggle("zoomed", goal.z > 1);
      bOut.setAttribute("aria-disabled", goal.z <= 1);
      bIn.setAttribute("aria-disabled", goal.z >= MAX);
      wake();
    }
    /** zoom so that the spot under (px, py) – measured from the middle of the screen – stays put */
    function zoomTo(z, px = 0, py = 0, free = false) {
      const nz = free ? clamp(z, .6, MAX * 1.2) : clamp(z, 1, MAX);
      goal.x = px - (px - goal.x) * nz / goal.z;
      goal.y = py - (py - goal.y) * nz / goal.z;
      goal.z = nz;
    }
    const zoomStep = (z, px, py) => { zoomTo(z, px, py); settle(); };

    function turn(dir = 1) {
      if (!card || closing) return;
      setFace(Math.round(goal.f / 180) * 180 + 180 * dir);
    }
    function setFace(f) {
      goal.f = f; goal.z = 1;
      const back = Math.abs(Math.round(f / 180)) % 2 === 1;
      bTurn.setAttribute("aria-pressed", back);
      $(".kv-front").setAttribute("aria-hidden", back);
      $(".kv-back").setAttribute("aria-hidden", !back);
      settle();
    }

    /* ---------- closing: the print goes back where it was lying ---------- */
    function close() {
      if (closing) return;
      closing = true;
      dlg.classList.add("closing");
      pointers.clear();
      Object.assign(goal, home(), { f: Math.round(cur.f / 360) * 360, tx: 0, ty: 0, o: 0 });
      wake();
      setTimeout(finish, 900);                   // never leave the dialog hanging (e.g. a tab in the background)
    }
    function finish() {
      if (finished) return;
      finished = true;
      cancelAnimationFrame(raf);
      figure.classList.remove("taken");           // visible again first, so the focus can return to it
      if (dlg.open) dlg.close();
      dlg.remove();
      removeEventListener("resize", onResize);
      removeEventListener("popstate", finish);
      isOpen = false;
    }
    dlg.addEventListener("cancel", e => { e.preventDefault(); close(); });
    dlg.addEventListener("close", finish);        // the browser may close it without asking (second Esc)
    const onResize = () => { if (closing) return; fit(); settle(); draw(); };
    addEventListener("resize", onResize);
    addEventListener("popstate", finish);

    /* ---------- fingers and mouse ---------- */
    const pointers = new Map();
    let g = null;             // the running gesture
    let lastTap = null, tapTimer = 0;
    const at = e => ({ x: e.clientX - innerWidth / 2, y: e.clientY - innerHeight / 2 });

    function startGesture() {
      const p = [...pointers.values()];
      Object.assign(goal, { x: cur.x, y: cur.y, z: cur.z });
      if (p.length >= 2) {
        g = { kind: "pinch", d: Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) || 1, mx: (p[0].x + p[1].x) / 2, my: (p[0].y + p[1].y) / 2, z: cur.z, x: cur.x, y: cur.y, moved: true };
      } else if (p.length) {
        g = { kind: cur.z > 1.01 ? "pan" : "free", sx: p[0].x, sy: p[0].y, x: cur.x, y: cur.y, f: cur.f, moved: g?.kind === "pinch", vx: 0, vy: 0, t: performance.now(), lx: p[0].x, ly: p[0].y };
      }
    }
    stage.addEventListener("pointerdown", e => {
      if (closing || e.button > 0 || pointers.size >= 2) return;
      if (!pointers.size) g = null;
      stage.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { ...at(e), onPrint: !!e.target.closest(".kv-print") });
      startGesture();
    });
    stage.addEventListener("pointermove", e => {
      const p = pointers.get(e.pointerId), q = at(e);
      if (!p) {
        // mouse just hovering: the print leans towards it
        if (e.pointerType === "mouse" && !closing && goal.z === 1 && !reduce.matches) {
          goal.ty = clamp(q.x / (innerWidth / 2), -1, 1) * 7;
          goal.tx = clamp(q.y / (innerHeight / 2), -1, 1) * -5;
          wake();
        }
        return;
      }
      p.x = q.x; p.y = q.y;
      if (!g) return;
      if (g.kind === "pinch") {
        const [a, b] = [...pointers.values()];
        const nz = clamp(g.z * Math.hypot(a.x - b.x, a.y - b.y) / g.d, .6, MAX * 1.2);
        goal.x = (a.x + b.x) / 2 - (g.mx - g.x) * nz / g.z;
        goal.y = (a.y + b.y) / 2 - (g.my - g.y) * nz / g.z;
        goal.z = nz;
        hold();
        return;
      }
      const dx = p.x - g.sx, dy = p.y - g.sy, t = performance.now(), dt = Math.max(1, t - g.t);
      if (!g.moved && Math.hypot(dx, dy) < 8) return;
      if (!g.moved) {
        g.moved = true;
        clearTimeout(tapTimer); lastTap = null;
        if (g.kind === "free" && card && Math.abs(dx) > Math.abs(dy)) g.kind = "turn";
      }
      g.vx = g.vx * .6 + (p.x - g.lx) / dt * .4; g.vy = g.vy * .6 + (p.y - g.ly) / dt * .4;
      g.t = t; g.lx = p.x; g.ly = p.y;
      if (g.kind === "turn") {
        cur.f = goal.f = g.f + dx / Math.min(W, 520) * 180; vel.f = 0;
        draw();
        return;
      }
      goal.x = g.x + dx; goal.y = g.y + dy;
      if (g.kind === "free") {
        cur.r = goal.r = clamp(dx / 40, -8, 8);
        cur.o = goal.o = 1 - Math.min(.6, Math.hypot(dx, dy) / 500);
      }
      hold();
    });
    function up(e, cancelled) {
      const p = pointers.get(e.pointerId);
      if (!p) return;
      pointers.delete(e.pointerId);
      if (pointers.size) { startGesture(); return; }
      const was = g; g = null;
      if (closing || !was) return;
      if (cancelled) { if (was.kind === "turn") setFace(Math.round(was.f / 180) * 180); else settle(); return; }
      if (!was.moved) { settle(); tap(p); return; }
      if (performance.now() - was.t > 80) was.vx = was.vy = 0;       // stopped before letting go
      if (was.kind === "turn") {
        const from = Math.round(was.f / 180), d = p.x - was.sx, flick = Math.abs(was.vx) > .4 ? Math.sign(was.vx) : 0;
        const by = flick || (Math.abs(d) > Math.min(W, 520) * .4 ? Math.sign(d) : 0);
        setFace((from + by) * 180);
        return;
      }
      if (was.kind === "free") {
        const dist = Math.hypot(cur.x, cur.y), speed = Math.hypot(was.vx, was.vy);
        if (dist > 130 || (speed > .7 && dist > 30)) { close(); return; }
      }
      if (was.kind === "pan") { goal.x += was.vx * 160; goal.y += was.vy * 160; }
      settle();
    }
    stage.addEventListener("pointerup", e => up(e, false));
    stage.addEventListener("pointercancel", e => up(e, true));

    /* photo: tap = closer / back. Postcard: tap = turn over, double tap = closer / back. Beside the print = close. */
    function tap(p) {
      const t = performance.now();
      if (t - openedAt < 400) return;                              // second half of a double click on the page
      if (!p.onPrint) { close(); return; }
      const second = lastTap && t - lastTap.t < 300 && Math.hypot(p.x - lastTap.x, p.y - lastTap.y) < 40;
      const zoom = () => zoomStep(goal.z > 1 ? 1 : 2.5, p.x, p.y);
      if (!card) { if (!second) { lastTap = { ...p, t }; zoom(); } else lastTap = null; return; }
      clearTimeout(tapTimer);
      if (second) { lastTap = null; zoom(); return; }
      lastTap = { ...p, t };
      if (goal.z === 1) tapTimer = setTimeout(() => turn(), 300);
    }

    dlg.addEventListener("wheel", e => {
      e.preventDefault();
      if (closing || pointers.size) return;
      const px = e.deltaY * (e.deltaMode === 1 ? 30 : e.deltaMode === 2 ? 400 : 1);
      const q = at(e);
      zoomStep(goal.z * Math.exp(-clamp(px, -150, 150) * (e.ctrlKey ? .01 : .0022)), q.x, q.y);
    }, { passive: false });

    /* ---------- buttons and keyboard ---------- */
    $(".kv-close").addEventListener("click", close);
    bIn.addEventListener("click", () => zoomStep(goal.z * STEP));
    bOut.addEventListener("click", () => zoomStep(goal.z / STEP));
    bTurn?.addEventListener("click", () => turn());
    dlg.addEventListener("keydown", e => {
      if (closing || e.ctrlKey || e.metaKey || e.altKey) return;
      const pan = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
      if (e.key === "+" || e.key === "=") zoomStep(goal.z * STEP);
      else if (e.key === "-") zoomStep(goal.z / STEP);
      else if (e.key === "0") zoomStep(1);
      else if (pan && goal.z > 1) { goal.x += pan[0] * 90; goal.y += pan[1] * 90; settle(); }
      else if (pan && pan[0]) turn(-pan[0]);
      else if (!pan) return;
      e.preventDefault();
    });

    /* ---------- lift it out ---------- */
    dlg.showModal();
    fit();
    fitText();
    Object.assign(cur, home());
    figure.classList.add("taken");
    settle();
    if (!reduce.matches) { vel.ty = 90; vel.tx = -50; }               // a little life as it is picked up
    draw();
  }

  window.XDkeepsake = { open };
})();
