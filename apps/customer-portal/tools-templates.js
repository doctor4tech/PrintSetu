/* Generic Document Templates — Resume, Affidavit, Certificate (A4 PDF via pdf-lib, zero school dependency). */
(function () {
  "use strict";

  async function buildTemplatePdf(kind, f) {
    const { PDFDocument, StandardFonts, rgb } = window.PDFLib;
    const doc = await PDFDocument.create();
    const page = doc.addPage([595.28, 841.89]); // A4
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const bold = await doc.embedFont(StandardFonts.HelveticaBold);
    const accent = rgb(8 / 255, 122 / 255, 183 / 255);
    let y = 785;

    const line = (text, opts = {}) => {
      page.drawText(String(text || ""), {
        x: opts.x ?? 52,
        y,
        size: opts.size ?? 11,
        font: opts.bold ? bold : font,
        color: opts.color ?? rgb(0.1, 0.1, 0.1),
        maxWidth: opts.maxWidth ?? 490,
        lineHeight: (opts.size ?? 11) * 1.45,
      });
      y -= opts.gap ?? (opts.size ?? 11) * 1.8;
    };

    if (kind === "resume") {
      page.drawRectangle({ x: 0, y: 760, width: 595.28, height: 82, color: accent });
      page.drawText((f.title || "Your Name").slice(0, 50), { x: 52, y: 800, size: 22, font: bold, color: rgb(1, 1, 1) });
      page.drawText((f.contact || "Phone · Email · City").slice(0, 90), { x: 52, y: 778, size: 10.5, font, color: rgb(0.9, 1, 1) });
      y = 720;
      line("SUMMARY", { bold: true, color: accent, size: 12, gap: 18 });
      line(f.body1 || "Motivated professional seeking to contribute skills in a growth-oriented team.", { gap: 48 });
      line("EXPERIENCE / SKILLS", { bold: true, color: accent, size: 12, gap: 18 });
      line(f.body2 || "List key roles, projects, tools, or achievements here.", { gap: 68 });
      line("EDUCATION", { bold: true, color: accent, size: 12, gap: 18 });
      line(f.body3 || "Degree / Institution / Year", { gap: 36 });
    } else if (kind === "affidavit") {
      line("SELF-DECLARATION / AFFIDAVIT", { bold: true, size: 16, color: accent, gap: 30 });
      line(`I, ${f.title || "_____________________"}, contact ${f.contact || "________________"}, do hereby solemnly affirm and declare as under:`, { gap: 42 });
      line("1. " + (f.body1 || "That the statements made above are true and correct to the best of my knowledge."), { gap: 48 });
      line("2. " + (f.body2 || "That this declaration is submitted for official verification purposes."), { gap: 48 });
      line("3. " + (f.body3 || "That nothing material has been concealed herein."), { gap: 60 });
      line("Date: ____________________          Signature: ________________________", { gap: 20 });
    } else {
      page.drawRectangle({ x: 32, y: 32, width: 531, height: 778, borderColor: accent, borderWidth: 2 });
      line(f.contact || "ORGANISATION NAME", { bold: true, size: 15, color: accent, gap: 28 });
      line("BONAFIDE / PARTICIPATION CERTIFICATE", { bold: true, size: 18, gap: 34 });
      line(`This is to certify that ${f.title || "_____________________"}`, { bold: true, size: 13, gap: 28 });
      line(f.body1 || "has fulfilled the stated requirements and is issued this certificate for official reference.", { gap: 50 });
      line(f.body2 || "Additional remarks / reference number.", { gap: 60 });
      line("Issued on: " + new Date().toLocaleDateString() + "          Authorised Signatory: _________________", { gap: 20 });
    }

    return new Blob([await doc.save()], { type: "application/pdf" });
  }

  function mount(root, { onUseFile } = {}) {
    root.innerHTML = `
      <h2 style="margin-top:0">Document Templates (A4 PDF)</h2>
      <p class="muted">Fill a quick form to generate a clean, ready-to-print A4 PDF completely on your device.</p>
      <label for="tpl-kind">Template Type</label>
      <select id="tpl-kind">
        <option value="resume">Resume / CV</option>
        <option value="affidavit">Self-Declaration / Affidavit</option>
        <option value="certificate">Generic Certificate</option>
      </select>
      <div class="grid2">
        <div><label for="tpl-title">Full Name</label><input id="tpl-title" placeholder="Full Name"></div>
        <div><label for="tpl-contact">Contact / Organisation</label><input id="tpl-contact" placeholder="Phone · Email · City"></div>
      </div>
      <label for="tpl-b1">Section 1 / Summary / Main Statement</label>
      <textarea id="tpl-b1" rows="3"></textarea>
      <label for="tpl-b2">Section 2 / Experience / Declaration Point 2</label>
      <textarea id="tpl-b2" rows="3"></textarea>
      <label for="tpl-b3">Section 3 / Education / Additional Note</label>
      <textarea id="tpl-b3" rows="2"></textarea>
      <div class="grid2" style="margin-top:12px">
        <button type="button" class="btn" id="tpl-dl">Download A4 PDF</button>
        <button type="button" class="btn sec" id="tpl-use">🖨 Print Directly</button>
      </div>
    `;
    const q = (id) => root.querySelector("#" + id);
    const readFields = () => ({
      title: q("tpl-title").value.trim(),
      contact: q("tpl-contact").value.trim(),
      body1: q("tpl-b1").value.trim(),
      body2: q("tpl-b2").value.trim(),
      body3: q("tpl-b3").value.trim(),
    });
    q("tpl-dl").onclick = async () => {
      const kind = q("tpl-kind").value;
      const blob = await buildTemplatePdf(kind, readFields());
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `printsetu-${kind}.pdf`;
      a.click();
    };
    q("tpl-use").onclick = async () => {
      const kind = q("tpl-kind").value;
      const blob = await buildTemplatePdf(kind, readFields());
      if (typeof onUseFile === "function") onUseFile(new File([blob], `printsetu-${kind}.pdf`, { type: "application/pdf" }), { paper: "A4", color: false });
    };
  }

  window.PrintSetuTemplates = { mount };
})();
