/* PrintSetu Image Studio — client-side photo enhancement, document straighten,
   4-corner ID card detection, edge refinement, touch crop modal, and PDF preparation.
   All processing runs privately in the user's browser. */
(function () {
  "use strict";

  const MAXPX = 2600;
  const PAPER_MM = {
    A4: [210, 297],
    A3: [297, 420],
    A5: [148, 210],
    LEGAL: [216, 356],
    LETTER: [216, 279],
    "4X6": [102, 152],
  };

  function dimsOf(b) {
    return [b.naturalWidth || b.width, b.naturalHeight || b.height];
  }

  function toBlob(cv, q = 0.93) {
    return new Promise((res, rej) => {
      cv.toBlob((b) => (b ? res(b) : rej(new Error("Could not encode image."))), "image/jpeg", q);
    });
  }

  async function loadBitmap(f) {
    try {
      return await createImageBitmap(f, { imageOrientation: "from-image" });
    } catch (_) {
      return await new Promise((res, rej) => {
        const u = URL.createObjectURL(f);
        const i = new Image();
        i.onload = () => res(i);
        i.onerror = () => rej(new Error("Could not open image file."));
        i.src = u;
      });
    }
  }

  function toCanvas(b, crop) {
    const [W, H] = dimsOf(b);
    const c = crop || { x: 0, y: 0, w: W, h: H };
    const k = Math.min(1, MAXPX / Math.max(c.w, c.h));
    const cv = document.createElement("canvas");
    cv.width = Math.max(1, Math.round(c.w * k));
    cv.height = Math.max(1, Math.round(c.h * k));
    const x = cv.getContext("2d", { willReadFrequently: true });
    x.fillStyle = "#fff";
    x.fillRect(0, 0, cv.width, cv.height);
    x.drawImage(b, c.x, c.y, c.w, c.h, 0, 0, cv.width, cv.height);
    return cv;
  }

  function blurPlane(p, w, h, r) {
    const t = new Float32Array(w * h);
    const o = new Float32Array(w * h);
    const d = 2 * r + 1;
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let s = 0;
      for (let i = -r; i <= r; i++) s += p[row + Math.min(w - 1, Math.max(0, i))];
      for (let x = 0; x < w; x++) {
        t[row + x] = s / d;
        s += p[row + Math.min(w - 1, x + r + 1)] - p[row + Math.max(0, x - r)];
      }
    }
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let i = -r; i <= r; i++) s += t[Math.min(h - 1, Math.max(0, i)) * w + x];
      for (let y = 0; y < h; y++) {
        o[y * w + x] = s / d;
        s += t[Math.min(h - 1, y + r + 1) * w + x] - t[Math.max(0, y - r) * w + x];
      }
    }
    return o;
  }

  function enhanceAuto(cv) {
    const w = cv.width, h = cv.height;
    const x = cv.getContext("2d", { willReadFrequently: true });
    const im = x.getImageData(0, 0, w, h);
    const d = im.data, n = w * h, hist = new Uint32Array(256);
    let tot = 0;
    for (let i = 0; i < n; i += 3) {
      const j = i * 4;
      hist[(d[j] * 0.299 + d[j + 1] * 0.587 + d[j + 2] * 0.114) | 0]++;
      tot++;
    }
    let acc = 0, lo = 0, hi = 255;
    for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= tot * 0.01) { lo = v; break; } }
    acc = 0;
    for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc >= tot * 0.005) { hi = v; break; } }
    if (hi - lo < 48) lo = Math.max(0, hi - 48);
    const sc = 255 / Math.max(1, hi - lo);
    let sum = 0;
    for (let v = 0; v < 256; v++) sum += Math.min(255, Math.max(0, (v - lo) * sc)) * hist[v];
    const mean = Math.min(0.99, Math.max(0.03, sum / tot / 255));
    const gamma = mean < 0.5 ? Math.max(0.42, Math.log(0.5) / Math.log(mean)) : 1;
    const lut = new Uint8ClampedArray(256);
    for (let v = 0; v < 256; v++) lut[v] = 255 * Math.pow(Math.min(1, Math.max(0, (v - lo) * sc / 255)), gamma);
    for (let i = 0; i < n; i++) {
      const j = i * 4;
      d[j] = lut[d[j]]; d[j + 1] = lut[d[j + 1]]; d[j + 2] = lut[d[j + 2]];
    }
    const pl = new Float32Array(n);
    for (let c = 0; c < 3; c++) {
      for (let i = 0; i < n; i++) pl[i] = d[i * 4 + c];
      const bl = blurPlane(pl, w, h, 2);
      for (let i = 0; i < n; i++) {
        const v = pl[i] + 0.8 * (pl[i] - bl[i]);
        d[i * 4 + c] = v < 0 ? 0 : v > 255 ? 255 : v;
      }
    }
    x.putImageData(im, 0, 0);
    return cv;
  }

  function enhanceDoc(cv) {
    const w = cv.width, h = cv.height;
    const x = cv.getContext("2d", { willReadFrequently: true });
    const im = x.getImageData(0, 0, w, h);
    const d = im.data;
    const S = 6;
    const sw = Math.max(8, Math.ceil(w / S));
    const sh = Math.max(8, Math.ceil(h / S));
    const sm = document.createElement("canvas");
    sm.width = sw; sm.height = sh;
    const sx = sm.getContext("2d", { willReadFrequently: true });
    sx.drawImage(cv, 0, 0, sw, sh);
    const sd = sx.getImageData(0, 0, sw, sh).data;
    const g = new Float32Array(sw * sh);
    for (let i = 0; i < sw * sh; i++) g[i] = sd[i * 4] * 0.299 + sd[i * 4 + 1] * 0.587 + sd[i * 4 + 2] * 0.114;
    const rd = Math.max(2, Math.round(Math.max(sw, sh) / 40));
    const t = new Float32Array(sw * sh);
    const m = new Float32Array(sw * sh);
    for (let y = 0; y < sh; y++) {
      for (let xx = 0; xx < sw; xx++) {
        let v = 0;
        for (let k = -rd; k <= rd; k++) {
          const q = g[y * sw + Math.min(sw - 1, Math.max(0, xx + k))];
          if (q > v) v = q;
        }
        t[y * sw + xx] = v;
      }
    }
    for (let y = 0; y < sh; y++) {
      for (let xx = 0; xx < sw; xx++) {
        let v = 0;
        for (let k = -rd; k <= rd; k++) {
          const q = t[Math.min(sh - 1, Math.max(0, y + k)) * sw + xx];
          if (q > v) v = q;
        }
        m[y * sw + xx] = v;
      }
    }
    let bg = blurPlane(m, sw, sh, Math.max(2, Math.round(Math.max(sw, sh) / 18)));
    bg = blurPlane(bg, sw, sh, Math.max(2, Math.round(Math.max(sw, sh) / 30)));
    for (let y = 0; y < h; y++) {
      const fy = Math.min(sh - 1.001, Math.max(0, (y + 0.5) / S - 0.5));
      const y0 = fy | 0, wy = fy - y0;
      for (let xx = 0; xx < w; xx++) {
        const fx = Math.min(sw - 1.001, Math.max(0, (xx + 0.5) / S - 0.5));
        const x0 = fx | 0, wx = fx - x0, b0 = y0 * sw + x0;
        const b = (bg[b0] * (1 - wx) + bg[b0 + 1] * wx) * (1 - wy) + (bg[b0 + sw] * (1 - wx) + bg[b0 + sw + 1] * wx) * wy;
        const j = (y * w + xx) * 4;
        const gr = d[j] * 0.299 + d[j + 1] * 0.587 + d[j + 2] * 0.114;
        let v = (gr / Math.max(24, b) - 0.52) / 0.42;
        v = v < 0 ? 0 : v > 1 ? 1 : v;
        v = v * v * (3 - 2 * v);
        d[j] = d[j + 1] = d[j + 2] = v * 255;
      }
    }
    x.putImageData(im, 0, 0);
    return cv;
  }

  const ENHANCERS = { auto: enhanceAuto, doc: enhanceDoc };

  /* ---------- touch / pointer crop + 4-corner perspective straighten modal ---------- */
  function cropDialog(bmp, init, lockRatio, opts = {}) {
    return new Promise((resolve) => {
      const [W, H] = dimsOf(bmp);
      const isCardMode = !!lockRatio;
      const allowQuad = opts.allowQuad !== false && isCardMode;
      const startQuad = Array.isArray(init?.quad) && init.quad.length === 4 ? init.quad : null;
      let mode = startQuad ? "quad" : "rect"; // "rect" | "quad"
      let orientation = opts.orientation === "portrait" ? "portrait" : "landscape"; // "landscape" | "portrait" | "free"
      if (init && !startQuad && init.h > init.w * 1.05) orientation = "portrait";

      const ov = document.createElement("div");
      ov.id = "psCropModal";
      ov.innerHTML =
        '<div class="cbox" style="width:min(100%,620px)">' +
        '<div style="color:#e2e8f0;font-size:13px;font-weight:600;text-align:center" id="psCropHint">Drag corners to crop. Drag inside to move.</div>' +
        '<div class="crow" style="margin-bottom:2px">' +
        `<button type="button" data-a="land" class="${orientation === "landscape" && mode === "rect" ? "pri" : ""}">▬ Landscape</button>` +
        `<button type="button" data-a="port" class="${orientation === "portrait" && mode === "rect" ? "pri" : ""}">▮ Portrait</button>` +
        '<button type="button" data-a="free">⬚ Free</button>' +
        (allowQuad ? `<button type="button" data-a="quad" class="${mode === "quad" ? "pri" : ""}">◇ 4-Corner</button>` : "") +
        (isCardMode ? '<button type="button" data-a="auto">✨ Auto</button>' : "") +
        "</div>" +
        "<canvas></canvas>" +
        '<div class="crow">' +
        '<button type="button" data-a="full">Full Photo</button>' +
        '<button type="button" data-a="cancel">Cancel</button>' +
        '<button type="button" data-a="ok" class="pri">✔ Apply Crop</button>' +
        "</div></div>";
      document.body.append(ov);

      const cv = ov.querySelector("canvas");
      const ctx = cv.getContext("2d");
      const hint = ov.querySelector("#psCropHint");
      const k = Math.min(Math.min(innerWidth - 24, 580) / W, Math.max(220, innerHeight * 0.56) / H);
      cv.width = Math.max(80, Math.round(W * k));
      cv.height = Math.max(80, Math.round(H * k));

      const CARD_RATIO = 85.6 / 54; // 1.5852 CR80
      let ratio = orientation === "portrait" ? 1 / CARD_RATIO : CARD_RATIO;
      let locked = isCardMode;
      let r = init && !startQuad && typeof init.w === "number"
        ? { x: init.x * k, y: init.y * k, w: init.w * k, h: init.h * k }
        : null;
      let quad = startQuad
        ? startQuad.map(([px, py]) => [px * k, py * k])
        : [[cv.width * 0.1, cv.height * 0.15], [cv.width * 0.9, cv.height * 0.15], [cv.width * 0.9, cv.height * 0.85], [cv.width * 0.1, cv.height * 0.85]];

      const syncModeBtns = () => {
        ov.querySelectorAll("[data-a='land'],[data-a='port'],[data-a='free'],[data-a='quad']").forEach((b) => b.classList.remove("pri"));
        if (mode === "quad") {
          ov.querySelector("[data-a='quad']")?.classList.add("pri");
          hint.textContent = "Drag the 4 green corners onto the exact card corners to straighten perspective.";
        } else {
          const activeKey = !locked ? "free" : orientation === "portrait" ? "port" : "land";
          ov.querySelector(`[data-a='${activeKey}']`)?.classList.add("pri");
          hint.textContent = locked
            ? `CR80 ${orientation === "portrait" ? "Portrait (54×85.6 mm)" : "Landscape (85.6×54 mm)"} — drag corners or inside to move.`
            : "Free crop — drag any corner to crop, or drag inside to move.";
        }
      };

      const fitRatio = () => {
        const cx = r ? r.x + r.w / 2 : cv.width / 2;
        const cy = r ? r.y + r.h / 2 : cv.height / 2;
        const w = Math.min(cv.width * 0.88, cv.height * 0.88 * ratio);
        const h = w / ratio;
        r = { x: Math.max(0, Math.min(cv.width - w, cx - w / 2)), y: Math.max(0, Math.min(cv.height - h, cy - h / 2)), w, h };
      };
      const rectToQuad = () => {
        quad = [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]];
      };
      const quadToRect = () => {
        const xs = quad.map((p) => p[0]), ys = quad.map((p) => p[1]);
        const x = Math.max(0, Math.min(...xs)), y = Math.max(0, Math.min(...ys));
        const x2 = Math.min(cv.width, Math.max(...xs)), y2 = Math.min(cv.height, Math.max(...ys));
        r = { x, y, w: Math.max(30, x2 - x), h: Math.max(30, y2 - y) };
      };
      if (!r) {
        if (locked) fitRatio();
        else r = { x: cv.width * 0.08, y: cv.height * 0.08, w: cv.width * 0.84, h: cv.height * 0.84 };
      }
      if (!startQuad) rectToQuad();

      const HS = 14;
      const drawHandle = (px, py) => {
        ctx.beginPath();
        ctx.arc(px, py, HS, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(16,185,129,0.92)";
        ctx.fill();
        ctx.strokeStyle = "#fff";
        ctx.lineWidth = 2.5;
        ctx.stroke();
        // Crisp center crosshair
        ctx.beginPath();
        ctx.moveTo(px - 5, py); ctx.lineTo(px + 5, py);
        ctx.moveTo(px, py - 5); ctx.lineTo(px, py + 5);
        ctx.strokeStyle = "#fff";
        ctx.lineWidth = 1.5;
        ctx.stroke();
      };

      const draw = () => {
        ctx.clearRect(0, 0, cv.width, cv.height);
        ctx.drawImage(bmp, 0, 0, cv.width, cv.height);
        if (mode === "quad") {
          ctx.save();
          ctx.fillStyle = "rgba(2,20,42,.58)";
          ctx.beginPath();
          ctx.rect(0, 0, cv.width, cv.height);
          ctx.moveTo(quad[0][0], quad[0][1]);
          ctx.lineTo(quad[1][0], quad[1][1]);
          ctx.lineTo(quad[2][0], quad[2][1]);
          ctx.lineTo(quad[3][0], quad[3][1]);
          ctx.closePath();
          ctx.fill("evenodd");
          ctx.strokeStyle = "#34d399";
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.moveTo(quad[0][0], quad[0][1]);
          for (let i = 1; i < 4; i++) ctx.lineTo(quad[i][0], quad[i][1]);
          ctx.closePath();
          ctx.stroke();
          // Faint alignment diagonals / thirds
          ctx.strokeStyle = "rgba(255,255,255,.35)";
          ctx.lineWidth = 1;
          for (const t of [1 / 3, 2 / 3]) {
            const ax = quad[0][0] + (quad[1][0] - quad[0][0]) * t, ay = quad[0][1] + (quad[1][1] - quad[0][1]) * t;
            const bx = quad[3][0] + (quad[2][0] - quad[3][0]) * t, by = quad[3][1] + (quad[2][1] - quad[3][1]) * t;
            ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
            const cx2 = quad[0][0] + (quad[3][0] - quad[0][0]) * t, cy2 = quad[0][1] + (quad[3][1] - quad[0][1]) * t;
            const dx2 = quad[1][0] + (quad[2][0] - quad[1][0]) * t, dy2 = quad[1][1] + (quad[2][1] - quad[1][1]) * t;
            ctx.beginPath(); ctx.moveTo(cx2, cy2); ctx.lineTo(dx2, dy2); ctx.stroke();
          }
          ctx.restore();
          quad.forEach(([px, py]) => drawHandle(px, py));
        } else {
          ctx.fillStyle = "rgba(2,20,42,.58)";
          ctx.fillRect(0, 0, cv.width, r.y);
          ctx.fillRect(0, r.y + r.h, cv.width, cv.height - r.y - r.h);
          ctx.fillRect(0, r.y, r.x, r.h);
          ctx.fillRect(r.x + r.w, r.y, cv.width - r.x - r.w, r.h);
          // Rule of thirds grid
          ctx.strokeStyle = "rgba(255,255,255,.38)";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(r.x + r.w / 3, r.y); ctx.lineTo(r.x + r.w / 3, r.y + r.h);
          ctx.moveTo(r.x + (r.w * 2) / 3, r.y); ctx.lineTo(r.x + (r.w * 2) / 3, r.y + r.h);
          ctx.moveTo(r.x, r.y + r.h / 3); ctx.lineTo(r.x + r.w, r.y + r.h / 3);
          ctx.moveTo(r.x, r.y + (r.h * 2) / 3); ctx.lineTo(r.x + r.w, r.y + (r.h * 2) / 3);
          ctx.stroke();
          ctx.strokeStyle = "#fff";
          ctx.lineWidth = 2.2;
          ctx.strokeRect(r.x, r.y, r.w, r.h);
          for (const [px, py] of [[r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h]]) {
            drawHandle(px, py);
          }
        }
      };

      const pt = (e) => {
        const b = cv.getBoundingClientRect();
        return { x: (e.clientX - b.left) * cv.width / b.width, y: (e.clientY - b.top) * cv.height / b.height };
      };

      cv.style.touchAction = "none";
      cv.style.userSelect = "none";
      let drag = null, activePointer = null;

      const startDrag = (e) => {
        if (e.pointerType === "mouse" && e.button !== 0) return;
        const p = pt(e);
        if (mode === "quad") {
          let hit = -1, bd = HS * 2.6;
          quad.forEach(([qx, qy], i) => {
            const dd = Math.hypot(p.x - qx, p.y - qy);
            if (dd < bd) { bd = dd; hit = i; }
          });
          if (hit >= 0) drag = { t: "q", i: hit };
        } else {
          const cs = { tl: [r.x, r.y], tr: [r.x + r.w, r.y], bl: [r.x, r.y + r.h], br: [r.x + r.w, r.y + r.h] };
          let hit = null, bd = HS * 2.4;
          for (const q in cs) {
            const dd = Math.hypot(p.x - cs[q][0], p.y - cs[q][1]);
            if (dd < bd) { bd = dd; hit = q; }
          }
          if (hit) {
            const opp = { tl: "br", tr: "bl", bl: "tr", br: "tl" }[hit];
            drag = { t: "c", ax: cs[opp][0], ay: cs[opp][1] };
          } else if (p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h) {
            drag = { t: "m", dx: p.x - r.x, dy: p.y - r.y };
          }
        }
        if (drag) {
          activePointer = e.pointerId;
          try { cv.setPointerCapture(e.pointerId); } catch (_) {}
          e.preventDefault();
        }
      };

      const moveDrag = (e) => {
        if (!drag || e.pointerId !== activePointer) return;
        e.preventDefault();
        const p = pt(e);
        if (drag.t === "q") {
          quad[drag.i] = [Math.max(0, Math.min(cv.width, p.x)), Math.max(0, Math.min(cv.height, p.y))];
        } else if (drag.t === "m") {
          r.x = Math.max(0, Math.min(cv.width - r.w, p.x - drag.dx));
          r.y = Math.max(0, Math.min(cv.height - r.h, p.y - drag.dy));
        } else {
          const px = Math.max(0, Math.min(cv.width, p.x));
          const py = Math.max(0, Math.min(cv.height, p.y));
          let w = Math.abs(px - drag.ax), h = Math.abs(py - drag.ay);
          const sx = px < drag.ax ? -1 : 1, sy = py < drag.ay ? -1 : 1;
          if (locked && ratio) {
            if (w / ratio > h) w = h * ratio; else h = w / ratio;
            const maxW = sx < 0 ? drag.ax : cv.width - drag.ax;
            const maxH = sy < 0 ? drag.ay : cv.height - drag.ay;
            if (w > maxW) { w = maxW; h = w / ratio; }
            if (h > maxH) { h = maxH; w = h * ratio; }
          }
          w = Math.max(30, w); h = Math.max(30, h);
          r = { x: sx < 0 ? drag.ax - w : drag.ax, y: sy < 0 ? drag.ay - h : drag.ay, w, h };
        }
        draw();
      };

      const endDrag = (e) => { if (e.pointerId === activePointer) { drag = null; activePointer = null; } };
      cv.addEventListener("pointerdown", startDrag);
      window.addEventListener("pointermove", moveDrag, { passive: false });
      window.addEventListener("pointerup", endDrag);
      window.addEventListener("pointercancel", endDrag);

      const close = (v) => {
        document.removeEventListener("keydown", key);
        window.removeEventListener("pointermove", moveDrag);
        window.removeEventListener("pointerup", endDrag);
        window.removeEventListener("pointercancel", endDrag);
        ov.remove();
        resolve(v);
      };
      const key = (e) => { if (e.key === "Escape") close(null); };
      document.addEventListener("keydown", key);

      ov.onclick = (e) => {
        const a = e.target.dataset?.a;
        if (!a) return;
        if (a === "cancel") close(null);
        else if (a === "ok") {
          if (mode === "quad") {
            const outQuad = orderQuad(quad.map(([qx, qy]) => [Math.max(0, Math.min(W, qx / k)), Math.max(0, Math.min(H, qy / k))]));
            close({ quad: outQuad, orientation });
          } else {
            close({ x: Math.max(0, r.x / k), y: Math.max(0, r.y / k), w: Math.min(W, r.w / k), h: Math.min(H, r.h / k), orientation: locked ? orientation : (r.h > r.w * 1.05 ? "portrait" : "landscape") });
          }
        } else if (a === "full") {
          mode = "rect"; locked = false;
          r = { x: 0, y: 0, w: cv.width, h: cv.height };
          syncModeBtns(); draw();
        } else if (a === "land") {
          if (mode === "quad") quadToRect();
          mode = "rect"; orientation = "landscape"; ratio = CARD_RATIO; locked = true;
          fitRatio(); syncModeBtns(); draw();
        } else if (a === "port") {
          if (mode === "quad") quadToRect();
          mode = "rect"; orientation = "portrait"; ratio = 1 / CARD_RATIO; locked = true;
          fitRatio(); syncModeBtns(); draw();
        } else if (a === "free") {
          if (mode === "quad") quadToRect();
          mode = "rect"; locked = false;
          syncModeBtns(); draw();
        } else if (a === "quad") {
          if (mode !== "quad") rectToQuad();
          mode = "quad";
          syncModeBtns(); draw();
        } else if (a === "auto") {
          const dq = detectCardQuad(bmp);
          if (dq) {
            mode = "quad";
            quad = dq.quad.map(([qx, qy]) => [qx * k, qy * k]);
            orientation = dq.orientation || orientation;
            syncModeBtns(); draw();
            return;
          }
          const dc = detectCrop(bmp);
          if (dc) {
            mode = "rect";
            const ca = Math.abs(Math.cos(dc.a)), sa = Math.abs(Math.sin(dc.a));
            const bw = dc.w * ca + dc.h * sa, bh = dc.w * sa + dc.h * ca;
            r = { x: Math.max(0, (dc.cx - bw / 2) * k), y: Math.max(0, (dc.cy - bh / 2) * k), w: Math.min(cv.width, bw * k), h: Math.min(cv.height, bh * k) };
            orientation = bh > bw * 1.05 ? "portrait" : "landscape";
            ratio = orientation === "portrait" ? 1 / CARD_RATIO : CARD_RATIO;
            locked = true;
            syncModeBtns(); draw();
          } else {
            hint.textContent = "Edges unclear — try ◇ 4-Corner mode and drag corners onto card edges.";
          }
        }
      };
      syncModeBtns();
      draw();
    });
  }

  function orderQuad(pts) {
    // Orders 4 arbitrary points into [TL, TR, BR, BL] reliably even under tilt
    const sorted = [...pts].sort((a, b) => a[1] - b[1]);
    const top = sorted.slice(0, 2).sort((a, b) => a[0] - b[0]);
    const bot = sorted.slice(2, 4).sort((a, b) => a[0] - b[0]);
    return [top[0], top[1], bot[1], bot[0]];
  }

  /* ---------- document straighten (Otsu + homography perspective warp) ---------- */
  async function rotOf(f) {
    const b = await loadBitmap(f);
    const r = ((f._rot || 0) % 360 + 360) % 360;
    if (!r) return b;
    const [W, H] = dimsOf(b);
    const c = document.createElement("canvas");
    const sw = r % 180;
    c.width = sw ? H : W; c.height = sw ? W : H;
    const x = c.getContext("2d");
    x.translate(c.width / 2, c.height / 2);
    x.rotate(r * Math.PI / 180);
    x.drawImage(b, -W / 2, -H / 2);
    return c;
  }

  function solveH(src, dst) {
    const A = [];
    for (let i = 0; i < 4; i++) {
      const [x, y] = src[i], [u, v] = dst[i];
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
    }
    for (let c = 0; c < 8; c++) {
      let m = c;
      for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[m][c])) m = r;
      [A[c], A[m]] = [A[m], A[c]];
      if (Math.abs(A[c][c]) < 1e-12) return null;
      for (let r = 0; r < 8; r++) {
        if (r === c) continue;
        const f = A[r][c] / A[c][c];
        for (let k = c; k < 9; k++) A[r][k] -= f * A[c][k];
      }
    }
    return A.map((row, i) => row[8] / row[i]);
  }

  function warpQuad(b, q) {
    const d = (p, r) => Math.hypot(p[0] - r[0], p[1] - r[1]);
    let W = Math.round((d(q[0], q[1]) + d(q[3], q[2])) / 2);
    let H = Math.round((d(q[0], q[3]) + d(q[1], q[2])) / 2);
    const k = Math.min(1, MAXPX / Math.max(W, H));
    W = Math.max(8, Math.round(W * k)); H = Math.max(8, Math.round(H * k));
    const h = solveH([[0, 0], [W, 0], [W, H], [0, H]], q);
    if (!h) return b;
    const [sw, sh] = dimsOf(b);
    const sc = document.createElement("canvas");
    sc.width = sw; sc.height = sh;
    const sx = sc.getContext("2d", { willReadFrequently: true });
    sx.drawImage(b, 0, 0);
    const sd = sx.getImageData(0, 0, sw, sh).data;
    const out = document.createElement("canvas");
    out.width = W; out.height = H;
    const ox = out.getContext("2d");
    const od = ox.createImageData(W, H), o = od.data;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const den = h[6] * x + h[7] * y + 1;
        const u = (h[0] * x + h[1] * y + h[2]) / den;
        const v = (h[3] * x + h[4] * y + h[5]) / den;
        const i = (y * W + x) * 4;
        const x0 = Math.floor(u), y0 = Math.floor(v);
        if (x0 < 0 || y0 < 0 || x0 >= sw - 1 || y0 >= sh - 1) {
          o[i] = o[i + 1] = o[i + 2] = 255; o[i + 3] = 255; continue;
        }
        const fx = u - x0, fy = v - y0;
        const a = (y0 * sw + x0) * 4, bb = a + 4, c = a + sw * 4, e = c + 4;
        for (let ch = 0; ch < 3; ch++) {
          o[i + ch] = (sd[a + ch] * (1 - fx) + sd[bb + ch] * fx) * (1 - fy) + (sd[c + ch] * (1 - fx) + sd[e + ch] * fx) * fy;
        }
        o[i + 3] = 255;
      }
    }
    ox.putImageData(od, 0, 0);
    return out;
  }

  async function baseOf(f) {
    const b = await rotOf(f);
    return f._quad ? warpQuad(b, f._quad) : b;
  }

  function detectDocQuad(b) {
    const [W, H] = dimsOf(b);
    const sc = Math.min(1, 420 / Math.max(W, H));
    const w = Math.max(32, Math.round(W * sc));
    const h = Math.max(32, Math.round(H * sc));
    const cv = document.createElement("canvas");
    cv.width = w; cv.height = h;
    const cx = cv.getContext("2d", { willReadFrequently: true });
    cx.drawImage(b, 0, 0, w, h);
    const px = cx.getImageData(0, 0, w, h).data, n = w * h;
    let g = new Float32Array(n);
    for (let i = 0; i < n; i++) g[i] = px[i * 4] * 0.3 + px[i * 4 + 1] * 0.59 + px[i * 4 + 2] * 0.11;
    g = blurPlane(g, w, h, Math.max(2, Math.round(w / 80)));
    const hist = new Float64Array(256);
    for (let i = 0; i < n; i++) hist[Math.max(0, Math.min(255, g[i] | 0))]++;
    let sum = 0;
    for (let i = 0; i < 256; i++) sum += i * hist[i];
    let wB = 0, sB = 0, best = 0, thr = 128;
    for (let t = 0; t < 256; t++) {
      wB += hist[t]; if (!wB) continue;
      const wF = n - wB; if (!wF) break;
      sB += t * hist[t];
      const mB = sB / wB, mF = (sum - sB) / wF;
      const v = wB * wF * (mB - mF) * (mB - mF);
      if (v > best) { best = v; thr = t; }
    }
    let cs = 0, cn = 0;
    for (let y = Math.floor(h * 0.35); y < h * 0.65; y++) {
      for (let x = Math.floor(w * 0.35); x < w * 0.65; x++) { cs += g[y * w + x]; cn++; }
    }
    const bright = cs / cn >= thr;
    const mask = new Uint8Array(n);
    for (let i = 0; i < n; i++) mask[i] = (g[i] >= thr) === bright ? 1 : 0;
    const lab = new Int32Array(n), stack = new Int32Array(n);
    let bestL = 0, bestA = 0, L = 0;
    for (let i = 0; i < n; i++) {
      if (!mask[i] || lab[i]) continue;
      L++; let sp = 0, area = 0; stack[sp++] = i; lab[i] = L;
      while (sp) {
        const p = stack[--sp]; area++; const x = p % w;
        if (x > 0 && mask[p - 1] && !lab[p - 1]) { lab[p - 1] = L; stack[sp++] = p - 1; }
        if (x < w - 1 && mask[p + 1] && !lab[p + 1]) { lab[p + 1] = L; stack[sp++] = p + 1; }
        if (p >= w && mask[p - w] && !lab[p - w]) { lab[p - w] = L; stack[sp++] = p - w; }
        if (p < n - w && mask[p + w] && !lab[p + w]) { lab[p + w] = L; stack[sp++] = p + w; }
      }
      if (area > bestA) { bestA = area; bestL = L; }
    }
    if (bestA < n * 0.15 || bestA > n * 0.985) return null;
    let tl, tr, br, bl, a = 1e9, bb = -1e9, c = -1e9, d = 1e9;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (lab[y * w + x] !== bestL) continue;
        const s = x + y, t = x - y;
        if (s < a) { a = s; tl = [x, y]; }
        if (s > c) { c = s; br = [x, y]; }
        if (t > bb) { bb = t; tr = [x, y]; }
        if (t < d) { d = t; bl = [x, y]; }
      }
    }
    const q = [tl, tr, br, bl].map((p) => [p[0] / sc, p[1] / sc]);
    const area = Math.abs(
      (q[0][0] * q[1][1] - q[1][0] * q[0][1]) +
      (q[1][0] * q[2][1] - q[2][0] * q[1][1]) +
      (q[2][0] * q[3][1] - q[3][0] * q[2][1]) +
      (q[3][0] * q[0][1] - q[0][0] * q[3][1]),
    ) / 2;
    return area >= W * H * 0.12 ? q : null;
  }

  /* ---------- ID card auto-detection & edge refinement ---------- */
  function detectBrightCardCrop(b) {
    const [W, H] = dimsOf(b), scale = Math.min(1, 640 / Math.max(W, H));
    const w = Math.max(24, Math.round(W * scale)), h = Math.max(24, Math.round(H * scale));
    const cv = document.createElement("canvas"); cv.width = w; cv.height = h;
    const ctx = cv.getContext("2d", { willReadFrequently: true }); ctx.drawImage(b, 0, 0, w, h);
    const px = ctx.getImageData(0, 0, w, h).data;
    let best = null, bestScore = -Infinity;
    for (const vMin of [180, 185]) {
      const mask = new Uint8Array(w * h), seen = new Uint8Array(w * h);
      for (let i = 0; i < w * h; i++) {
        const j = i * 4, r = px[j], g = px[j + 1], bl = px[j + 2];
        const mx = Math.max(r, g, bl), mn = Math.min(r, g, bl);
        const sat = mx ? ((mx - mn) / mx) * 255 : 0;
        if (mx >= vMin && sat < 122) mask[i] = 1;
      }
      for (let seed = 0; seed < w * h; seed++) {
        if (!mask[seed] || seen[seed]) continue;
        const stack = [seed]; seen[seed] = 1;
        let count = 0, minX = w, minY = h, maxX = 0, maxY = 0;
        while (stack.length) {
          const p = stack.pop(), x = p % w, y = (p / w) | 0; count++;
          if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
          if (x > 0 && mask[p - 1] && !seen[p - 1]) { seen[p - 1] = 1; stack.push(p - 1); }
          if (x + 1 < w && mask[p + 1] && !seen[p + 1]) { seen[p + 1] = 1; stack.push(p + 1); }
          if (y > 0 && mask[p - w] && !seen[p - w]) { seen[p - w] = 1; stack.push(p - w); }
          if (y + 1 < h && mask[p + w] && !seen[p + w]) { seen[p + w] = 1; stack.push(p + w); }
        }
        const bw = maxX - minX + 1, bh = maxY - minY + 1;
        const ratio = Math.max(bw, bh) / Math.max(1, Math.min(bw, bh));
        const fraction = count / (w * h), cx = (minX + maxX + 1) / 2 / w, cy = (minY + maxY + 1) / 2 / h;
        if (fraction < 0.025 || fraction > 0.32 || ratio < 1.25 || ratio > 2.05 || cx < 0.12 || cx > 0.88 || cy < 0.08 || cy > 0.82) continue;
        const score = Math.exp(-Math.abs(Math.log(ratio / 1.586)) * 2.8) * 0.72 + (1 - Math.min(1, Math.abs(cx - 0.5) * 0.8 + Math.abs(cy - 0.4) * 0.35)) * 0.18 + Math.min(1, fraction / 0.1) * 0.1;
        if (score > bestScore) {
          bestScore = score;
          const pad = Math.min(bw, bh) * 0.025;
          best = { cx: (minX + maxX + 1) / 2 / scale, cy: (minY + maxY + 1) / 2 / scale, w: (bw + pad * 2) / scale, h: (bh + pad * 2) / scale, a: 0, confidence: score };
        }
      }
    }
    return bestScore >= 0.6 ? best : null;
  }

  function detectAxisAlignedCardCrop(b) {
    const [W, H] = dimsOf(b), scale = Math.min(1, 640 / Math.max(W, H));
    const w = Math.max(24, Math.round(W * scale)), h = Math.max(24, Math.round(H * scale));
    const cv = document.createElement("canvas"); cv.width = w; cv.height = h;
    const ctx = cv.getContext("2d", { willReadFrequently: true }); ctx.drawImage(b, 0, 0, w, h);
    const px = ctx.getImageData(0, 0, w, h).data, gray = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) { const j = i * 4; gray[i] = (px[j] * 0.299 + px[j + 1] * 0.587 + px[j + 2] * 0.114) | 0; }
    const hi = new Float32Array(w * h), vi = new Float32Array(w * h);
    for (let y = 0; y < h; y++) { let sum = 0; for (let x = 0; x < w; x++) { sum += Math.abs(gray[Math.min(h - 1, y + 1) * w + x] - gray[Math.max(0, y - 1) * w + x]); hi[y * w + x] = sum; } }
    for (let x = 0; x < w; x++) { let sum = 0; for (let y = 0; y < h; y++) { sum += Math.abs(gray[y * w + Math.min(w - 1, x + 1)] - gray[y * w + Math.max(0, x - 1)]); vi[x * h + y] = sum; } }
    const hsum = (y, x, n) => hi[y * w + x + n - 1] - (x ? hi[y * w + x - 1] : 0);
    const vsum = (x, y, n) => vi[x * h + y + n - 1] - (y ? vi[x * h + y - 1] : 0);
    let best = null, bestScore = 0;
    const step = Math.max(2, Math.round(w / 140));
    for (const aspect of [1.586, 1 / 1.586]) {
      const minW = Math.max(52, Math.round(w * (aspect > 1 ? 0.22 : 0.16))), maxW = Math.floor(w * 0.96);
      for (let rw = minW; rw <= maxW; rw += step) {
        const rh = Math.round(rw / aspect);
        if (rh < 44 || rh >= h - 4) continue;
        for (let y = 2; y <= h - rh - 2; y += step) {
          for (let x = 2; x <= w - rw - 2; x += step) {
            let top = 0, bottom = 0, left = 0, right = 0;
            for (let d = -1; d <= 1; d++) {
              top += hsum(y + d, x, rw) / rw; bottom += hsum(y + rh + d, x, rw) / rw;
              left += vsum(x + d, y, rh) / rh; right += vsum(x + rw + d, y, rh) / rh;
            }
            top /= 3; bottom /= 3; left /= 3; right /= 3;
            const score = ((top + bottom + left + right) / 4 * 0.65 + Math.min(top, bottom, left, right) * 0.35) / 255;
            if (score > bestScore) {
              bestScore = score;
              best = { cx: (x + rw / 2) / scale, cy: (y + rh / 2) / scale, w: rw / scale, h: rh / scale, a: 0, confidence: score, orientation: aspect < 1 ? "portrait" : "landscape" };
            }
          }
        }
      }
    }
    return bestScore >= 0.075 ? best : null;
  }

  function detectCropRaw(b) {
    const [W, H] = dimsOf(b), scale = Math.min(1, 640 / Math.max(W, H));
    const w = Math.max(24, Math.round(W * scale)), h = Math.max(24, Math.round(H * scale));
    const cv = document.createElement("canvas"); cv.width = w; cv.height = h;
    const ctx = cv.getContext("2d", { willReadFrequently: true }); ctx.drawImage(b, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;
    const border = [], step = Math.max(1, Math.floor(Math.min(w, h) / 90));
    for (let y = 0; y < h; y += step) {
      for (let x = 0; x < w; x += step) {
        if (x < Math.max(2, w * 0.035) || x > w - 1 - Math.max(2, w * 0.035) || y < Math.max(2, h * 0.035) || y > h - 1 - Math.max(2, h * 0.035)) {
          const i = (y * w + x) * 4;
          border.push([data[i], data[i + 1], data[i + 2]]);
        }
      }
    }
    if (border.length < 8) return null;
    const median = (a) => { a.sort((p, q) => p - q); return a[a.length >> 1]; };
    const bg = [0, 1, 2].map((k) => median(border.map((p) => p[k])));
    const dist = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) {
      const j = i * 4;
      dist[i] = Math.max(Math.abs(data[j] - bg[0]), Math.abs(data[j + 1] - bg[1]), Math.abs(data[j + 2] - bg[2]));
    }
    let best = null, bestScore = -Infinity;
    for (const threshold of [16, 22, 30, 38, 48, 60, 76, 92]) {
      const seen = new Uint8Array(w * h), stack = [];
      for (let seed = 0; seed < w * h; seed++) {
        if (seen[seed] || dist[seed] <= threshold) continue;
        seen[seed] = 1; stack.push(seed);
        let count = 0; const boundary = [];
        while (stack.length) {
          const p = stack.pop(), x = p % w, y = (p / w) | 0; count++;
          let edge = false;
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              if (!dx && !dy) continue;
              const nx = x + dx, ny = y + dy;
              if (nx < 0 || ny < 0 || nx >= w || ny >= h || dist[ny * w + nx] <= threshold) { edge = true; continue; }
              const ni = ny * w + nx;
              if (!seen[ni]) { seen[ni] = 1; stack.push(ni); }
            }
          }
          if (edge) boundary.push(x + 0.5, y + 0.5);
        }
        const fraction = count / (w * h);
        if (count < w * h * 0.035 || fraction > 0.94 || boundary.length < 16) continue;
        let rect = null;
        for (let deg = 0; deg < 90; deg++) {
          const a = deg * Math.PI / 180, cs = Math.cos(a), sn = Math.sin(a);
          let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
          for (let i = 0; i < boundary.length; i += 2) {
            const u = boundary[i] * cs + boundary[i + 1] * sn;
            const v = -boundary[i] * sn + boundary[i + 1] * cs;
            if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
          }
          const rw = u1 - u0, rh = v1 - v0, area = rw * rh;
          if (!rect || area < rect.area) rect = { a, u0, u1, v0, v1, rw, rh, area };
        }
        if (!rect || rect.area < w * h * 0.07 || rect.area > w * h * 0.96) continue;
        const ratio = Math.max(rect.rw, rect.rh) / Math.max(1, Math.min(rect.rw, rect.rh));
        if (ratio < 1.22 || ratio > 2.05) continue;
        const fill = count / rect.area;
        if (fill < 0.38) continue;
        const score = Math.exp(-Math.abs(Math.log(ratio / 1.586)) * 2.4) * 0.58 + Math.min(1, fill) * 0.22 + Math.min(1, rect.area / (w * h * 0.22)) * 0.2;
        if (score > bestScore) {
          bestScore = score;
          let rw = rect.rw, rh = rect.rh, angle = rect.a;
          if (rh > rw) { angle += Math.PI / 2; [rw, rh] = [rh, rw]; }
          const cs = Math.cos(rect.a), sn = Math.sin(rect.a), u = (rect.u0 + rect.u1) / 2, v = (rect.v0 + rect.v1) / 2;
          const inset = Math.min(rw, rh) * 0.008;
          best = { cx: (u * cs - v * sn) / scale, cy: (u * sn + v * cs) / scale, w: (rw - 2 * inset) / scale, h: (rh - 2 * inset) / scale, a: ((angle % Math.PI) + Math.PI / 2) % Math.PI - Math.PI / 2, confidence: score };
        }
      }
    }
    if (best && bestScore >= 0.91) return best;
    const brightCrop = detectBrightCardCrop(b);
    if (brightCrop && brightCrop.confidence >= 0.6) return brightCrop;
    const edgeCrop = detectAxisAlignedCardCrop(b);
    return edgeCrop && edgeCrop.confidence >= 0.075 ? edgeCrop : (bestScore >= 0.45 ? best : null);
  }

  function refineCropEdges(b, crop) {
    try {
      const [W, H] = dimsOf(b), sc = Math.min(1, 900 / Math.max(W, H));
      const w = Math.max(24, Math.round(W * sc)), h = Math.max(24, Math.round(H * sc));
      const cv = document.createElement("canvas"); cv.width = w; cv.height = h;
      const ctx = cv.getContext("2d", { willReadFrequently: true }); ctx.drawImage(b, 0, 0, w, h);
      const px = ctx.getImageData(0, 0, w, h).data, L = new Float32Array(w * h);
      for (let i = 0; i < w * h; i++) L[i] = px[i * 4] * 0.299 + px[i * 4 + 1] * 0.587 + px[i * 4 + 2] * 0.114;
      const lum = (x, y) => {
        if (x < 0 || y < 0 || x > w - 1.001 || y > h - 1.001) return -1;
        const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0, i = y0 * w + x0;
        return (L[i] * (1 - fx) + L[i + 1] * fx) * (1 - fy) + (L[i + w] * (1 - fx) + L[i + w + 1] * fx) * fy;
      };
      const cx = crop.cx * sc, cy = crop.cy * sc, cw = crop.w * sc, ch = crop.h * sc;
      const G = Math.max(1.5, Math.min(cw, ch) * 0.006);
      const sideBest = (a, side) => {
        const ux = Math.cos(a), uy = Math.sin(a), vx = -Math.sin(a), vy = Math.cos(a);
        const alongU = side < 2, half = (alongU ? cw : ch) / 2, tHalf = (alongU ? ch : cw) / 2, dim = alongU ? cw : ch;
        const sg = side % 2 === 0 ? 1 : -1, nx = (alongU ? ux : vx) * sg, ny = (alongU ? uy : vy) * sg;
        const tx = alongU ? vx : ux, ty = alongU ? vy : uy;
        const px0 = cx + nx * half, py0 = cy + ny * half, lo = -dim * 0.08, hi = dim * 0.12, step = Math.max(0.5, dim / 400);
        let bestE = -1, bestD = 0, e0 = 0;
        for (let d = lo; d <= hi; d += step) {
          const diffs = [];
          for (let k = 0; k < 36; k++) {
            const tau = ((k + 0.5) / 36 * 1.6 - 0.8) * tHalf;
            const qx = px0 + tx * tau - nx * d, qy = py0 + ty * tau - ny * d;
            const o = lum(qx + nx * G, qy + ny * G), i2 = lum(qx - nx * G, qy - ny * G);
            if (o < 0 || i2 < 0) continue;
            diffs.push(i2 - o);
          }
          if (diffs.length < 18) continue;
          diffs.sort((p, q) => p - q);
          const m = Math.floor(diffs.length * 0.2), core = diffs.slice(m, diffs.length - m);
          const e = Math.abs(core.reduce((p, q) => p + q, 0) / core.length);
          if (Math.abs(d) < step) e0 = e;
          if (e > bestE) { bestE = e; bestD = d; }
        }
        return { d: bestD, e: bestE, e0 };
      };
      let bestA = crop.a, bestSum = -1, bestSides = null;
      for (let da = -8; da <= 8; da += 1) {
        const a = crop.a + da * Math.PI / 180;
        const sides = [0, 1, 2, 3].map((k) => sideBest(a, k));
        const sum = sides.reduce((p, q) => p + q.e, 0);
        if (sum > bestSum) { bestSum = sum; bestA = a; bestSides = sides; }
      }
      if (!bestSides) return crop;
      const sh = bestSides.map((x) => (x.e >= 6.5 && x.e >= x.e0 * 1.12) ? x.d : 0);
      const nw = cw - sh[0] - sh[1], nh = ch - sh[2] - sh[3];
      if (nw < cw * 0.65 || nh < ch * 0.65 || nw > cw * 1.35 || nh > ch * 1.35 || nw <= 0 || nh <= 0) return crop;
      const ux = Math.cos(bestA), uy = Math.sin(bestA), vx = -Math.sin(bestA), vy = Math.cos(bestA);
      const du = (sh[1] - sh[0]) / 2, dv = (sh[3] - sh[2]) / 2;
      const ins = Math.min(nw, nh) * 0.004;
      return { cx: (cx + ux * du + vx * dv) / sc, cy: (cy + uy * du + vy * dv) / sc, w: (nw - 2 * ins) / sc, h: (nh - 2 * ins) / sc, a: bestA, confidence: crop.confidence };
    } catch (_) {
      return crop;
    }
  }

  function detectCardQuad(b) {
    // Try perspective 4-corner detection first — ideal for tilted/skewed ID cards on a table
    const q = detectDocQuad(b);
    if (q && q.length === 4) {
      const ord = orderQuad(q);
      const dist = (p, r) => Math.hypot(p[0] - r[0], p[1] - r[1]);
      const avgW = (dist(ord[0], ord[1]) + dist(ord[3], ord[2])) / 2;
      const avgH = (dist(ord[0], ord[3]) + dist(ord[1], ord[2])) / 2;
      const ratio = Math.max(avgW, avgH) / Math.max(1, Math.min(avgW, avgH));
      if (ratio >= 1.24 && ratio <= 2.02) {
        return { quad: ord, orientation: avgH > avgW * 1.05 ? "portrait" : "landscape", confidence: 0.85 };
      }
    }
    return null;
  }

  function detectCrop(b) {
    const c = detectCropRaw(b);
    return c ? refineCropEdges(b, c) : null;
  }

  async function toBlobJpg(blob) {
    if (blob.type === "image/jpeg") return blob;
    const bm = await loadBitmap(blob), [w, h] = dimsOf(bm);
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, w, h); x.drawImage(bm, 0, 0);
    return toBlob(c, 0.93);
  }

  async function prepareImage(f, orient, paper, enMode = "off") {
    const cr = f._crop || null;
    if (orient === "auto" && enMode === "off" && !cr && !f._quad && !f._rot) {
      return { blob: f, name: f.name, mime: f.type || "image/jpeg", note: "" };
    }
    const b = await baseOf(f);
    let src = b;
    if (enMode !== "off" || cr || f._quad || f._rot) {
      src = toCanvas(b, cr);
      if (ENHANCERS[enMode]) ENHANCERS[enMode](src);
    }
    const notes = [];
    if (f._quad) notes.push("Straightened");
    if (cr) notes.push("Cropped");
    if (enMode !== "off") notes.push(enMode === "doc" ? "Document scan" : "Auto enhanced");
    const base = f.name.replace(/\.[^.]+$/, "");
    if (orient === "auto") return { blob: await toBlob(src, 0.93), name: base + ".jpg", mime: "image/jpeg", note: notes.join(" · ") };
    const [w, h] = dimsOf(src);
    let [pw, ph] = PAPER_MM[String(paper || "A4").toUpperCase()] || PAPER_MM.A4;
    if (orient === "landscape") [pw, ph] = [Math.max(pw, ph), Math.min(pw, ph)];
    else[pw, ph] = [Math.min(pw, ph), Math.max(pw, ph)];
    const k = 200 / 25.4, cv = document.createElement("canvas");
    cv.width = Math.round(pw * k); cv.height = Math.round(ph * k);
    const x = cv.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, cv.width, cv.height);
    const m = 0.04, sc = Math.min(cv.width * (1 - 2 * m) / w, cv.height * (1 - 2 * m) / h);
    x.drawImage(src, (cv.width - w * sc) / 2, (cv.height - h * sc) / 2, w * sc, h * sc);
    notes.push(orient === "landscape" ? "Landscape" : "Portrait");
    return { blob: await toBlob(cv, 0.92), name: base + ".jpg", mime: "image/jpeg", note: notes.join(" · ") };
  }

  async function photosPdf(list, paper = "A4", orient = "auto", enMode = "off") {
    const doc = await window.PDFLib.PDFDocument.create();
    const [pw, ph] = PAPER_MM[String(paper || "A4").toUpperCase()] || PAPER_MM.A4;
    for (const f of list) {
      const it = await prepareImage(f, "auto", paper, enMode);
      const bm = await loadBitmap(it.blob), [w, h] = dimsOf(bm);
      const land = orient === "landscape" || (orient === "auto" && w > h);
      const [a, b] = land ? [Math.max(pw, ph), Math.min(pw, ph)] : [Math.min(pw, ph), Math.max(pw, ph)];
      const W = a * 72 / 25.4, H = b * 72 / 25.4, m = 0.04;
      const sc = Math.min(W * (1 - 2 * m) / w, H * (1 - 2 * m) / h);
      const jpg = await toBlobJpg(it.blob);
      const img = await doc.embedJpg(new Uint8Array(await jpg.arrayBuffer()));
      const pg = doc.addPage([W, H]);
      pg.drawImage(img, { x: (W - w * sc) / 2, y: (H - h * sc) / 2, width: w * sc, height: h * sc });
    }
    return new Blob([await doc.save()], { type: "application/pdf" });
  }

  window.PrintSetuImageStudio = {
    PAPER_MM,
    dimsOf,
    toBlob,
    loadBitmap,
    toCanvas,
    enhanceAuto,
    enhanceDoc,
    cropDialog,
    orderQuad,
    warpQuad,
    rotOf,
    baseOf,
    detectDocQuad,
    detectCardQuad,
    detectCrop,
    prepareImage,
    photosPdf,
  };
})();
