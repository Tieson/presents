/* The photo / postcard taken out of the box: a real print that leans, can be turned over (postcard) and
   looked at up close. Everything on the print is sized in em, so one font-size scales the whole object. */
(function () {
  const { esc } = window.XD;
  const { icon, ICONS, clamp } = window.XDviewer;

  /** figure: the .keepsake on the page; photo: { caption, frame, w, h }; greeting: text for a postcard without a caption */
  function open(figure, photo, greeting) {
    const thumb = figure.querySelector("img");
    const card = photo.frame === "postcard";
    const what = card ? "Pohled" : "Fotka";
    const ratio = thumb.naturalWidth ? thumb.naturalWidth / thumb.naturalHeight : photo.w && photo.h ? photo.w / photo.h : 4 / 3;
    const text = photo.caption || (card ? greeting : "");
    let unit = 16, W = 0;                          // font-size and width at zoom 1
    let from = 0;                                  // side showing when a sideways drag began

    const v = window.XDviewer.open({
      className: card ? "is-postcard" : "is-polaroid",
      label: photo.caption ? `${what}: ${photo.caption}` : what,
      hit: ".kv-print",
      lean: true,
      springs: { f: [90, .8] },                    // f = turned over (deg)
      stage: `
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
        </div>`,
      controls: `
        <div class="kv-bar">
          <button type="button" class="kv-btn" data-do="out" aria-label="Oddálit">${icon(ICONS.out)}</button>
          <button type="button" class="kv-btn" data-do="in" aria-label="Přiblížit">${icon(ICONS.in)}</button>
          ${card ? `<button type="button" class="kv-btn kv-turn" data-do="turn" aria-pressed="false">${icon("M4 12a8 8 0 0 1 14-5.3L20 9M20 4v5h-5M20 12a8 8 0 0 1-14 5.3L4 15M4 20v-5h5")}<span>Otočit</span></button>` : ""}
          <a class="kv-btn" href="${esc(thumb.src)}" download="${card ? "pohled" : "fotka"}.jpg" aria-label="Uložit fotku">${icon(ICONS.save)}</a>
        </div>`,

      size() {
        print.style.fontSize = "16px";
        const w = print.offsetWidth, h = print.offsetHeight;
        const roomW = innerWidth - (innerWidth < 600 ? 32 : 120), roomH = innerHeight - (innerHeight < 500 ? 112 : 168);
        unit = 16 * Math.min(roomW / w, roomH / h, 1100 / w);
        W = w * unit / 16;
        return { w: W, h: h * unit / 16 };
      },
      bake(z) { print.style.fontSize = `${unit * z}px`; },
      draw(cur) {
        print.style.transform = `perspective(75em) rotateX(${cur.tx}deg) rotateY(${cur.f + cur.ty}deg)`;
        sheen.style.transform = `translateX(${(cur.ty * 7 + cur.f * 1.2).toFixed(2)}%)`;
        const lean = Math.abs(cur.ty) + Math.abs(cur.tx) + Math.abs(Math.sin(cur.f * Math.PI / 180)) * 12;
        sheen.style.opacity = clamp(lean / 9, 0, 1) * clamp(2 - cur.z, 0, 1);      // only while it leans, never over a close-up
      },
      home() {
        if (!figure.isConnected) return { x: 0, y: innerHeight * .7, z: .4, r: 0 };
        const b = (card ? figure.querySelector(".pc-img") : figure).getBoundingClientRect();
        const roll = parseFloat(getComputedStyle(figure).getPropertyValue("--r1")) || 0;
        return { x: b.left + b.width / 2 - innerWidth / 2, y: b.top + b.height / 2 - innerHeight / 2, z: figure.offsetWidth / W, r: roll };
      },
      /* photo: tap = closer / back. Postcard: tap = turn over, double tap = closer / back. */
      tap(p, second) {
        if (!card) { if (!second) v.zoomToggle(2.5, p); }
        else if (second) v.zoomToggle(2.5, p);
        else if (v.goal.z === 1) v.afterTap(() => turn());
      },
      /* dragging the postcard sideways turns it over */
      grab(dx, dy) {
        if (!card || Math.abs(dx) <= Math.abs(dy)) return null;
        from = v.cur.f;
        return sideways;
      },
      key(e) {
        if (!card || v.goal.z > 1 || !["ArrowLeft", "ArrowRight"].includes(e.key)) return false;
        turn(e.key === "ArrowRight" ? 1 : -1);
        return true;
      },
      onClosing() { v.goal.f = Math.round(v.cur.f / 360) * 360; },
      onFinish() { figure.classList.remove("taken"); }       // visible again first, so the focus can return to it
    });
    if (!v) return;
    const sideways = {
      move(dx) { v.cur.f = v.goal.f = from + dx / Math.min(W, 520) * 180; v.vel.f = 0; },
      end(dx, dy, vx) {
        const by = Math.abs(vx) > .4 ? Math.sign(vx) : Math.abs(dx) > Math.min(W, 520) * .4 ? Math.sign(dx) : 0;
        setFace((Math.round(from / 180) + by) * 180);
      }
    };
    const print = v.$(".kv-print"), sheen = v.$(".kv-sheen"), bTurn = v.$("[data-do=turn]");

    /** a long dedication: smaller handwriting until it fits the back */
    function fitText() {
      const box = v.$(".kv-text"), span = box?.firstElementChild;
      if (!span) return;
      for (let s = 1.25; s > .4; s -= .05) {
        span.style.fontSize = `${s}em`;
        if (span.offsetHeight <= box.clientHeight && span.offsetWidth <= box.clientWidth) break;
      }
    }
    function turn(dir = 1) {
      if (card && !v.isClosed()) setFace((Math.round(v.goal.f / 180) + dir) * 180);
    }
    function setFace(f) {
      v.goal.f = f; v.goal.z = 1;
      const back = Math.abs(Math.round(f / 180)) % 2 === 1;
      bTurn.setAttribute("aria-pressed", back);
      v.$(".kv-front").setAttribute("aria-hidden", back);
      v.$(".kv-back").setAttribute("aria-hidden", !back);
      v.settle();
    }
    bTurn?.addEventListener("click", () => turn());

    v.lift(90, -50);                               // a little life as it is picked up
    fitText();
    figure.classList.add("taken");
  }

  window.XDkeepsake = { open };
})();
