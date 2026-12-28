/* Client-side PDF Utilities — Extract, Split, Rotate, Merge using vendored pdf-lib. */
(function () {
  "use strict";

  function parseRange(str, total) {
    const raw = String(str || "").trim();
    if (!raw || raw.toLowerCase() === "all") return Array.from({ length: total }, (_, i) => i + 1);
    const out = new Set();
    for (const part of raw.split(",")) {
      const m = part.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
      if (!m) throw new Error('Invalid page range "' + part.trim() + '".');
      const s = Number(m[1]), e = m[2] ? Number(m[2]) : s;
      if (s < 1 || e < s || e > total) throw new Error("Page range out of bounds (1-" + total + ").");
      for (let i = s; i <= e; i++) out.add(i);
    }
    return [...out].sort((a, b) => a - b);
  }

  function downloadBlob(blob, name) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  function mount(root, { onUseFile } = {}) {
    root.innerHTML = `
      <h2 style="margin-top:0">PDF Utilities (On-Device)</h2>
      <p class="muted">Extract, split, rotate, or merge PDFs directly inside your browser using <code>pdf-lib</code>. Files stay private on your device.</p>

      <h3 style="margin:14px 0 6px;font-size:15px">1. Extract / Rotate Pages</h3>
      <div class="drop" id="pdf-drop" style="padding:14px">
        <strong id="pdf-flabel">Tap to choose a PDF</strong>
        <p class="muted" id="pdf-meta" style="margin:4px 0 0">Page count &amp; size will appear automatically.</p>
        <input type="file" id="pdf-single" class="hidden" accept="application/pdf,.pdf">
      </div>
      <div class="grid2">
        <div><label for="pdf-range">Pages to Extract / Rotate</label><input id="pdf-range" placeholder="all or e.g. 1-3, 5"></div>
        <div><label for="pdf-rot">Rotation Angle</label><select id="pdf-rot"><option value="0">Keep original</option><option value="90">90° Clockwise</option><option value="180">180°</option><option value="270">270° (90° CCW)</option></select></div>
      </div>
      <div class="grid2" style="margin-top:10px">
        <button type="button" class="btn" id="pdf-run">Download Processed PDF</button>
        <button type="button" class="btn sec" id="pdf-use">Use in Upload &amp; Print</button>
      </div>

      <hr style="border:0;border-top:1px solid #e2e8f0;margin:18px 0">

      <h3 style="margin:0 0 6px;font-size:15px">2. Merge Multiple PDFs</h3>
      <input type="file" id="pdf-multi" multiple accept="application/pdf,.pdf">
      <div id="pdf-merge-list" class="muted" style="margin:6px 0">Select 2 or more PDFs to merge in order.</div>
      <div class="grid2" style="margin-top:8px">
        <button type="button" class="btn" id="pdf-merge-dl">Merge &amp; Download PDF</button>
        <button type="button" class="btn sec" id="pdf-merge-use">Merge &amp; Use for Print</button>
      </div>

      <div id="pdf-msg" class="msg hidden" style="margin-top:12px"></div>
      <div class="msg warn" style="margin-top:12px;margin-bottom:0">Visual signatures/stamps are graphical marks only and are <b>not</b> legally equivalent to cryptographic PKCS#7/PAdES digital signatures.</div>
    `;

    const q = (id) => root.querySelector("#" + id);
    let singleFile = null;
    let singleBytes = null;
    let singlePages = 0;

    function msg(text, kind = "ok") {
      const el = q("pdf-msg");
      el.textContent = text;
      el.className = "msg " + kind;
    }

    q("pdf-drop").onclick = () => q("pdf-single").click();
    q("pdf-single").onchange = async () => {
      const f = q("pdf-single").files[0];
      if (!f) return;
      try {
        singleFile = f;
        singleBytes = await f.arrayBuffer();
        const doc = await window.PDFLib.PDFDocument.load(singleBytes, { ignoreEncryption: false });
        singlePages = doc.getPageCount();
        q("pdf-flabel").textContent = f.name;
        q("pdf-meta").textContent = `${singlePages} page(s) · ${(f.size / 1024).toFixed(1)} KB`;
        msg(`Loaded "${f.name}" (${singlePages} pages).`, "ok");
      } catch (e) {
        singleFile = null; singleBytes = null; singlePages = 0;
        msg("Could not read PDF (corrupt or password-protected): " + e.message, "err");
      }
    };

    async function processSingle() {
      if (!singleBytes) throw new Error("Choose a PDF first.");
      const { PDFDocument, degrees } = window.PDFLib;
      const src = await PDFDocument.load(singleBytes);
      const selected = parseRange(q("pdf-range").value, src.getPageCount());
      const angle = Number(q("pdf-rot").value) || 0;
      const out = await PDFDocument.create();
      const copied = await out.copyPages(src, selected.map((p) => p - 1));
      for (const page of copied) {
        if (angle) page.setRotation(degrees((page.getRotation().angle + angle) % 360));
        out.addPage(page);
      }
      return new Blob([await out.save()], { type: "application/pdf" });
    }

    q("pdf-run").onclick = async () => {
      try {
        const blob = await processSingle();
        downloadBlob(blob, "processed-" + (singleFile?.name || "document.pdf"));
        msg("Processed PDF downloaded.", "ok");
      } catch (e) { msg(e.message, "err"); }
    };
    q("pdf-use").onclick = async () => {
      try {
        const blob = await processSingle();
        if (typeof onUseFile === "function") onUseFile(new File([blob], "processed-" + (singleFile?.name || "document.pdf"), { type: "application/pdf" }));
      } catch (e) { msg(e.message, "err"); }
    };

    q("pdf-multi").onchange = () => {
      const files = [...q("pdf-multi").files];
      q("pdf-merge-list").textContent = files.length ? files.map((f, i) => `${i + 1}. ${f.name}`).join(" · ") : "Select 2 or more PDFs.";
    };

    async function mergeSelected() {
      const files = [...q("pdf-multi").files];
      if (files.length < 2) throw new Error("Select at least 2 PDF files to merge.");
      const { PDFDocument } = window.PDFLib;
      const out = await PDFDocument.create();
      for (const f of files) {
        const src = await PDFDocument.load(await f.arrayBuffer(), { ignoreEncryption: false });
        const pages = await out.copyPages(src, src.getPageIndices());
        for (const p of pages) out.addPage(p);
      }
      return { blob: new Blob([await out.save()], { type: "application/pdf" }), count: out.getPageCount() };
    }

    q("pdf-merge-dl").onclick = async () => {
      try {
        const { blob, count } = await mergeSelected();
        downloadBlob(blob, "merged-printsetu.pdf");
        msg(`Merged ${count} total pages successfully.`, "ok");
      } catch (e) { msg(e.message, "err"); }
    };
    q("pdf-merge-use").onclick = async () => {
      try {
        const { blob } = await mergeSelected();
        if (typeof onUseFile === "function") onUseFile(new File([blob], "merged-printsetu.pdf", { type: "application/pdf" }));
      } catch (e) { msg(e.message, "err"); }
    };
  }

  window.PrintSetuPdfTools = { mount };
})();
