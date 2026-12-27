/* Looking at things up close: the full-screen layer shared by the photo / postcard (keepsake.js) and the
   voucher (voucher.js). It lifts the thing from its place on the page, moves it with springs, handles
   zooming (pinch, wheel, buttons, keyboard), moving, throwing it away to close, and puts it back.

   While moving, the thing is scaled by a transform; once it rests, the zoom is "baked" into its real size
   (o.bake) so it stays sharp. */
(function () {
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  const STEP = 1.6;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const icon = d => `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  const ICONS = { close: "M6 6l12 12M18 6L6 18", out: "M6 12h12", in: "M12 6v12M6 12h12", save: "M12 5v10M8 11.5l4 4 4-4M6 19h12" };

  let isOpen = false;

  /** o: { className, label, stage, controls   – markup; .kv-move inside the stage is what moves
           hit                               – selector of the thing itself (a tap beside it closes)
           max, springs: { key: [stiffness, damping, tolerance] }   – extra animated values
           size(), bake(zoom), draw(cur)     – its size at zoom 1; make it that big for real; paint the extra values
           home()                            – { x, y, z, r } where it lies on the page
           tap(p, second), beside()          – a tap on it; a tap beside it (true = handled, don't close)
           grab(dx, dy), spread()            – take over a one-finger drag / two fingers: { move, end } or null
           fixed()                           – true = it can't be zoomed now
           wheel(e), key(e), skip(e), lean, pinchAway, onRest(zoom), onClosing(), onFinish() } */
  function open(o) {
    if (isOpen) return null;
    isOpen = true;
    const MAX = o.max || 5;
    const dlg = document.createElement("dialog");
    dlg.className = `kv ${o.className}`;
    dlg.setAttribute("aria-label", o.label);
    dlg.innerHTML = `
      <div class="kv-veil"></div>
      <div class="kv-stage">${o.stage}</div>
      <button type="button" class="kv-btn kv-close" aria-label="Zavřít" title="Zavřít">${icon(ICONS.close)}</button>
      ${o.controls}`;
    document.body.append(dlg);
    const $ = s => dlg.querySelector(s);
    const stage = $(".kv-stage"), move = $(".kv-move"), veil = $(".kv-veil");
    const bIn = $("[data-do=in]"), bOut = $("[data-do=out]");

    /* ---------- state: cur springs towards goal ----------
       x, y = centre from the middle of the screen, z = zoom, r = roll, tx, ty = tilt, o = veil */
    const cur = { x: 0, y: 0, z: 1, r: 0, tx: 0, ty: 0, o: 0 };
    for (const k in o.springs) cur[k] = 0;
    const goal = { ...cur }, vel = Object.fromEntries(Object.keys(cur).map(k => [k, 0]));
    const TINY = { z: .002, o: .002 };
    let baked = 1, W = 0, H = 0;
    let raf = 0, last = 0, ready = false, closing = false, finished = false;
    const openedAt = performance.now();

    function bake(z) { baked = z; o.bake(z); }
    function resize() { ({ w: W, h: H } = o.size()); }

    function draw() {
      move.style.transform = `translate(-50%,-50%) translate(${cur.x}px,${cur.y}px) rotate(${cur.r}deg) scale(${cur.z / baked})`;
      veil.style.opacity = clamp(cur.o, 0, 1);
      o.draw(cur, baked, closing);
    }
    function tick(t) {
      raf = 0;
      let left = Math.min(.05, (t - last) / 1000 || .016), moving = false;
      last = t;
      for (; left > 0; left -= .008) {
        const dt = Math.min(.008, left);
        for (const k in cur) {
          const [s, f] = o.springs?.[k] || [190, .92], d = 2 * Math.sqrt(s) * f;
          vel[k] += (s * (goal[k] - cur[k]) - d * vel[k]) * dt;
          cur[k] += vel[k] * dt;
        }
      }
      for (const k in cur) {
        const eps = TINY[k] || o.springs?.[k]?.[2] || .1;
        if (Math.abs(goal[k] - cur[k]) > eps || Math.abs(vel[k]) > eps * 8) moving = true;
        else { cur[k] = goal[k]; vel[k] = 0; }
      }
      if (!moving && !pointers.size) rest();
      if (finished) return;
      draw();
      if (moving) wake();
    }
    function rest() {
      if (closing) { finish(); return; }
      if (!ready) return;
      if (cur.z !== baked) bake(cur.z);
      o.onRest?.(cur.z);
    }
    function wake() {
      if (finished) return;
      if (reduce.matches && !pointers.size) {
        Object.assign(cur, goal);
        for (const k in vel) vel[k] = 0;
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
    function zoomStep(z, px = 0, py = 0) {
      if (!ready || closing || o.fixed?.()) return;
      const nz = clamp(z, 1, MAX);
      goal.x = px - (px - goal.x) * nz / goal.z;
      goal.y = py - (py - goal.y) * nz / goal.z;
      goal.z = nz;
      settle();
    }

    /* ---------- closing: the thing goes back where it was lying ---------- */
    function close() {
      if (closing) return;
      closing = true;
      dlg.classList.add("closing");
      pointers.clear();
      clearTimeout(tapTimer);
      Object.assign(goal, ready ? o.home() : {}, { tx: 0, ty: 0, o: 0 });
      o.onClosing?.();
      wake();
      setTimeout(finish, 900);                   // never leave the dialog hanging (e.g. a tab in the background)
    }
    function finish() {
      if (finished) return;
      finished = true;
      cancelAnimationFrame(raf);
      clearTimeout(tapTimer);
      o.onFinish?.();
      if (dlg.open) dlg.close();
      dlg.remove();
      removeEventListener("resize", onResize);
      removeEventListener("popstate", finish);
      isOpen = false;
    }
    dlg.addEventListener("cancel", e => { e.preventDefault(); close(); });
    dlg.addEventListener("close", finish);        // the browser may close it without asking (second Esc)
    const refit = () => { if (closing || !ready) return; resize(); bake(baked); settle(); draw(); };
    const onResize = () => refit();
    addEventListener("resize", onResize);
    addEventListener("popstate", finish);

    /* ---------- fingers and mouse ---------- */
    const pointers = new Map();
    let g = null;             // the running gesture
    let lastTap = null, tapTimer = 0;
    const at = e => ({ x: e.clientX - innerWidth / 2, y: e.clientY - innerHeight / 2 });

    function startGesture() {
      const p = [...pointers.values()];
      if (p.length >= 2) g?.h?.end(0, 0, 0, 0);
      Object.assign(goal, { x: cur.x, y: cur.y, z: cur.z });
      const own = p.length >= 2 && o.spread?.();
      if (own) {
        g = { kind: "own", two: true, h: own, d: Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) || 1, moved: true };
      } else if (p.length >= 2) {
        g = { kind: "pinch", d: Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) || 1, mx: (p[0].x + p[1].x) / 2, my: (p[0].y + p[1].y) / 2, z: cur.z, x: cur.x, y: cur.y, moved: true };
      } else if (p.length) {
        g = { kind: cur.z > 1.01 ? "pan" : "free", sx: p[0].x, sy: p[0].y, x: cur.x, y: cur.y, moved: g?.kind === "pinch", vx: 0, vy: 0, t: performance.now(), lx: p[0].x, ly: p[0].y };
      }
    }
    stage.addEventListener("pointerdown", e => {
      if (closing || !ready || e.button > 0 || pointers.size >= 2 || o.skip?.(e)) return;
      if (!pointers.size) g = null;
      stage.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { ...at(e), target: e.target });
      startGesture();
    });
    stage.addEventListener("pointermove", e => {
      const p = pointers.get(e.pointerId), q = at(e);
      if (!p) {
        // mouse just hovering: the print leans towards it
        if ((o.lean === true || o.lean?.()) && e.pointerType === "mouse" && !closing && goal.z === 1 && !reduce.matches) {
          goal.ty = clamp(q.x / (innerWidth / 2), -1, 1) * 7;
          goal.tx = clamp(q.y / (innerHeight / 2), -1, 1) * -5;
          wake();
        }
        return;
      }
      p.x = q.x; p.y = q.y;
      if (!g || g.kind === "none") return;
      if (g.two) {
        const [a, b] = [...pointers.values()];
        g.h.move(Math.hypot(a.x - b.x, a.y - b.y) / g.d - 1);
        draw();
        return;
      }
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
        if (getSelection()?.isCollapsed === false && dlg.contains(getSelection().anchorNode)) { g.kind = "none"; return; }   // a long press selected text: the finger extends it
        const h = g.kind === "free" && o.grab?.(dx, dy);
        if (h) { g.kind = "own"; g.h = h; }
      }
      g.vx = g.vx * .6 + (p.x - g.lx) / dt * .4; g.vy = g.vy * .6 + (p.y - g.ly) / dt * .4;
      g.t = t; g.lx = p.x; g.ly = p.y;
      if (g.kind === "own") { g.h.move(dx, dy); draw(); return; }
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
      if (pointers.size) {
        if (g?.two) { g.h.end(0, 0, 0, 0); g = { kind: "none" }; settle(); return; }
        if (g?.kind === "pinch" && o.pinchAway && cur.z < .8 && !closing) { close(); return; }
        startGesture();
        return;
      }
      const was = g; g = null;
      if (closing || !was) return;
      if (was.kind === "none") { settle(); return; }
      if (cancelled) { was.h?.end(0, 0, 0, 0); settle(); return; }
      if (!was.moved) { settle(); tap(p); return; }
      if (performance.now() - was.t > 80) was.vx = was.vy = 0;       // stopped before letting go
      if (was.kind === "own") { was.h.end(p.x - was.sx, p.y - was.sy, was.vx, was.vy); settle(); return; }
      if (was.kind === "free") {
        const dist = Math.hypot(cur.x, cur.y), speed = Math.hypot(was.vx, was.vy);
        if (dist > 130 || (speed > .7 && dist > 30)) { close(); return; }
      }
      if (was.kind === "pan") { goal.x += was.vx * 160; goal.y += was.vy * 160; }
      settle();
    }
    stage.addEventListener("pointerup", e => up(e, false));
    stage.addEventListener("pointercancel", e => up(e, true));

    function tap(p) {
      const t = performance.now();
      if (t - openedAt < 400) return;                              // second half of a double click on the page
      if (!p.target.closest(o.hit)) { if (!o.beside?.()) close(); return; }
      clearTimeout(tapTimer);
      const second = !!lastTap && t - lastTap.t < 300 && Math.hypot(p.x - lastTap.x, p.y - lastTap.y) < 40;
      lastTap = second ? null : { x: p.x, y: p.y, t };
      o.tap(p, second);
    }

    dlg.addEventListener("wheel", e => {
      e.preventDefault();
      if (closing || !ready || pointers.size) return;
      const unit = e.deltaMode === 1 ? 30 : e.deltaMode === 2 ? 400 : 1;
      if (o.wheel?.(e, e.deltaX * unit, e.deltaY * unit)) return;
      const q = at(e);
      zoomStep(goal.z * Math.exp(-clamp(e.deltaY * unit, -150, 150) * (e.ctrlKey ? .01 : .0022)), q.x, q.y);
    }, { passive: false });

    /* ---------- buttons and keyboard ---------- */
    $(".kv-close").addEventListener("click", close);
    bIn.addEventListener("click", () => zoomStep(goal.z * STEP));
    bOut.addEventListener("click", () => zoomStep(goal.z / STEP));
    dlg.addEventListener("keydown", e => {
      if (closing) return;
      if (o.key?.(e)) { e.preventDefault(); return; }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const pan = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
      if (e.key === "+" || e.key === "=") zoomStep(goal.z * STEP);
      else if (e.key === "-") zoomStep(goal.z / STEP);
      else if (e.key === "0") zoomStep(1);
      else if (pan) panBy(pan[0] * 90, pan[1] * 90);
      else return;
      e.preventDefault();
    });
    function panBy(dx, dy) {
      if (!ready || goal.z === 1) return;
      goal.x += dx; goal.y += dy;
      settle();
    }

    /* ---------- lift it out ---------- */
    dlg.showModal();
    goal.o = 1;
    wake();
    const ctl = {
      dlg, $, cur, goal, vel, settle, refit, close, zoomStep, panBy,
      zoomToggle: (z, p) => zoomStep(goal.z > 1 ? 1 : z, p.x, p.y),
      /** what a single tap does, unless a second one follows */
      afterTap(fn) { tapTimer = setTimeout(fn, 300); },
      isClosed: () => closing || finished,
      /** the thing is there and its size is known: lift it from its place */
      lift(vx = 0, vy = 0) {
        if (closing || finished) return;
        ready = true;
        resize();
        bake(1);
        Object.assign(cur, o.home());
        settle();
        if (!reduce.matches) { vel.ty = vx; vel.tx = vy; }
        draw();
      }
    };
    return ctl;
  }

  window.XDviewer = { open, icon, ICONS, clamp };
})();
