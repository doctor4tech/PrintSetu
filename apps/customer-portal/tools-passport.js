/* Interactive Passport Photo Maker — runs 100% locally in browser via Canvas + pdf-lib. */
(function () {
  "use strict";
  const PRESETS = [
    { id: "in_passport", label: "India Passport (35 × 45 mm)", w: 35, h: 45 },
    { id: "us_passport", label: "US Passport / Visa (50.8 × 50.8 mm)", w: 50.8, h: 50.8 },
    { id: "uk_eu_passport", label: "UK / Schengen (35 × 45 mm)", w: 35, h: 45 },
    { id: "cn_visa", label: "Visa (33 × 48 mm)", w: 33, h: 48 },
    { id: "stamp_small", label: "Stamp Size (20 × 25 mm)", w: 20, h: 25 },
    { id: "photo_4x6", label: "Photo Print 4 × 6 in", w: 101.6, h: 152.4 },
    { id: "custom", label: "Custom size (mm)", w: 35, h: 45 },
  ];
  const PAPERS = {
    A4: { w: 210, h: 297, label: "A4 (210 × 297 mm)" },
    "4X6": { w: 101.6, h: 152.4, label: "4 × 6 in" },
    "5X7": { w: 127, h: 177.8, label: "5 × 7 in" },
    A5: { w: 148, h: 210, label: "A5 (148 × 210 mm)" },
  };
  const BG_COLORS = [
    { hex: "#ffffff", name: "White" },
    { hex: "#2f6fd6", name: "Blue" },
    { hex: "#d93a3a", name: "Red" },
    { hex: "#e5e7eb", name: "Grey" },
  ];

  function mount(root, { onUseFile } = {}) {
    root.innerHTML = `
      <h2 style="margin-top:0">Passport Photo Maker</h2>
      <p class="muted">Upload a photo, adjust crop/zoom, pick country dimensions &amp; background, and export a print-ready sheet. Photos stay on your device until you choose to submit.</p>
      <div class="drop" id="ppm-drop" style="padding:16px">
        <strong id="ppm-flabel">Tap to upload portrait photo (JPG / PNG / WEBP)</strong>
        <input type="file" id="ppm-file" class="hidden" accept="image/jpeg,image/png,image/webp">
      </div>
      <div class="grid2">
        <div><label for="ppm-preset">Country / Size Preset</label><select id="ppm-preset">${PRESETS.map((p) => `<option value="${p.id}">${p.label}</option>`).join("")}</select></div>
        <div><label for="ppm-paper">Sheet Paper Size</label><select id="ppm-paper">${Object.entries(PAPERS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join("")}</select></div>
      </div>
      <div class="grid3 hidden" id="ppm-custom-dims">
        <div><label for="ppm-cw">Width (mm)</label><input id="ppm-cw" type="number" min="10" max="200" value="35"></div>
        <div><label for="ppm-ch">Height (mm)</label><input id="ppm-ch" type="number" min="10" max="250" value="45"></div>
        <div></div>
      </div>
      <div class="grid3">
        <div><label for="ppm-zoom">Zoom (<span id="ppm-zoom-v">1.00</span>×)</label><input id="ppm-zoom" type="range" min="1" max="6" step="0.05" value="1"></div>
        <div><label for="ppm-px">Pan Left/Right</label><input id="ppm-px" type="range" min="-100" max="100" value="0"></div>
        <div><label for="ppm-py">Pan Up/Down</label><input id="ppm-py" type="range" min="-100" max="100" value="0"></div>
      </div>
      <div class="grid2">
        <div><label for="ppm-count">Photos on Sheet</label><input id="ppm-count" type="number" min="1" max="60" value="8"></div>
        <div>
          <label>Backdrop Tint (manual fallback)</label>
          <div style="display:flex;gap:8px;margin-top:4px;flex-wrap:wrap" id="ppm-colors">
            ${BG_COLORS.map((c, i) => `<button type="button" data-hex="${c.hex}" style="padding:6px 10px;border-radius:8px;border:2px solid ${i === 0 ? "#087ab7" : "#cbd5e1"};background:${c.hex};color:${c.hex === "#2f6fd6" || c.hex === "#d93a3a" ? "#fff" : "#0f172a"};font-weight:600;cursor:pointer">${c.name}</button>`).join("")}
          </div>
        </div>
      </div>
      <label class="check"><input type="checkbox" id="ppm-border" checked> Add light cut-guide borders around each photo</label>
      <div id="ppm-info" class="msg ok hidden"></div>
      <div style="margin-top:12px;background:#e2e8f0;padding:12px;border-radius:12px;text-align:center;overflow:auto">
        <canvas id="ppm-canvas" style="max-width:100%;height:auto;background:#fff;box-shadow:0 2px 8px rgba(0,0,0,.15);border-radius:4px"></canvas>
      </div>
      <div class="grid3" style="margin-top:12px">
        <button type="button" class="btn sec" id="ppm-dl-png">Download Sheet PNG</button>
        <button type="button" class="btn" id="ppm-dl-pdf">Download Sheet PDF</button>
        <button type="button" class="btn" id="ppm-use" style="background:#0e7490">🖨 Print Directly</button>
      </div>
      <p class="muted" style="margin-bottom:0">Note: Automated AI background removal requires a server-side provider (Cloudflare/Replicate); manual backdrop fill is always available offline.</p>
    `;

    const q = (id) => root.querySelector("#" + id);
    let img = null;
    let bgHex = "#ffffff";
    const PX_PER_MM = 12; // ~305 DPI crisp zoom & print output

    function getDims() {
      const id = q("ppm-preset").value;
      const preset = PRESETS.find((p) => p.id === id) || PRESETS[0];
      if (id === "custom") {
        return { w: Math.max(10, Number(q("ppm-cw").value) || 35), h: Math.max(10, Number(q("ppm-ch").value) || 45) };
      }
      return { w: preset.w, h: preset.h };
    }

    function drawSheet() {
      const paper = PAPERS[q("ppm-paper").value] || PAPERS.A4;
      const { w: pw, h: ph } = getDims();
      const margin = 8, gap = 4;
      const cols = Math.max(1, Math.floor((paper.w - margin * 2 + gap) / (pw + gap)));
      const rows = Math.max(1, Math.floor((paper.h - margin * 2 + gap) / (ph + gap)));
      const maxSlots = cols * rows;
      const requested = Math.max(1, Math.min(maxSlots, Number(q("ppm-count").value) || 1));

      const canvas = q("ppm-canvas");
      canvas.width = Math.round(paper.w * PX_PER_MM);
      canvas.height = Math.round(paper.h * PX_PER_MM);
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      const zoom = Number(q("ppm-zoom").value) || 1;
      const panX = Number(q("ppm-px").value) / 100;
      const panY = Number(q("ppm-py").value) / 100;
      const drawBorder = q("ppm-border").checked;
      q("ppm-zoom-v").textContent = zoom.toFixed(2);

      const cellW = Math.round(pw * PX_PER_MM);
      const cellH = Math.round(ph * PX_PER_MM);
      let drawn = 0;
      for (let r = 0; r < rows && drawn < requested; r++) {
        for (let c = 0; c < cols && drawn < requested; c++) {
          const x = Math.round((margin + c * (pw + gap)) * PX_PER_MM);
          const y = Math.round((margin + r * (ph + gap)) * PX_PER_MM);
          ctx.save();
          ctx.beginPath();
          ctx.rect(x, y, cellW, cellH);
          ctx.clip();
          ctx.fillStyle = bgHex;
          ctx.fillRect(x, y, cellW, cellH);
          if (img) {
            const imgAspect = img.naturalWidth / img.naturalHeight;
            const cellAspect = cellW / cellH;
            let sw = img.naturalWidth, sh = img.naturalHeight;
            if (imgAspect > cellAspect) sw = sh * cellAspect;
            else sh = sw / cellAspect;
            sw /= zoom;
            sh /= zoom;
            const maxShiftX = (img.naturalWidth - sw) / 2;
            const maxShiftY = (img.naturalHeight - sh) / 2;
            const sx = (img.naturalWidth - sw) / 2 + panX * maxShiftX;
            const sy = (img.naturalHeight - sh) / 2 + panY * maxShiftY;
            ctx.drawImage(img, sx, sy, sw, sh, x, y, cellW, cellH);
          } else {
            ctx.fillStyle = "#94a3b8";
            ctx.font = `${Math.max(12, Math.round(cellW / 8))}px system-ui`;
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText("PHOTO", x + cellW / 2, y + cellH / 2);
          }
          ctx.restore();
          if (drawBorder) {
            ctx.strokeStyle = "#94a3b8";
            ctx.lineWidth = 2;
            ctx.strokeRect(x, y, cellW, cellH);
          }
          drawn++;
        }
      }

      const info = q("ppm-info");
      info.classList.remove("hidden");
      info.textContent = `${cols} × ${rows} grid (max ${maxSlots} per ${q("ppm-paper").value} sheet) · Showing ${drawn} photo(s) at ${pw} × ${ph} mm.`;
      return { paper, canvas };
    }

    async function buildSheetPdf() {
      const { paper, canvas } = drawSheet();
      const pngBytes = await new Promise((res) => canvas.toBlob((b) => b.arrayBuffer().then(res), "image/png"));
      const { PDFDocument } = window.PDFLib;
      const doc = await PDFDocument.create();
      const pt = 72 / 25.4;
      const page = doc.addPage([paper.w * pt, paper.h * pt]);
      const embedded = await doc.embedPng(pngBytes);
      page.drawImage(embedded, { x: 0, y: 0, width: page.getWidth(), height: page.getHeight() });
      return new Blob([await doc.save()], { type: "application/pdf" });
    }

    q("ppm-drop").onclick = () => q("ppm-file").click();
    q("ppm-file").onchange = () => {
      const f = q("ppm-file").files[0];
      if (!f) return;
      q("ppm-flabel").textContent = f.name;
      const url = URL.createObjectURL(f);
      const next = new Image();
      next.onload = () => { img = next; drawSheet(); };
      next.src = url;
    };
    q("ppm-preset").onchange = () => {
      q("ppm-custom-dims").classList.toggle("hidden", q("ppm-preset").value !== "custom");
      drawSheet();
    };
    ["ppm-paper", "ppm-cw", "ppm-ch", "ppm-zoom", "ppm-px", "ppm-py", "ppm-count", "ppm-border"].forEach((id) => {
      q(id).addEventListener("input", drawSheet);
    });
    root.querySelectorAll("#ppm-colors button").forEach((b) => {
      b.onclick = () => {
        bgHex = b.dataset.hex;
        root.querySelectorAll("#ppm-colors button").forEach((x) => { x.style.borderColor = "#cbd5e1"; });
        b.style.borderColor = "#087ab7";
        drawSheet();
      };
    });
    q("ppm-dl-png").onclick = () => {
      const a = document.createElement("a");
      a.href = q("ppm-canvas").toDataURL("image/png");
      a.download = "printsetu-passport-sheet.png";
      a.click();
    };
    q("ppm-dl-pdf").onclick = async () => {
      const blob = await buildSheetPdf();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "printsetu-passport-sheet.pdf";
      a.click();
    };
    q("ppm-use").onclick = async () => {
      const blob = await buildSheetPdf();
      if (typeof onUseFile === "function") {
        const pKey = q("ppm-paper").value;
        const paper = ["A4", "A5", "4X6"].includes(pKey) ? pKey : "A4";
        onUseFile(new File([blob], "passport-sheet.pdf", { type: "application/pdf" }), { paper, color: true });
      }
    };

    drawSheet();
  }

  window.PrintSetuPassport = { mount };
})();
