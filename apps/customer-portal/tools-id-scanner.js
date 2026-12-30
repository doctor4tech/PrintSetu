/* PrintSetu ID Card Tool — includes BOTH:
   1. Physical ID Card Scanner (Front + Back on A4 at true 85.6 x 54 mm CR80 size with auto-crop, tilt & enhance)
   2. Generic ID Card Designer (create new front/back card PDF with custom fields & photo) */
(function () {
  "use strict";

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function mount(root, { onUseFile, onNotify } = {}) {
    const S = window.PrintSetuImageStudio;
    const notify = (m, k = "info") => { if (onNotify) onNotify(m, k); };

    root.innerHTML = `
      <div class="subtabs" style="display:flex;gap:8px;margin-bottom:12px">
        <button type="button" class="tab on" id="idSubScan" style="padding:8px">📷 Scan Existing Card (A4)</button>
        <button type="button" class="tab" id="idSubMake" style="padding:8px">🪪 Design New Card</button>
      </div>

      <!-- SCAN PHYSICAL CARD (A4 CR80 85.6x54mm) -->
      <div id="idScanPane">
        <p class="muted" style="margin-top:0">Upload Front &amp; Back photos of any ID card. Even if tilted on a table, PrintSetu auto-detects edges, straightens, crops, and places both sides on A4 at exact physical size (<strong>85.6 × 54 mm</strong>).</p>
        <div class="grid2">
          <div class="slot">
            <div class="top"><b>Front side *</b><span class="acts"><button type="button" id="autoF">✨ Auto</button><button type="button" id="cropF">✂ Crop</button><button type="button" id="rotF">↻ 90°</button></span></div>
            <input type="file" id="fF" accept="image/jpeg,image/png,image/webp" style="margin-top:8px">
            <div class="fine"><span class="muted">Tilt:</span><button type="button" id="lessF">−1°</button><b id="angleF">0°</b><button type="button" id="moreF">+1°</button><button type="button" id="resetF">Reset</button></div>
          </div>
          <div class="slot">
            <div class="top"><b>Back side</b><span class="acts"><button type="button" id="autoB">✨ Auto</button><button type="button" id="cropB">✂ Crop</button><button type="button" id="rotB">↻ 90°</button></span></div>
            <input type="file" id="fB" accept="image/jpeg,image/png,image/webp" style="margin-top:8px">
            <div class="fine"><span class="muted">Tilt:</span><button type="button" id="lessB">−1°</button><b id="angleB">0°</b><button type="button" id="moreB">+1°</button><button type="button" id="resetB">Reset</button></div>
          </div>
        </div>
        <div class="row" style="margin-top:8px;align-items:center">
          <button type="button" class="tab on" id="idOrientLand" style="padding:7px 10px">▬ Landscape (85.6 × 54 mm)</button>
          <button type="button" class="tab" id="idOrientPort" style="padding:7px 10px">▮ Portrait (54 × 85.6 mm)</button>
        </div>
        <div class="row" style="margin-top:6px;align-items:center">
          <label class="chk"><input type="checkbox" id="ac" checked> Auto crop + straighten</label>
          <label class="chk"><input type="checkbox" id="enId"> ✨ Auto enhance photo</label>
        </div>
        <canvas id="idcv" width="2480" height="3508"></canvas>
        <div class="muted" style="margin-top:4px">Exact A4 sheet preview shown above (300 DPI).</div>
        <div id="idScanMsg" class="msg hidden"></div>
        <div class="grid3" style="margin-top:12px">
          <button type="button" class="btn2" id="idScanClear">🧹 Clear</button>
          <button type="button" class="btn2" id="idScanDl">⬇ Download A4 PDF</button>
          <button type="button" class="btn" id="idScanUse">🖨 Print Directly</button>
        </div>
      </div>

      <!-- DESIGN NEW GENERIC CARD -->
      <div id="idMakePane" class="hide">
        <p class="muted" style="margin-top:0">Live preview + customer-defined fields + optional photo embedded into a printable CR80 front &amp; back PDF.</p>
        <div class="grid2">
          <div><label for="id-org">Organisation Title</label><input id="id-org" value="PrintSetu Member"></div>
          <div><label for="id-name">Cardholder Name</label><input id="id-name" placeholder="Full Name"></div>
          <div><label for="id-num">ID / Ref Number</label><input id="id-num" placeholder="ID-001"></div>
          <div><label for="id-role">Role / Dept</label><input id="id-role" placeholder="Staff / Visitor"></div>
          <div><label for="id-color">Card Accent Colour</label><input id="id-color" type="color" value="#087ab7" style="height:44px;padding:4px"></div>
          <div><label for="id-photo">Photo (optional)</label><input id="id-photo" type="file" accept="image/jpeg,image/png"></div>
        </div>
        <div class="id-preview-wrap">
          <div class="id-card-face">
            <div class="id-hdr" id="idp-hdr" style="background:#087ab7">PrintSetu Member</div>
            <div class="id-body">
              <div class="id-photo-box" id="idp-photo">PHOTO</div>
              <div style="min-width:0;overflow-wrap:anywhere">
                <div id="idp-name" style="font-weight:800;font-size:14px">Cardholder</div>
                <div id="idp-num" class="muted">ID: ID-001</div>
                <div id="idp-role" class="muted">Role: Staff / Visitor</div>
              </div>
            </div>
          </div>
          <div class="id-card-face">
            <div class="id-hdr" id="idp-bhdr" style="background:#087ab7;height:14px;padding:0"></div>
            <div style="padding:12px;font-size:11.5px;display:flex;flex-direction:column;justify-content:space-between;flex:1">
              <div><strong>CARD DETAILS &amp; RETURN NOTICE</strong><p class="muted" style="margin:6px 0 0">If found, please return to the issuing organisation.</p></div>
              <div class="muted" id="idp-bref">REF: ID-001</div>
            </div>
          </div>
        </div>
        <div class="msg warn">Visual signatures or stamps are graphical marks only and are <b>not</b> cryptographic digital signatures.</div>
        <div class="grid2">
          <button type="button" class="btn2" id="idMakeDl">⬇ Download Front &amp; Back PDF</button>
          <button type="button" class="btn" id="idMakeUse">🖨 Print Directly</button>
        </div>
      </div>
    `;

    const q = (id) => root.querySelector("#" + id);
    const say = (t, k = "info") => {
      const el = q("idScanMsg");
      el.textContent = t;
      el.className = "msg " + k;
      notify(t, k);
    };

    let cardOrient = "landscape"; // "landscape" (85.6x54mm) | "portrait" (54x85.6mm)
    const setCardOrient = (o) => {
      cardOrient = o === "portrait" ? "portrait" : "landscape";
      q("idOrientLand").classList.toggle("on", cardOrient === "landscape");
      q("idOrientPort").classList.toggle("on", cardOrient === "portrait");
      renderId();
    };
    q("idOrientLand").onclick = () => setCardOrient("landscape");
    q("idOrientPort").onclick = () => setCardOrient("portrait");

    q("idSubScan").onclick = () => {
      q("idSubScan").classList.add("on"); q("idSubMake").classList.remove("on");
      q("idScanPane").classList.remove("hide"); q("idMakePane").classList.add("hide");
      renderId();
    };
    q("idSubMake").onclick = () => {
      q("idSubMake").classList.add("on"); q("idSubScan").classList.remove("on");
      q("idMakePane").classList.remove("hide"); q("idScanPane").classList.add("hide");
    };

    const slots = {
      front: { bmp: null, crop: null, quad: null, warped: null, rot: 0, enh: null, triedEnh: false },
      back: { bmp: null, crop: null, quad: null, warped: null, rot: 0, enh: null, triedEnh: false },
    };

    function drawCard(ctx, slot, x, y, w, h, auto) {
      const useWarped = auto && slot.warped;
      const baseSrc = useWarped ? slot.warped : slot.bmp;
      const src = slot.enh || baseSrc;
      const [BW, BH] = S.dimsOf(src);
      const user = ((slot.rot % 360) + 360) % 360;
      const [tw, th] = user % 180 ? [h, w] : [w, h];
      ctx.save();
      roundRect(ctx, x, y, w, h, 36);
      ctx.clip();
      ctx.translate(x + w / 2, y + h / 2);
      ctx.rotate(user * Math.PI / 180);
      if (useWarped) {
        // Fit the rectified 4-corner quad cleanly without chopping border text; stretch gently only if within 12% of CR80
        const sa = BW / BH, ta = tw / th;
        if (Math.abs(sa / ta - 1) <= 0.12) {
          ctx.drawImage(src, -tw / 2, -th / 2, tw, th);
        } else {
          const sc = Math.min(tw / BW, th / BH);
          ctx.drawImage(src, -BW * sc / 2, -BH * sc / 2, BW * sc, BH * sc);
        }
      } else if (auto && slot.crop) {
        const r = slot.crop, sa = r.w / r.h, ta = tw / th;
        let sx, sy;
        if (Math.abs(sa / ta - 1) < 0.08) { sx = tw / r.w; sy = th / r.h; }
        else { sx = sy = Math.min(tw / r.w, th / r.h); }
        ctx.scale(sx, sy); ctx.rotate(-r.a); ctx.drawImage(src, -r.cx, -r.cy, BW, BH);
      } else {
        const wantPort = cardOrient === "portrait";
        const isPort = (user % 180 ? BH / BW : BW / BH) < 1;
        const turn = wantPort !== isPort ? Math.PI / 2 : 0;
        const [pw, ph] = turn ? [BH, BW] : [BW, BH];
        const sc = Math.max(tw / pw, th / ph);
        ctx.rotate(turn); ctx.scale(sc, sc); ctx.drawImage(src, -BW / 2, -BH / 2, BW, BH);
      }
      ctx.restore();
      ctx.save();
      ctx.strokeStyle = "#9ca3af"; ctx.lineWidth = 3;
      roundRect(ctx, x, y, w, h, 36); ctx.stroke();
      ctx.restore();
    }

    function renderId() {
      const cv = q("idcv"), ctx = cv.getContext("2d"), auto = q("ac").checked;
      ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, cv.width, cv.height);
      const isPort = cardOrient === "portrait";
      const CW = isPort ? 638 : 1011;
      const CH = isPort ? 1011 : 638;
      const hasBack = Boolean(slots.back.bmp);
      const positions = isPort
        ? (hasBack
          ? [{ k: "front", x: Math.round((cv.width - CW * 2 - 140) / 2), y: 520 }, { k: "back", x: Math.round((cv.width - CW * 2 - 140) / 2) + CW + 140, y: 520 }]
          : [{ k: "front", x: Math.round((cv.width - CW) / 2), y: 520 }])
        : [{ k: "front", x: Math.round((cv.width - CW) / 2), y: 330 }, { k: "back", x: Math.round((cv.width - CW) / 2), y: 330 + CH + 160 }];

      for (const pos of positions) {
        const sl = slots[pos.k];
        if (sl.bmp && q("enId").checked && !sl.enh) {
          const base = auto && sl.warped ? sl.warped : sl.bmp;
          sl.enh = S.enhanceAuto(S.toCanvas(base));
          if (!sl.crop && !sl.warped && !sl.triedEnh) {
            sl.triedEnh = true;
            const [OW] = S.dimsOf(sl.bmp), f2 = OW / sl.enh.width, c2 = S.detectCrop(sl.enh);
            if (c2) sl.crop = { cx: c2.cx * f2, cy: c2.cy * f2, w: c2.w * f2, h: c2.h * f2, a: c2.a, confidence: c2.confidence };
          }
        }
        if (sl.bmp && !q("enId").checked) sl.enh = null;
        if (!sl.bmp) {
          if (pos.k === "front") {
            ctx.fillStyle = "#94a3b8"; ctx.font = "64px system-ui, sans-serif";
            ctx.textAlign = "center"; ctx.fillText("Upload Front ID card photo", cv.width / 2, pos.y + CH / 2);
          }
          continue;
        }
        drawCard(ctx, sl, pos.x, pos.y, CW, CH, auto);
      }
    }

    function autoDetectSlot(k, quiet = false) {
      const sl = slots[k];
      if (!sl.bmp) { if (!quiet) say("Upload a photo for this side first.", "info"); return; }
      sl.quad = null; sl.warped = null; sl.crop = null; sl.enh = null; sl.triedEnh = false;
      const sideLabel = k === "front" ? "Front" : "Back";
      // 1. Multi-strategy 4-corner perspective + edge-line detection
      const dq = S.detectCardQuad ? S.detectCardQuad(sl.bmp) : null;
      if (dq) {
        sl.quad = dq.quad;
        sl.warped = S.warpQuad(sl.bmp, dq.quad);
        const pct = Math.round((dq.confidence || 0) * 100);
        say(`${sideLabel}: 4 corners auto-detected (${pct}% match) & straightened. Tap ✂ Crop to verify/adjust.`, "ok");
        if (k === "front" && dq.orientation && dq.orientation !== cardOrient) setCardOrient(dq.orientation);
        return;
      }
      // 2. Fallback to rotated + edge-refined CR80 bounding box
      sl.crop = S.detectCrop(sl.bmp);
      if (sl.crop) {
        if (k === "front" && sl.crop.orientation && sl.crop.orientation !== cardOrient) setCardOrient(sl.crop.orientation);
        say(`${sideLabel}: Card edges detected & straightened! Tap ✂ Crop to fine-tune corners.`, "ok");
      } else if (q("ac").checked || !quiet) {
        say(`${sideLabel}: Card corners unclear — tap ✂ Crop and use ◇ 4-Corner (with zoom loupe).`, "info");
      }
    }

    async function pickSlot(k, file) {
      const sl = slots[k];
      sl.bmp = null; sl.crop = null; sl.quad = null; sl.warped = null; sl.rot = 0; sl.enh = null; sl.triedEnh = false;
      if (file) {
        if (!/^image\/(jpeg|png|webp)$/.test(file.type)) { say("Choose a JPG, PNG, or WEBP image.", "err"); }
        else {
          try {
            sl.bmp = await S.loadBitmap(file);
            autoDetectSlot(k, true);
          } catch (e) { say(e.message, "err"); }
        }
      }
      renderId();
    }

    function bindFine(key) {
      const cap = key === "front" ? "F" : "B", slot = slots[key];
      const update = () => { q("angle" + cap).textContent = (((slot.rot % 360) + 360) % 360) + "°"; renderId(); };
      q("rot" + cap).onclick = () => { slot.rot += 90; update(); };
      q("less" + cap).onclick = () => { slot.rot -= 1; update(); };
      q("more" + cap).onclick = () => { slot.rot += 1; update(); };
      q("reset" + cap).onclick = () => { slot.rot = 0; update(); };
      q("auto" + cap).onclick = () => { autoDetectSlot(key, false); q("ac").checked = true; renderId(); };
    }
    bindFine("front"); bindFine("back");

    q("fF").onchange = (e) => pickSlot("front", e.target.files[0]);
    q("fB").onchange = (e) => pickSlot("back", e.target.files[0]);
    q("ac").onchange = renderId;
    q("enId").onchange = () => { for (const k in slots) slots[k].enh = null; renderId(); };

    async function cropSlot(k) {
      const sl = slots[k];
      if (!sl.bmp) { say("Upload a photo for this side first.", "info"); return; }
      const [W, H] = S.dimsOf(sl.bmp);
      let init = null;
      if (sl.quad) {
        init = { quad: sl.quad };
      } else if (sl.crop) {
        const c = sl.crop, ca = Math.abs(Math.cos(c.a)), sa = Math.abs(Math.sin(c.a));
        const bw = c.w * ca + c.h * sa, bh = c.w * sa + c.h * ca;
        init = { x: Math.max(0, c.cx - bw / 2), y: Math.max(0, c.cy - bh / 2), w: Math.min(W, bw), h: Math.min(H, bh) };
      }
      const res = await S.cropDialog(sl.bmp, init, true, { orientation: cardOrient, allowQuad: true });
      if (!res) return;
      sl.enh = null;
      if (res.quad) {
        sl.quad = res.quad;
        sl.warped = S.warpQuad(sl.bmp, res.quad);
        sl.crop = null;
        const [ww, wh] = S.dimsOf(sl.warped);
        const detOrient = wh > ww * 1.05 ? "portrait" : "landscape";
        if (k === "front") setCardOrient(detOrient);
      } else {
        sl.quad = null; sl.warped = null;
        const port = res.h > res.w * 1.05;
        sl.crop = { cx: res.x + res.w / 2, cy: res.y + res.h / 2, w: res.w, h: res.h, a: 0, confidence: 1, orientation: port ? "portrait" : "landscape" };
        if (k === "front") setCardOrient(res.orientation || (port ? "portrait" : "landscape"));
      }
      q("ac").checked = true;
      renderId();
    }
    q("cropF").onclick = () => cropSlot("front");
    q("cropB").onclick = () => cropSlot("back");

    async function buildScanPdfBlob() {
      if (!slots.front.bmp) throw new Error("Upload at least the Front side of the ID card first.");
      renderId();
      const jpgBlob = await S.toBlob(q("idcv"), 0.93);
      const { PDFDocument } = window.PDFLib;
      const out = await PDFDocument.create();
      const img = await out.embedJpg(new Uint8Array(await jpgBlob.arrayBuffer()));
      const pg = out.addPage([595.28, 841.89]);
      pg.drawImage(img, { x: 0, y: 0, width: 595.28, height: 841.89 });
      return new Blob([await out.save()], { type: "application/pdf" });
    }

    q("idScanClear").onclick = () => {
      for (const k of ["front", "back"]) { slots[k] = { bmp: null, crop: null, quad: null, warped: null, rot: 0, enh: null, triedEnh: false }; }
      q("fF").value = ""; q("fB").value = "";
      q("angleF").textContent = "0°"; q("angleB").textContent = "0°";
      q("idScanMsg").classList.add("hidden");
      renderId();
    };
    q("idScanDl").onclick = async () => {
      try {
        const blob = await buildScanPdfBlob();
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = "ID-card" + (slots.back.bmp ? "-front-back" : "-front") + "-A4.pdf";
        a.click();
      } catch (e) { say(e.message, "err"); }
    };
    q("idScanUse").onclick = async () => {
      try {
        const blob = await buildScanPdfBlob();
        const name = "ID-card" + (slots.back.bmp ? "-front-back" : "-front") + ".pdf";
        if (onUseFile) onUseFile(new File([blob], name, { type: "application/pdf" }), { paper: "A4", color: true });
      } catch (e) { say(e.message, "err"); }
    };

    // Generic card creator
    let idPhotoBytes = null, idPhotoMime = "";
    function updateMakePreview() {
      const color = q("id-color").value || "#087ab7";
      q("idp-hdr").style.background = color; q("idp-bhdr").style.background = color;
      q("idp-hdr").textContent = q("id-org").value || "Organisation";
      q("idp-name").textContent = q("id-name").value || "Cardholder";
      q("idp-num").textContent = "ID: " + (q("id-num").value || "ID-001");
      q("idp-role").textContent = "Role: " + (q("id-role").value || "Member");
      q("idp-bref").textContent = "REF: " + (q("id-num").value || "ID-001");
    }
    ["id-org", "id-name", "id-num", "id-role", "id-color"].forEach((id) => q(id).addEventListener("input", updateMakePreview));
    q("id-photo").onchange = async () => {
      const f = q("id-photo").files[0];
      if (!f) return;
      idPhotoBytes = await f.arrayBuffer(); idPhotoMime = f.type;
      q("idp-photo").innerHTML = `<img src="${URL.createObjectURL(f)}" alt="photo">`;
    };
    async function buildMakePdfBlob() {
      const { PDFDocument, rgb, StandardFonts } = window.PDFLib;
      const doc = await PDFDocument.create();
      const font = await doc.embedFont(StandardFonts.Helvetica);
      const bold = await doc.embedFont(StandardFonts.HelveticaBold);
      const pt = 72 / 25.4, w = 85.6 * pt, h = 54 * pt;
      const hex = (q("id-color").value || "#087ab7").replace("#", "");
      const n = parseInt(hex, 16);
      const accent = rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
      const org = q("id-org").value || "Organisation";
      const fullName = q("id-name").value || "Cardholder";
      const idNum = q("id-num").value || "ID-001";
      const role = q("id-role").value || "Member";

      const front = doc.addPage([w, h]);
      front.drawRectangle({ x: 0, y: h - 28, width: w, height: 28, color: accent });
      front.drawText(org.slice(0, 38), { x: 10, y: h - 18, size: 10, font: bold, color: rgb(1, 1, 1) });
      front.drawRectangle({ x: 10, y: 22, width: 52, height: 64, borderColor: accent, borderWidth: 1 });
      if (idPhotoBytes) {
        const img = idPhotoMime === "image/png" ? await doc.embedPng(idPhotoBytes) : await doc.embedJpg(idPhotoBytes);
        front.drawImage(img, { x: 11, y: 23, width: 50, height: 62 });
      } else {
        front.drawText("PHOTO", { x: 20, y: 50, size: 7, font, color: rgb(0.45, 0.45, 0.45) });
      }
      front.drawText(fullName.slice(0, 30), { x: 72, y: h - 44, size: 11, font: bold, color: rgb(0.1, 0.1, 0.1) });
      front.drawText("ID: " + idNum.slice(0, 24), { x: 72, y: h - 58, size: 8, font, color: rgb(0.25, 0.25, 0.25) });
      front.drawText("Role: " + role.slice(0, 24), { x: 72, y: h - 70, size: 8, font, color: rgb(0.3, 0.3, 0.3) });

      const back = doc.addPage([w, h]);
      back.drawRectangle({ x: 0, y: h - 14, width: w, height: 14, color: accent });
      back.drawText("CARD DETAILS & RETURN NOTICE", { x: 10, y: h - 30, size: 8, font: bold, color: rgb(0.15, 0.15, 0.15) });
      back.drawText("If found, please return to the issuing organisation.", { x: 10, y: h - 46, size: 7.5, font, color: rgb(0.3, 0.3, 0.3) });
      back.drawText("REF: " + idNum.slice(0, 40), { x: 10, y: 18, size: 7, font, color: rgb(0.2, 0.2, 0.2) });
      return new Blob([await doc.save()], { type: "application/pdf" });
    }
    q("idMakeDl").onclick = async () => {
      const blob = await buildMakePdfBlob();
      const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "printsetu-id-card.pdf"; a.click();
    };
    q("idMakeUse").onclick = async () => {
      const blob = await buildMakePdfBlob();
      if (onUseFile) onUseFile(new File([blob], "id-card.pdf", { type: "application/pdf" }), { paper: "A4", color: true });
    };

    renderId();
  }

  window.PrintSetuIdScanner = { mount };
})();
