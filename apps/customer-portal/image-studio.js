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
          if (drag && drag.t === "q" && typeof drag.i === "number") {
            const [qx, qy] = quad[drag.i];
            const lr = 46;
            const zoom = 2.4;
            const lx = Math.max(lr + 8, Math.min(cv.width - lr - 8, qx < cv.width * 0.5 ? qx + 76 : qx - 76));
            const ly = Math.max(lr + 8, Math.min(cv.height - lr - 8, qy > lr * 2.2 ? qy - 78 : qy + 78));
            const sw = (lr * 2) / (zoom * k);
            ctx.save();
            ctx.beginPath();
            ctx.arc(lx, ly, lr, 0, Math.PI * 2);
            ctx.closePath();
            ctx.fillStyle = "#0f172a";
            ctx.fill();
            ctx.clip();
            ctx.drawImage(bmp, qx / k - sw / 2, qy / k - sw / 2, sw, sw, lx - lr, ly - lr, lr * 2, lr * 2);
            ctx.strokeStyle = "#34d399";
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.moveTo(lx - 14, ly); ctx.lineTo(lx + 14, ly);
            ctx.moveTo(lx, ly - 14); ctx.lineTo(lx, ly + 14);
            ctx.stroke();
            ctx.restore();
            ctx.save();
            ctx.beginPath();
            ctx.arc(lx, ly, lr, 0, Math.PI * 2);
            ctx.strokeStyle = "#34d399";
            ctx.lineWidth = 3;
            ctx.stroke();
            ctx.restore();
          }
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
          draw();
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

      const endDrag = (e) => { if (e.pointerId === activePointer) { drag = null; activePointer = null; draw(); } };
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
            syncModeBtns();
            const pct = Math.round((dq.confidence || 0) * 100);
            hint.textContent = `Auto-detected 4 corners (${pct}% match) — drag handles with zoom loupe if needed.`;
            draw();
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
    // Orders 4 arbitrary points into [TL, TR, BR, BL] reliably even under steep tilt (up to 45°+)
    if (!Array.isArray(pts) || pts.length !== 4) return pts;
    const cx = (pts[0][0] + pts[1][0] + pts[2][0] + pts[3][0]) / 4;
    const cy = (pts[0][1] + pts[1][1] + pts[2][1] + pts[3][1]) / 4;
    // Sort counter-clockwise / clockwise around centroid
    const ccw = [...pts].sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
    // Pick TL as the corner minimizing (y * 1.15 + x * 0.85) — stable near 0° AND 45°
    let tlIdx = 0, bestSum = Infinity;
    for (let i = 0; i < 4; i++) {
      const s = ccw[i][0] * 0.85 + ccw[i][1] * 1.15;
      if (s < bestSum) { bestSum = s; tlIdx = i; }
    }
    const ordered = [ccw[tlIdx], ccw[(tlIdx + 1) % 4], ccw[(tlIdx + 2) % 4], ccw[(tlIdx + 3) % 4]];
    // Ensure clockwise orientation (positive shoelace area in screen coords where Y points down)
    const cross = (ordered[1][0] - ordered[0][0]) * (ordered[2][1] - ordered[0][1]) -
                  (ordered[1][1] - ordered[0][1]) * (ordered[2][0] - ordered[0][0]);
    return cross >= 0 ? ordered : [ordered[0], ordered[3], ordered[2], ordered[1]];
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

  /* ---------- ID Card v2 Corner & Content Detection Engine (pure CV, zero deps) ---------- */
  const CR80_RATIO = 85.6 / 54; // 1.585185...

  function _qDist(a, b) {
    return Math.hypot(a[0] - b[0], a[1] - b[1]);
  }

  function _clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function _quadArea(q) {
    return Math.abs(
      (q[0][0] * q[1][1] - q[1][0] * q[0][1]) +
      (q[1][0] * q[2][1] - q[2][0] * q[1][1]) +
      (q[2][0] * q[3][1] - q[3][0] * q[2][1]) +
      (q[3][0] * q[0][1] - q[0][0] * q[3][1]),
    ) / 2;
  }

  function _isConvexQuad(q) {
    if (!q || q.length !== 4) return false;
    let sign = 0;
    for (let i = 0; i < 4; i++) {
      const p0 = q[i], p1 = q[(i + 1) % 4], p2 = q[(i + 2) % 4];
      const cr = (p1[0] - p0[0]) * (p2[1] - p1[1]) - (p1[1] - p0[1]) * (p2[0] - p1[0]);
      if (Math.abs(cr) < 1e-4) return false;
      const s = cr > 0 ? 1 : -1;
      if (!sign) sign = s;
      else if (s !== sign) return false;
    }
    return true;
  }

  function _quadCornerAnglesDeg(q) {
    const out = [];
    for (let i = 0; i < 4; i++) {
      const prev = q[(i + 3) % 4], cur = q[i], next = q[(i + 1) % 4];
      const v1x = prev[0] - cur[0], v1y = prev[1] - cur[1];
      const v2x = next[0] - cur[0], v2y = next[1] - cur[1];
      const l1 = Math.hypot(v1x, v1y), l2 = Math.hypot(v2x, v2y);
      if (l1 < 1e-3 || l2 < 1e-3) return null;
      const cos = _clamp((v1x * v2x + v1y * v2y) / (l1 * l2), -1, 1);
      out.push(Math.acos(cos) * 180 / Math.PI);
    }
    return out;
  }

  function _buildCardWorkFromRgba(rgba, w, h) {
    const n = w * h;
    const rawL = new Float32Array(n);
    const chR = new Float32Array(n);
    const chG = new Float32Array(n);
    const chB = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const j = i * 4;
      const r = rgba[j], g = rgba[j + 1], b = rgba[j + 2];
      chR[i] = r; chG[i] = g; chB[i] = b;
      rawL[i] = r * 0.299 + g * 0.587 + b * 0.114;
    }
    // Slight smooth (r=1) reduces JPEG noise while preserving crisp card borders
    const L = blurPlane(rawL, w, h, 1);
    const sR = blurPlane(chR, w, h, 1);
    const sG = blurPlane(chG, w, h, 1);
    const sB = blurPlane(chB, w, h, 1);

    // Multi-channel Sobel gradients: picks strongest RGB channel edge at each pixel
    const gx = new Float32Array(n);
    const gy = new Float32Array(n);
    const grad = new Float32Array(n);
    for (let y = 1; y < h - 1; y++) {
      const ym = (y - 1) * w, yc = y * w, yp = (y + 1) * w;
      for (let x = 1; x < w - 1; x++) {
        const i = yc + x;
        let bestMag = -1, bestGx = 0, bestGy = 0;
        const planes = [sR, sG, sB];
        for (let p = 0; p < 3; p++) {
          const pl = planes[p];
          const dx = (pl[ym + x + 1] + 2 * pl[yc + x + 1] + pl[yp + x + 1]) -
                     (pl[ym + x - 1] + 2 * pl[yc + x - 1] + pl[yp + x - 1]);
          const dy = (pl[yp + x - 1] + 2 * pl[yp + x] + pl[yp + x + 1]) -
                     (pl[ym + x - 1] + 2 * pl[ym + x] + pl[ym + x + 1]);
          const mag = Math.hypot(dx, dy) * 0.25;
          if (mag > bestMag) { bestMag = mag; bestGx = dx * 0.25; bestGy = dy * 0.25; }
        }
        gx[i] = bestGx;
        gy[i] = bestGy;
        grad[i] = bestMag;
      }
    }

    // Border background color stats (robust median + spread)
    const rs = [], gs = [], bs = [];
    const pad = Math.max(2, Math.round(Math.min(w, h) * 0.035));
    const step = Math.max(1, Math.round(Math.min(w, h) / 70));
    for (let y = 0; y < h; y += step) {
      for (let x = 0; x < w; x += step) {
        if (x < pad || x >= w - pad || y < pad || y >= h - pad) {
          const j = (y * w + x) * 4;
          rs.push(rgba[j]); gs.push(rgba[j + 1]); bs.push(rgba[j + 2]);
        }
      }
    }
    const med = (arr) => { arr.sort((a, b) => a - b); return arr[arr.length >> 1] || 0; };
    const bg = rs.length ? [med(rs), med(gs), med(bs)] : [128, 128, 128];
    const dists = [];
    for (let i = 0; i < rs.length; i++) {
      dists.push(Math.hypot(rs[i] - bg[0], gs[i] - bg[1], bs[i] - bg[2]));
    }
    const bgSpread = dists.length ? med(dists) : 12;

    // Gradient histogram percentile for adaptive edge continuity threshold
    const gHist = new Uint32Array(256);
    let gCnt = 0;
    for (let i = 0; i < n; i += 2) {
      gHist[Math.min(255, grad[i] | 0)]++;
      gCnt++;
    }
    let acc = 0, gP85 = 18;
    for (let v = 0; v < 256; v++) {
      acc += gHist[v];
      if (acc >= gCnt * 0.85) { gP85 = v; break; }
    }
    // Local structure-tensor orientation coherence (0..1):
    // Straight card borders score ~0.70-0.99 even on noisy woven carpets; chaotic weave scores ~0.05-0.35.
    const jxxRaw = new Float32Array(n);
    const jyyRaw = new Float32Array(n);
    const jxyRaw = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const a = gx[i], b2 = gy[i];
      jxxRaw[i] = a * a;
      jyyRaw[i] = b2 * b2;
      jxyRaw[i] = a * b2;
    }
    const cohRad = Math.max(2, Math.min(4, Math.round(Math.min(w, h) / 72)));
    const jxx = blurPlane(jxxRaw, w, h, cohRad);
    const jyy = blurPlane(jyyRaw, w, h, cohRad);
    const jxy = blurPlane(jxyRaw, w, h, cohRad);
    const coh = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const tr = jxx[i] + jyy[i];
      if (tr < 2) continue;
      const diff = jxx[i] - jyy[i];
      const num = Math.hypot(diff, 2 * jxy[i]);
      coh[i] = num / (tr + 1e-4);
    }

    const edgeThr = Math.max(7, Math.min(28, gP85 * 0.55));
    return { w, h, n, rgba, L, gx, gy, grad, coh, bg, bgSpread, edgeThr };
  }

  function _samplePlaneBilinear(plane, w, h, x, y) {
    if (x < 0 || y < 0 || x > w - 1.001 || y > h - 1.001) return 0;
    const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0;
    const i = y0 * w + x0;
    return (plane[i] * (1 - fx) + plane[i + 1] * fx) * (1 - fy) +
           (plane[i + w] * (1 - fx) + plane[i + w + 1] * fx) * fy;
  }

  function _convexHull(pts) {
    if (pts.length < 3) return pts.slice();
    const s = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lo = [], hi = [];
    for (const p of s) {
      while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop();
      lo.push(p);
    }
    for (let i = s.length - 1; i >= 0; i--) {
      const p = s[i];
      while (hi.length >= 2 && cross(hi[hi.length - 2], hi[hi.length - 1], p) <= 0) hi.pop();
      hi.push(p);
    }
    lo.pop(); hi.pop();
    return lo.concat(hi);
  }

  function _simplifyHullToQuad(hull) {
    if (!hull || hull.length < 4) return null;
    if (hull.length === 4) return orderQuad(hull);
    const poly = hull.slice();
    // Visvalingam–Whyatt reduction on convex hull: preserves the 4 true corners even with rounded CR80 corners
    while (poly.length > 4) {
      let minA = Infinity, minIdx = 0;
      const m = poly.length;
      for (let i = 0; i < m; i++) {
        const a = poly[(i + m - 1) % m], b = poly[i], c = poly[(i + 1) % m];
        const area = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
        if (area < minA) { minA = area; minIdx = i; }
      }
      poly.splice(minIdx, 1);
    }
    return orderQuad(poly);
  }

  function _hullToMinAreaQuad(hull) {
    if (!hull || hull.length < 3) return null;
    let bestArea = Infinity, bestQuad = null;
    for (let i = 0; i < hull.length; i++) {
      const p0 = hull[i], p1 = hull[(i + 1) % hull.length];
      const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
      if (len < 1e-3) continue;
      const ux = (p1[0] - p0[0]) / len, uy = (p1[1] - p0[1]) / len;
      const vx = -uy, vy = ux;
      let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
      for (let j = 0; j < hull.length; j++) {
        const px = hull[j][0], py = hull[j][1];
        const u = px * ux + py * uy, v = px * vx + py * vy;
        if (u < u0) u0 = u; if (u > u1) u1 = u;
        if (v < v0) v0 = v; if (v > v1) v1 = v;
      }
      const area = (u1 - u0) * (v1 - v0);
      if (area < bestArea) {
        bestArea = area;
        bestQuad = [
          [u0 * ux + v0 * vx, u0 * uy + v0 * vy],
          [u1 * ux + v0 * vx, u1 * uy + v0 * vy],
          [u1 * ux + v1 * vx, u1 * uy + v1 * vy],
          [u0 * ux + v1 * vx, u0 * uy + v1 * vy],
        ];
      }
    }
    return bestQuad ? orderQuad(bestQuad) : null;
  }

  function _closeMask3x3(src, w, h) {
    const n = w * h;
    const dil = new Uint8Array(n);
    const out = new Uint8Array(n);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        let on = 0;
        for (let dy = -1; dy <= 1 && !on; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          const rr = yy * w;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx >= 0 && xx < w && src[rr + xx]) { on = 1; break; }
          }
        }
        dil[row + x] = on;
      }
    }
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        let on = 1;
        for (let dy = -1; dy <= 1 && on; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) { on = 0; break; }
          const rr = yy * w;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= w || !dil[rr + xx]) { on = 0; break; }
          }
        }
        out[row + x] = on;
      }
    }
    return out;
  }

  function _extractMaskQuads(mask, w, h, outList) {
    const n = w * h;
    const lab = new Int32Array(n);
    const stack = new Int32Array(n);
    let L = 0;
    const minArea = n * 0.04;
    const maxArea = n * 0.96;
    for (let seed = 0; seed < n; seed++) {
      if (!mask[seed] || lab[seed]) continue;
      L++;
      let sp = 0, area = 0;
      const boundary = [];
      let minX = w, minY = h, maxX = 0, maxY = 0;
      stack[sp++] = seed;
      lab[seed] = L;
      while (sp) {
        const p = stack[--sp];
        const x = p % w, y = (p / w) | 0;
        area++;
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        let isEdge = x === 0 || y === 0 || x === w - 1 || y === h - 1;
        if (x > 0) { const q = p - 1; if (!mask[q]) isEdge = true; else if (!lab[q]) { lab[q] = L; stack[sp++] = q; } }
        if (x < w - 1) { const q = p + 1; if (!mask[q]) isEdge = true; else if (!lab[q]) { lab[q] = L; stack[sp++] = q; } }
        if (y > 0) { const q = p - w; if (!mask[q]) isEdge = true; else if (!lab[q]) { lab[q] = L; stack[sp++] = q; } }
        if (y < h - 1) { const q = p + w; if (!mask[q]) isEdge = true; else if (!lab[q]) { lab[q] = L; stack[sp++] = q; } }
        if (isEdge) boundary.push([x + 0.5, y + 0.5]);
      }
      if (area < minArea || area > maxArea || boundary.length < 24) continue;
      const bboxArea = (maxX - minX + 1) * (maxY - minY + 1);
      if (area / Math.max(1, bboxArea) < 0.34) continue;
      // Subsample boundary if very dense so convex hull stays instant
      const pts = boundary.length > 700
        ? boundary.filter((_, i) => i % Math.ceil(boundary.length / 700) === 0)
        : boundary;
      const hull = _convexHull(pts);
      const qPoly = _simplifyHullToQuad(hull);
      if (qPoly) outList.push({ quad: qPoly, src: "mask-quad" });
      const qBox = _hullToMinAreaQuad(hull);
      if (qBox) outList.push({ quad: qBox, src: "mask-rect" });
    }
  }

  function _findHoughCardQuads(work) {
    const { w, h, grad, gx, gy, coh } = work;
    const out = [];
    // Compute 84th-percentile gradient threshold; structure-tensor coherence suppresses random texture noise.
    const hist = new Uint32Array(256);
    let total = 0;
    for (let y = 2; y < h - 2; y++) {
      for (let x = 2; x < w - 2; x++) {
        hist[Math.min(255, grad[y * w + x] | 0)]++;
        total++;
      }
    }
    let acc = 0, thr = 16;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (acc >= total * 0.84) { thr = v; break; }
    }
    thr = Math.max(8, thr);

    const nTheta = 90; // 2° resolution
    const cosT = new Float32Array(nTheta);
    const sinT = new Float32Array(nTheta);
    for (let t = 0; t < nTheta; t++) {
      const a = t * 2 * Math.PI / 180;
      cosT[t] = Math.cos(a);
      sinT[t] = Math.sin(a);
    }
    const diag = Math.ceil(Math.hypot(w, h));
    const rhoStep = Math.max(2, Math.round(Math.max(w, h) / 210));
    const nRho = Math.ceil((diag * 2) / rhoStep) + 2;
    const hough = new Float32Array(nTheta * nRho);

    // Vote along the pixel's gradient normal (±2°), weighted by structure-tensor coherence²
    // so straight card edges dominate over woven carpet / cloth / wood grain!
    const step = Math.max(1, Math.round(Math.max(w, h) / 360));
    for (let y = 2; y < h - 2; y += step) {
      for (let x = 2; x < w - 2; x += step) {
        const i = y * w + x;
        const g = grad[i];
        if (g < thr) continue;
        const cVal = coh ? coh[i] : 1;
        if (cVal < 0.4) continue;
        const ang = Math.atan2(gy[i], gx[i]); // normal angle
        let tDeg = ((ang * 180 / Math.PI) % 180 + 180) % 180;
        const t0 = Math.round(tDeg / 2) % nTheta;
        const weight = Math.min(4, g / thr) * cVal * cVal;
        for (let dt = -1; dt <= 1; dt++) {
          const ti = (t0 + dt + nTheta) % nTheta;
          const rho = x * cosT[ti] + y * sinT[ti];
          const ri = Math.round((rho + diag) / rhoStep);
          if (ri >= 0 && ri < nRho) hough[ti * nRho + ri] += weight * (dt === 0 ? 1 : 0.45);
        }
      }
    }

    // Non-maximum suppression to collect top distinct coherent lines
    const peaks = [];
    for (let ti = 0; ti < nTheta; ti++) {
      const row = ti * nRho;
      for (let ri = 2; ri < nRho - 2; ri++) {
        const v = hough[row + ri];
        if (v < 8) continue;
        let isMax = true;
        for (let dt = -2; dt <= 2 && isMax; dt++) {
          const t2 = (ti + dt + nTheta) % nTheta;
          const r2 = t2 * nRho;
          for (let dr = -3; dr <= 3; dr++) {
            if (!dt && !dr) continue;
            if (hough[r2 + ri + dr] > v) { isMax = false; break; }
          }
        }
        if (isMax) {
          peaks.push({
            ti,
            angle: ti * 2,
            nx: cosT[ti],
            ny: sinT[ti],
            c: ri * rhoStep - diag,
            v,
          });
        }
      }
    }
    peaks.sort((a, b) => b.v - a.v);
    const lines = peaks.slice(0, 26);
    // Also add exact image-edge line when a card touches an edge of the photo (e.g., left border)
    const borderLines = [
      { angle: 0, nx: 1, ny: 0, c: 0, v: 6 },
      { angle: 0, nx: 1, ny: 0, c: w - 1, v: 6 },
      { angle: 90, nx: 0, ny: 1, c: 0, v: 6 },
      { angle: 90, nx: 0, ny: 1, c: h - 1, v: 6 },
    ];
    const allLines = lines.concat(borderLines);
    if (lines.length < 3) return out;

    const minDim = Math.min(w, h);
    const maxDim = Math.max(w, h);
    const angDiff = (a, b) => {
      const d = Math.abs(a - b) % 180;
      return d > 90 ? 180 - d : d;
    };

    // Group strong near-parallel line pairs
    const pairs = [];
    for (let i = 0; i < lines.length; i++) {
      for (let j = i + 1; j < allLines.length; j++) {
        if (angDiff(lines[i].angle, allLines[j].angle) > 16) continue;
        const cx = w / 2, cy = h / 2;
        const d1 = lines[i].nx * cx + lines[i].ny * cy - lines[i].c;
        const d2 = allLines[j].nx * cx + allLines[j].ny * cy - allLines[j].c;
        const dot = lines[i].nx * allLines[j].nx + lines[i].ny * allLines[j].ny;
        const sep = Math.abs(dot >= 0 ? d1 - d2 : d1 + d2);
        if (sep < minDim * 0.16 || sep > maxDim * 0.96) continue;
        pairs.push({ a: lines[i], b: allLines[j], angle: lines[i].angle, score: lines[i].v + allLines[j].v });
      }
    }
    pairs.sort((a, b) => b.score - a.score);
    const topPairs = pairs.slice(0, 22);

    const intersect = (l1, l2) => {
      const det = l1.nx * l2.ny - l2.nx * l1.ny;
      if (Math.abs(det) < 0.25) return null;
      return [
        (l1.c * l2.ny - l2.c * l1.ny) / det,
        (l1.nx * l2.c - l2.nx * l1.c) / det,
      ];
    };

    for (let i = 0; i < topPairs.length; i++) {
      for (let j = i + 1; j < topPairs.length; j++) {
        const diff = angDiff(topPairs[i].angle, topPairs[j].angle);
        if (diff < 62) continue; // need roughly orthogonal families
        const p1 = intersect(topPairs[i].a, topPairs[j].a);
        const p2 = intersect(topPairs[i].a, topPairs[j].b);
        const p3 = intersect(topPairs[i].b, topPairs[j].b);
        const p4 = intersect(topPairs[i].b, topPairs[j].a);
        if (!p1 || !p2 || !p3 || !p4) continue;
        const pts = [p1, p2, p3, p4];
        if (pts.some((p) => p[0] < -w * 0.08 || p[0] > w * 1.08 || p[1] < -h * 0.08 || p[1] > h * 1.08)) continue;
        const q = orderQuad(pts.map((p) => [_clamp(p[0], 0, w), _clamp(p[1], 0, h)]));
        out.push({ quad: q, src: "edge-quad" });
      }
    }
    return out;
  }

  function _fitLineTLS(pts) {
    if (!pts || pts.length < 4) return null;
    const fitOnce = (arr) => {
      let mx = 0, my = 0;
      for (const p of arr) { mx += p[0]; my += p[1]; }
      mx /= arr.length; my /= arr.length;
      let sxx = 0, syy = 0, sxy = 0;
      for (const p of arr) {
        const dx = p[0] - mx, dy = p[1] - my;
        sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
      }
      // Direction of max variance; normal is perpendicular
      const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
      const nx = -Math.sin(theta), ny = Math.cos(theta);
      return { nx, ny, c: nx * mx + ny * my };
    };
    let line = fitOnce(pts);
    // 2 rounds of trimmed outlier rejection (ignores fingers, shadows, rounded corners, text near edge)
    for (let iter = 0; iter < 2; iter++) {
      const resid = pts.map((p) => ({ p, r: Math.abs(line.nx * p[0] + line.ny * p[1] - line.c) }));
      resid.sort((a, b) => a.r - b.r);
      const medR = resid[resid.length >> 1].r;
      const keepCut = Math.max(1.8, medR * 2.4);
      const keep = resid.filter((x) => x.r <= keepCut).map((x) => x.p);
      if (keep.length < Math.max(5, Math.floor(pts.length * 0.45))) break;
      line = fitOnce(keep);
    }
    return line;
  }

  function _lineIntersect(l1, l2) {
    const det = l1.nx * l2.ny - l2.nx * l1.ny;
    if (Math.abs(det) < 0.2) return null;
    return [
      (l1.c * l2.ny - l2.c * l1.ny) / det,
      (l1.nx * l2.c - l2.nx * l1.c) / det,
    ];
  }

  function _refineQuadToEdges(work, quad, searchFrac = 0.08, maxSearchPx = 36) {
    const { w, h, gx, gy, coh } = work;
    const ord = orderQuad(quad);
    const lines = [];
    for (let i = 0; i < 4; i++) {
      const p0 = ord[i], p1 = ord[(i + 1) % 4];
      const len = _qDist(p0, p1);
      if (len < 12) return ord;
      const tx = (p1[0] - p0[0]) / len, ty = (p1[1] - p0[1]) / len;
      // Outward normal for clockwise quad in screen coordinates
      const nx = ty, ny = -tx;
      // Keep edges that already sit flush against the photo boundary (e.g. card clipped at x=0)
      const nearBorder =
        (p0[0] <= 2 && p1[0] <= 2) ||
        (p0[0] >= w - 2 && p1[0] >= w - 2) ||
        (p0[1] <= 2 && p1[1] <= 2) ||
        (p0[1] >= h - 2 && p1[1] >= h - 2);
      if (nearBorder) {
        lines.push({ nx, ny, c: nx * p0[0] + ny * p0[1] });
        continue;
      }
      const R = _clamp(Math.round(len * searchFrac), 4, maxSearchPx);
      const R_out = searchFrac >= 0.06 ? _clamp(Math.round(len * 0.24), R, Math.max(maxSearchPx, 30)) : R;
      const R_in = searchFrac >= 0.06 ? _clamp(Math.round(len * 0.06), 4, maxSearchPx) : R;
      const hits = [];
      const nSamples = 38;
      // Compute expected outward luminance polarity (outer - inner) from interior vs far exterior
      let polVotes = 0, polSum = 0;
      const Lplane = work.L;
      for (let k = 0; k < 12; k++) {
        const t = 0.16 + (k / 11) * 0.68;
        const bx = p0[0] + (p1[0] - p0[0]) * t;
        const by = p0[1] + (p1[1] - p0[1]) * t;
        const oL = _samplePlaneBilinear(Lplane, w, h, bx + nx * 6, by + ny * 6);
        const iL = _samplePlaneBilinear(Lplane, w, h, bx - nx * 8, by - ny * 8);
        if (oL && iL) { polSum += (oL - iL); polVotes++; }
      }
      const meanPol = polVotes >= 6 ? polSum / polVotes : 0;
      const wantPol = Math.abs(meanPol) >= 24 ? (meanPol > 0 ? 1 : -1) : 0;

      // Skip 12% on each end to avoid rounded CR80 corner arcs skewing straight-line fit
      for (let k = 0; k < nSamples; k++) {
        const t = 0.12 + (k / (nSamples - 1)) * 0.76;
        const bx = p0[0] + (p1[0] - p0[0]) * t;
        const by = p0[1] + (p1[1] - p0[1]) * t;
        const scores = new Float32Array(R_out + R_in + 1);
        const pols = new Int8Array(R_out + R_in + 1);
        let maxProj = 0, bestS = 0, bestD = 0;
        for (let d = -R_in; d <= R_out; d++) {
          const sx = bx + nx * d, sy = by + ny * d;
          if (sx < 1 || sy < 1 || sx > w - 2 || sy > h - 2) continue;
          const sgx = _samplePlaneBilinear(gx, w, h, sx, sy);
          const sgy = _samplePlaneBilinear(gy, w, h, sx, sy);
          const cVal = coh ? _samplePlaneBilinear(coh, w, h, sx, sy) : 1;
          const dot = sgx * nx + sgy * ny;
          const proj = Math.abs(dot) * (0.35 + 0.65 * cVal);
          scores[d + R_in] = proj;
          pols[d + R_in] = dot >= 0 ? 1 : -1;
          if (proj > maxProj) maxProj = proj;
        }
        if (maxProj >= work.edgeThr * 0.65) {
          // Walk from OUTERMOST (+R_out, outside card) inward (-R_in, inside card) so we lock onto
          // the real card boundary instead of internal dark text / header bands / QR code!
          // Ignore peaks with opposite outward polarity so we never jump across a gap onto another object.
          const outerPeakThr = Math.max(work.edgeThr * 0.72, maxProj * 0.42);
          let foundOuter = false;
          for (let d = R_out; d >= -R_in; d--) {
            const idx = d + R_in;
            const p = scores[idx];
            if (p < outerPeakThr) continue;
            if (wantPol && d > 3 && pols[idx] !== wantPol) continue;
            const l = d > -R_in ? scores[idx - 1] : 0;
            const r = d < R_out ? scores[idx + 1] : 0;
            if (p >= l && p >= r) {
              const prox = Math.exp(-0.5 * (d / Math.max(2, R_out * 0.9)) ** 2);
              if (p * (0.45 + 0.55 * prox) >= work.edgeThr * 0.55) {
                bestD = d; bestS = p; foundOuter = true;
                break;
              }
            }
          }
          if (!foundOuter) {
            for (let d = -R_in; d <= R_out; d++) {
              const idx = d + R_in;
              if (wantPol && d > 3 && pols[idx] !== wantPol) continue;
              const prox = Math.exp(-0.5 * (d / Math.max(2, R_out * 0.75)) ** 2);
              const sc = scores[idx] * (0.45 + 0.55 * prox);
              if (sc > bestS) { bestS = sc; bestD = d; }
            }
          }
          if (bestS >= work.edgeThr * 0.58) {
            let subD = bestD;
            if (bestD > -R_in && bestD < R_out) {
              const prevS = scores[bestD + R_in - 1];
              const nextS = scores[bestD + R_in + 1];
              const curS = scores[bestD + R_in];
              const denom = prevS - 2 * curS + nextS;
              if (Math.abs(denom) > 1e-4) {
                subD += _clamp(0.5 * (prevS - nextS) / denom, -0.5, 0.5);
              }
            }
            hits.push([bx + nx * subD, by + ny * subD]);
          }
        }
      }
      if (hits.length >= 10) {
        const fitted = _fitLineTLS(hits);
        if (fitted) {
          const mx = (p0[0] + p1[0]) / 2, my = (p0[1] + p1[1]) / 2;
          const shift = Math.abs(fitted.nx * mx + fitted.ny * my - fitted.c);
          const cosAng = Math.abs(fitted.nx * nx + fitted.ny * ny);
          const angShiftDeg = Math.acos(_clamp(cosAng, 0, 1)) * 180 / Math.PI;
          const maxAngShift = searchFrac <= 0.045 ? 6 : 16;
          if (shift <= R_out * 1.15 && angShiftDeg <= maxAngShift) { lines.push(fitted); continue; }
        }
      }
      lines.push({ nx, ny, c: nx * p0[0] + ny * p0[1] });
    }
    const newPts = [];
    for (let i = 0; i < 4; i++) {
      const ip = _lineIntersect(lines[(i + 3) % 4], lines[i]);
      if (!ip || ip[0] < -w * 0.04 || ip[0] > w * 1.04 || ip[1] < -h * 0.04 || ip[1] > h * 1.04) return ord;
      newPts.push([_clamp(ip[0], 0, w), _clamp(ip[1], 0, h)]);
    }
    const refined = orderQuad(newPts);
    if (!_isConvexQuad(refined)) return ord;
    const origA = _quadArea(ord), refA = _quadArea(refined);
    if (refA < origA * 0.58 || refA > origA * 1.45) return ord;
    return refined;
  }

  function _edgeAngDiffDeg(a, b, c, d) {
    const a1 = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const a2 = Math.atan2(d[1] - c[1], d[0] - c[0]);
    let diff = Math.abs((a1 - a2) * 180 / Math.PI) % 180;
    if (diff > 90) diff = 180 - diff;
    return diff;
  }

  function _scoreCardQuad(work, quad) {
    if (!_isConvexQuad(quad)) return null;
    const { w, h, rgba, gx, gy, grad, coh, edgeThr } = work;
    const ord = orderQuad(quad);
    const area = _quadArea(ord);
    const frac = area / (w * h);
    if (frac < 0.04 || frac > 0.97) return null;

    const angles = _quadCornerAnglesDeg(ord);
    if (!angles || angles.some((a) => a < 50 || a > 130)) return null;

    const s0 = _qDist(ord[0], ord[1]), s1 = _qDist(ord[1], ord[2]);
    const s2 = _qDist(ord[2], ord[3]), s3 = _qDist(ord[3], ord[0]);
    const avgW = (s0 + s2) / 2, avgH = (s1 + s3) / 2;
    const oppRatio = Math.max(
      Math.max(s0, s2) / Math.max(1, Math.min(s0, s2)),
      Math.max(s1, s3) / Math.max(1, Math.min(s1, s3)),
    );
    if (oppRatio > 1.58) return null;

    const aspect = Math.max(avgW, avgH) / Math.max(1, Math.min(avgW, avgH));
    if (aspect < 1.18 || aspect > 2.15) return null;

    // 1. Edge strength, continuity, coherence, normal alignment, signed consistency, and color contrast
    const sideMeans = [];
    const sideCont = [];
    const sideCoh = [];
    const sideAlign = [];
    const sideSign = [];
    const sideContrast = [];
    const sidePol = [];
    const ringOff = Math.max(3, Math.round(Math.min(avgW, avgH) * 0.05));
    let flushSides = 0;

    for (let i = 0; i < 4; i++) {
      const p0 = ord[i], p1 = ord[(i + 1) % 4];
      const len = _qDist(p0, p1);
      const tx = (p1[0] - p0[0]) / len, ty = (p1[1] - p0[1]) / len;
      const nx = ty, ny = -tx;
      const isFlush =
        (p0[0] <= 2 && p1[0] <= 2) ||
        (p0[0] >= w - 2 && p1[0] >= w - 2) ||
        (p0[1] <= 2 && p1[1] <= 2) ||
        (p0[1] >= h - 2 && p1[1] >= h - 2);
      if (isFlush) {
        flushSides++;
        sideMeans.push(edgeThr * 0.95);
        sideCont.push(0.75);
        sideCoh.push(0.65);
        sideAlign.push(0.8);
        sideSign.push(0.8);
        sideContrast.push(48);
        sidePol.push(0);
        continue;
      }
      let gSum = 0, gHit = 0, cSum = 0, cCnt = 0;
      let cohSum = 0, alSum = 0, alCnt = 0, pos = 0, neg = 0;
      const ns = 28;
      for (let k = 0; k < ns; k++) {
        const t = 0.12 + (k / (ns - 1)) * 0.76;
        const bx = p0[0] + (p1[0] - p0[0]) * t;
        const by = p0[1] + (p1[1] - p0[1]) * t;
        let localMax = 0, bestDot = 0, bestMag = 0, bestCoh = 0;
        for (let d = -2; d <= 2; d++) {
          const sx = bx + nx * d, sy = by + ny * d;
          if (sx < 1 || sy < 1 || sx > w - 2 || sy > h - 2) continue;
          const sgx = _samplePlaneBilinear(gx, w, h, sx, sy);
          const sgy = _samplePlaneBilinear(gy, w, h, sx, sy);
          const dot = sgx * nx + sgy * ny;
          const p = Math.abs(dot);
          if (p > localMax) {
            localMax = p;
            bestDot = dot;
            bestMag = Math.hypot(sgx, sgy);
            bestCoh = coh ? _samplePlaneBilinear(coh, w, h, sx, sy) : 1;
          }
        }
        gSum += localMax;
        cohSum += bestCoh;
        if (localMax >= edgeThr * 0.85) {
          gHit++;
          if (bestDot > 0) pos++; else neg++;
        }
        if (bestMag > 2) {
          alSum += localMax / bestMag;
          alCnt++;
        }

        const ix = Math.round(bx - nx * ringOff), iy = Math.round(by - ny * ringOff);
        const ox = Math.round(bx + nx * ringOff), oy = Math.round(by + ny * ringOff);
        if (ix >= 0 && ix < w && iy >= 0 && iy < h && ox >= 0 && ox < w && oy >= 0 && oy < h) {
          const ii = (iy * w + ix) * 4, oi = (oy * w + ox) * 4;
          cSum += Math.hypot(rgba[ii] - rgba[oi], rgba[ii + 1] - rgba[oi + 1], rgba[ii + 2] - rgba[oi + 2]);
          cCnt++;
        }
      }
      sideMeans.push(gSum / ns);
      sideCont.push(gHit / ns);
      sideCoh.push(cohSum / ns);
      sideAlign.push(alCnt ? alSum / alCnt : 0);
      sideSign.push(pos + neg > 0 ? Math.max(pos, neg) / (pos + neg) : 0);
      sideContrast.push(cCnt ? cSum / cCnt : 0);
      sidePol.push(pos + neg >= 6 && Math.max(pos, neg) / (pos + neg) >= 0.72 ? (pos >= neg ? 1 : -1) : 0);
    }

    const avgEdge = sideMeans.reduce((a, b) => a + b, 0) / 4;
    const minEdge = Math.min(...sideMeans);
    const edgeScore = _clamp((avgEdge * 0.65 + minEdge * 0.35) / 28, 0, 1);
    const contScore = _clamp((sideCont.reduce((a, b) => a + b, 0) / 4) * 0.65 + Math.min(...sideCont) * 0.35, 0, 1);
    const cohScore = _clamp((sideCoh.reduce((a, b) => a + b, 0) / 4) * 0.65 + Math.min(...sideCoh) * 0.35, 0, 1);
    const alignScore = _clamp(sideAlign.reduce((a, b) => a + b, 0) / 4, 0, 1);
    const signScore = _clamp(sideSign.reduce((a, b) => a + b, 0) / 4, 0, 1);
    const activePol = sidePol.filter((p) => p !== 0);
    const polPos = activePol.filter((p) => p > 0).length;
    const polNeg = activePol.filter((p) => p < 0).length;
    const crossPolBonus = activePol.length >= 3 && Math.min(polPos, polNeg) === 0 ? 0.04 : 0;
    const avgContrast = sideContrast.reduce((a, b) => a + b, 0) / 4;
    const minContrast = Math.min(...sideContrast);
    const contrastScore = _clamp((avgContrast * 0.6 + minContrast * 0.4) / 72, 0, 1);

    // 2. Document Sparsity Score inside quad
    const innerGrads = [];
    for (let v = 0.14; v <= 0.86; v += 0.08) {
      for (let u = 0.12; u <= 0.88; u += 0.08) {
        const topX = ord[0][0] + (ord[1][0] - ord[0][0]) * u;
        const topY = ord[0][1] + (ord[1][1] - ord[0][1]) * u;
        const botX = ord[3][0] + (ord[2][0] - ord[3][0]) * u;
        const botY = ord[3][1] + (ord[2][1] - ord[3][1]) * u;
        const px = topX + (botX - topX) * v;
        const py = topY + (botY - topY) * v;
        innerGrads.push(_samplePlaneBilinear(grad, w, h, px, py));
      }
    }
    innerGrads.sort((a, b) => a - b);
    const medG = innerGrads.length ? innerGrads[innerGrads.length >> 1] : 0;
    const p90G = innerGrads.length ? innerGrads[Math.floor(innerGrads.length * 0.9)] : 0;
    const sparsity = p90G / Math.max(0.8, medG);
    const hasInk = _clamp(p90G / 16, 0, 1);
    const docSparsity = _clamp((sparsity - 2.3) / 3.2, 0, 1);
    const contentScore = hasInk * (0.25 + 0.75 * docSparsity);

    // 3. Geometric parallelism sanity (punishes single-edge diagonal skew next to a straight opposite edge)
    const diffTB = _edgeAngDiffDeg(ord[0], ord[1], ord[3], ord[2]);
    const diffLR = _edgeAngDiffDeg(ord[0], ord[3], ord[1], ord[2]);
    const cornerSkew = Math.max(...angles.map((a) => Math.abs(a - 90)));
    // Mildly allow genuine perspective keystoning while penalizing bizarre one-sided 20° slant
    const skewPenalty = diffTB > 9 && diffLR < 5 ? _clamp((diffTB - 7) * 0.02, 0, 0.24)
      : diffLR > 9 && diffTB < 5 ? _clamp((diffLR - 7) * 0.02, 0, 0.24)
      : _clamp((cornerSkew - 16) * 0.008, 0, 0.14);

    // 4. CR80 aspect score + framing check (only penalize full-frame grabs, allow 1 flush edge!)
    const aspectScore = Math.exp(-Math.abs(Math.log(aspect / CR80_RATIO)) * 2.5);
    const cx = (ord[0][0] + ord[1][0] + ord[2][0] + ord[3][0]) / 4 / w;
    const cy = (ord[0][1] + ord[1][1] + ord[2][1] + ord[3][1]) / 4 / h;
    const centerScore = 1 - Math.min(1, Math.hypot(cx - 0.5, cy - 0.5) * 1.4);
    const framePenalty = flushSides >= 3 || (flushSides >= 2 && frac > 0.72) ? 0.28 : 0;

    const score =
      edgeScore * 0.11 +
      contScore * 0.17 +
      cohScore * 0.20 +
      alignScore * 0.07 +
      signScore * 0.07 +
      contrastScore * 0.08 +
      aspectScore * 0.14 +
      contentScore * 0.14 +
      centerScore * 0.02 +
      crossPolBonus -
      framePenalty -
      skewPenalty;

    return {
      quad: ord,
      score,
      edgeScore,
      contScore,
      cohScore,
      contrastScore,
      contentScore,
      aspectScore,
      orientation: avgH > avgW * 1.05 ? "portrait" : "landscape",
    };
  }

  function _addParallelRepairs(candidates) {
    // If a mask-quad has 3 clean orthogonal edges and 1 bitten/tilted edge (e.g. shadow or dark barcode
    // chewing a corner), also propose the rectangle-completed quad aligned to the straight opposite edge!
    const extra = [];
    for (const c of candidates) {
      const q = orderQuad(c.quad);
      const diffTB = _edgeAngDiffDeg(q[0], q[1], q[3], q[2]);
      const diffLR = _edgeAngDiffDeg(q[0], q[3], q[1], q[2]);
      if (diffLR < 6 && diffTB > 6) {
        // Bottom edge defines direction; build parallel top through midpoint or outer corner
        const bx = q[2][0] - q[3][0], by = q[2][1] - q[3][1];
        const bl = Math.hypot(bx, by);
        if (bl > 10) {
          const ux = bx / bl, uy = by / bl, nx = uy, ny = -ux;
          const h0 = (q[0][0] - q[3][0]) * nx + (q[0][1] - q[3][1]) * ny;
          const h1 = (q[1][0] - q[2][0]) * nx + (q[1][1] - q[2][1]) * ny;
          const useH = Math.max(h0, h1);
          extra.push({
            quad: orderQuad([
              [q[3][0] + nx * useH, q[3][1] + ny * useH],
              [q[2][0] + nx * useH, q[2][1] + ny * useH],
              q[2], q[3],
            ]),
            src: "mask-rect",
          });
          // Also try bottom-from-top in case bottom was the bitten edge
          const hMin = Math.min(h0, h1);
          if (hMin > 20 && Math.abs(useH - hMin) > 6) {
            extra.push({
              quad: orderQuad([
                [q[3][0] + nx * hMin, q[3][1] + ny * hMin],
                [q[2][0] + nx * hMin, q[2][1] + ny * hMin],
                q[2], q[3],
              ]),
              src: "mask-rect",
            });
          }
        }
      }
    }
    return extra;
  }

  function _dedupeQuads(cands, w, h) {
    const out = [];
    const tol = Math.hypot(w, h) * 0.045;
    for (const c of cands) {
      let dup = false;
      for (const kept of out) {
        let sum = 0;
        for (let i = 0; i < 4; i++) sum += _qDist(c.quad[i], kept.quad[i]);
        if (sum / 4 < tol) { dup = true; break; }
      }
      if (!dup) out.push(c);
    }
    return out;
  }

  function _otsuOnPlane(vals, n) {
    const hist = new Uint32Array(256);
    for (let i = 0; i < n; i++) hist[_clamp(vals[i] | 0, 0, 255)]++;
    let sumAll = 0;
    for (let t = 0; t < 256; t++) sumAll += t * hist[t];
    let wB = 0, sB = 0, bestV = 0, otsu = 128;
    for (let t = 0; t < 256; t++) {
      wB += hist[t]; if (!wB) continue;
      const wF = n - wB; if (!wF) break;
      sB += t * hist[t];
      const mB = sB / wB, mF = (sumAll - sB) / wF;
      const v = wB * wF * (mB - mF) * (mB - mF);
      if (v > bestV) { bestV = v; otsu = t; }
    }
    return otsu;
  }

  function _detectCardQuadOnWork(rgba, w, h, hiRgba, hiW, hiH, origW, origH) {
    const work = _buildCardWorkFromRgba(rgba, w, h);
    const { n, L, rgba: px, bg, bgSpread } = work;
    const candidates = [];

    // Generator 1A: Otsu bright & dark connected components (with 3×3 closing)
    const otsu = _otsuOnPlane(L, n);
    for (const wantBright of [true, false]) {
      const m = new Uint8Array(n);
      for (let i = 0; i < n; i++) m[i] = (L[i] >= otsu) === wantBright ? 1 : 0;
      _extractMaskQuads(_closeMask3x3(m, w, h), w, h, candidates);
    }

    // Generator 1B: Color-opponency (B-R) & low-saturation masks!
    const satPlane = new Float32Array(n);
    const oppBR = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const j = i * 4, r = px[j], g = px[j + 1], b2 = px[j + 2];
      const mx = Math.max(r, g, b2), mn = Math.min(r, g, b2);
      satPlane[i] = mx ? ((mx - mn) / mx) * 255 : 0;
      oppBR[i] = _clamp(128 + (b2 - r) * 0.85, 0, 255);
    }
    const satOtsu = _otsuOnPlane(satPlane, n);
    {
      const m = new Uint8Array(n);
      for (let i = 0; i < n; i++) if (satPlane[i] <= satOtsu) m[i] = 1;
      _extractMaskQuads(_closeMask3x3(m, w, h), w, h, candidates);
    }
    const brOtsu = _otsuOnPlane(oppBR, n);
    for (const wantHigh of [true, false]) {
      const m = new Uint8Array(n);
      for (let i = 0; i < n; i++) m[i] = (oppBR[i] >= brOtsu) === wantHigh ? 1 : 0;
      _extractMaskQuads(_closeMask3x3(m, w, h), w, h, candidates);
    }

    // Generator 1C: Adaptive border-color-distance masks
    const distMap = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const j = i * 4;
      distMap[i] = Math.hypot(px[j] - bg[0], px[j + 1] - bg[1], px[j + 2] - bg[2]);
    }
    const baseThr = Math.max(18, Math.round(bgSpread * 2.1));
    const thrs = [...new Set([baseThr, 26, 38, 54, 74])].filter((t) => t >= 14 && t <= 110);
    for (const thr of thrs) {
      const m = new Uint8Array(n);
      for (let i = 0; i < n; i++) if (distMap[i] > thr) m[i] = 1;
      _extractMaskQuads(_closeMask3x3(m, w, h), w, h, candidates);
    }

    // Generator 1D: Glossy/bright low-saturation PVC card mask
    const brightMask = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const j = i * 4, r = px[j], g = px[j + 1], b2 = px[j + 2];
      const mx = Math.max(r, g, b2);
      if (mx >= 172 && satPlane[i] < 95) brightMask[i] = 1;
    }
    _extractMaskQuads(_closeMask3x3(brightMask, w, h), w, h, candidates);

    // Repair any mask-quad whose single edge got bitten by a dark barcode/shadow
    const repairs = _addParallelRepairs(candidates);
    for (const rp of repairs) candidates.push(rp);

    // Generator 2: Structure-tensor-filtered Hough line quad finder
    const houghCands = _findHoughCardQuads(work);
    for (const hc of houghCands) candidates.push(hc);

    // Coarse score & deduplicate candidates
    const scored = [];
    for (const c of candidates) {
      const sc = _scoreCardQuad(work, c.quad);
      if (sc && sc.score >= 0.28) scored.push({ ...sc, method: c.src });
    }
    if (!scored.length) return null;
    scored.sort((a, b) => b.score - a.score);
    const top = _dedupeQuads(scored, w, h).slice(0, 8);

    // 2-pass sub-pixel TLS line-intersection refinement on the higher-res work image
    const hiWork = (hiRgba && hiW && hiH) ? _buildCardWorkFromRgba(hiRgba, hiW, hiH) : work;
    const sx = hiWork.w / w, sy = hiWork.h / h;
    let best = null;
    for (const cand of top) {
      const scaledQ = cand.quad.map(([x, y]) => [x * sx, y * sy]);
      const s0 = _scoreCardQuad(hiWork, scaledQ);
      const p1 = _refineQuadToEdges(hiWork, scaledQ, 0.085, Math.round(Math.max(hiWork.w, hiWork.h) * 0.065));
      const s1 = _scoreCardQuad(hiWork, p1);
      const p2 = _refineQuadToEdges(hiWork, p1, 0.036, Math.round(Math.max(hiWork.w, hiWork.h) * 0.025));
      const s2 = _scoreCardQuad(hiWork, p2);
      // Prefer refined quad (p2/p1) whenever it stays within 0.055 of coarse s0 (so bitten masks
      // expand cleanly to the true outer border while wild laminate/shadow twists are still rejected!)
      let finalScore = s2 || s1 || s0;
      if (s0 && finalScore && finalScore !== s0 && finalScore.score < s0.score - 0.055) {
        finalScore = s1 && s1.score >= s0.score - 0.055 ? s1 : s0;
      }
      if (!finalScore) continue;
      if (!best || finalScore.score > best.score) {
        best = { ...finalScore, method: cand.method };
      }
    }
    if (!best) return null;
    // Strict minimum quality gate so we never auto-warp a garbage trapezoid
    if (best.score < 0.36 || best.edgeScore < 0.16) return null;

    const fx = origW / hiWork.w, fy = origH / hiWork.h;
    const outQuad = orderQuad(best.quad.map(([x, y]) => [_clamp(x * fx, 0, origW), _clamp(y * fy, 0, origH)]));
    return {
      quad: outQuad,
      orientation: best.orientation,
      confidence: Math.round(_clamp(best.score, 0, 1) * 100) / 100,
      method: best.method,
    };
  }

  function detectCardQuadFromRgba(rgba, w, h) {
    return _detectCardQuadOnWork(rgba, w, h, rgba, w, h, w, h);
  }

  function detectCardQuad(b) {
    const [W, H] = dimsOf(b);
    if (!W || !H) return null;

    // Coarse pass at maxDim=320 for snappy mobile detection
    const sc1 = Math.min(1, 320 / Math.max(W, H));
    const w1 = Math.max(32, Math.round(W * sc1)), h1 = Math.max(32, Math.round(H * sc1));
    const cv1 = document.createElement("canvas"); cv1.width = w1; cv1.height = h1;
    const cx1 = cv1.getContext("2d", { willReadFrequently: true });
    cx1.drawImage(b, 0, 0, w1, h1);
    const rgba1 = cx1.getImageData(0, 0, w1, h1).data;

    // Refinement pass at maxDim=800 for razor-sharp sub-pixel corner snapping
    const sc2 = Math.min(1, 800 / Math.max(W, H));
    const w2 = Math.max(32, Math.round(W * sc2)), h2 = Math.max(32, Math.round(H * sc2));
    let rgba2 = rgba1;
    if (w2 !== w1 || h2 !== h1) {
      const cv2 = document.createElement("canvas"); cv2.width = w2; cv2.height = h2;
      const cx2 = cv2.getContext("2d", { willReadFrequently: true });
      cx2.drawImage(b, 0, 0, w2, h2);
      rgba2 = cx2.getImageData(0, 0, w2, h2).data;
    }

    const res = _detectCardQuadOnWork(rgba1, w1, h1, rgba2, w2, h2, W, H);
    if (res) return res;

    // Fallback: wrap detectCropRaw rotated/edge rect as a refined 4-corner quad
    const rc = detectCropRaw(b);
    if (rc) {
      const ca = Math.cos(rc.a), sa = Math.sin(rc.a);
      const hw = rc.w / 2, hh = rc.h / 2;
      const rawQuad = orderQuad([
        [rc.cx - hw * ca + hh * sa, rc.cy - hw * sa - hh * ca],
        [rc.cx + hw * ca + hh * sa, rc.cy + hw * sa - hh * ca],
        [rc.cx + hw * ca - hh * sa, rc.cy + hw * sa + hh * ca],
        [rc.cx - hw * ca - hh * sa, rc.cy - hw * sa + hh * ca],
      ]).map(([x, y]) => [_clamp(x, 0, W), _clamp(y, 0, H)]);
      const hiWork = _buildCardWorkFromRgba(rgba2, w2, h2);
      const ref = _refineQuadToEdges(hiWork, rawQuad.map(([x, y]) => [x * sc2, y * sc2]), 0.06, 26);
      const sc = _scoreCardQuad(hiWork, ref);
      if (sc && sc.score >= 0.34) {
        return {
          quad: orderQuad(ref.map(([x, y]) => [_clamp(x / sc2, 0, W), _clamp(y / sc2, 0, H)])),
          orientation: sc.orientation,
          confidence: Math.round(_clamp(sc.score, 0, 1) * 100) / 100,
          method: "rect-fallback",
        };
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
    detectCardQuadFromRgba,
    detectCrop,
    prepareImage,
    photosPdf,
  };
})();
