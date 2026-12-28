import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import {
  validateUploadFile,
  mergePdfs,
  extractPdfPages,
  rotatePdfPages,
  calculatePassportSheetLayout,
  renderIdCardPdf,
} from "@printsetu/document-processing";
import { openDatabase } from "@printsetu/database";
import { reconcileInterruptedJobs, computeBackoffMs } from "@printsetu/synchronization";

test("upload validation accepts valid PDF and rejects disguised executables", async () => {
  const doc = await PDFDocument.create();
  doc.addPage();
  const pdf = await doc.save();
  const ok = validateUploadFile({ fileName: "../invoice.pdf", mimeType: "application/pdf", bytes: pdf });
  assert.equal(ok.safeName, "invoice.pdf");

  // MZ header disguised as PDF
  const fakeExe = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03]);
  assert.throws(() => validateUploadFile({ fileName: "doc.pdf", mimeType: "application/pdf", bytes: fakeExe }));
  assert.throws(() => validateUploadFile({ fileName: "run.exe", mimeType: "application/pdf", bytes: pdf }));
});

test("PDF merge, extract, rotate and generic ID card generation work end to end", async () => {
  const d1 = await PDFDocument.create(); d1.addPage(); d1.addPage();
  const d2 = await PDFDocument.create(); d2.addPage();
  const merged = await mergePdfs([await d1.save(), await d2.save()]);
  assert.equal((await PDFDocument.load(merged)).getPageCount(), 3);

  const extracted = await extractPdfPages(merged, [1, 3]);
  assert.equal((await PDFDocument.load(extracted)).getPageCount(), 2);

  const rotated = await rotatePdfPages(extracted, 90);
  assert.equal((await PDFDocument.load(rotated)).getPage(0).getRotation().angle, 90);

  const layout = calculatePassportSheetLayout({ photoWidthMm: 35, photoHeightMm: 45, paperSize: "A4" });
  assert.ok(layout.maxPhotosPerSheet >= 20);

  const idPdf = await renderIdCardPdf({
    templateName: "Visitor Pass",
    includeBack: true,
    records: [{ organization: "Acme Corp", full_name: "Priya Sharma", id_number: "V-101", fields: { Dept: "Ops" } }],
  });
  assert.equal((await PDFDocument.load(idPdf)).getPageCount(), 2);
});

test("crash recovery marks interrupted PRINTING jobs as RECONCILE_REQUIRED instead of auto-reprinting", () => {
  const db = openDatabase(":memory:");
  const now = new Date().toISOString();
  db.prepare("INSERT INTO businesses (id,name,slug,created_at,updated_at) VALUES ('b1','Shop','shop',?,?)").run(now, now);
  db.prepare("INSERT INTO branches (id,business_id,name,code,pricing_config_json,created_at,updated_at) VALUES ('br1','b1','Main','MAIN','{}',?,?)").run(now, now);
  db.prepare(
    "INSERT INTO orders (id,business_id,branch_id,token_number,source_type,status,pricing_snapshot_json,created_at,updated_at) VALUES ('o1','b1','br1','MAIN-0001','CUSTOMER_UPLOAD','PRINTING','{}',?,?)",
  ).run(now, now);
  db.prepare(
    "INSERT INTO print_jobs (id,business_id,branch_id,order_id,status,created_at,updated_at) VALUES ('j1','b1','br1','o1','PRINTING',?,?)",
  ).run(now, now);

  const reconciled = reconcileInterruptedJobs(db);
  assert.equal(reconciled.length, 1);
  assert.equal(db.prepare("SELECT status FROM print_jobs WHERE id='j1'").get().status, "RECONCILE_REQUIRED");
  assert.equal(db.prepare("SELECT status FROM orders WHERE id='o1'").get().status, "PROCESSING");
  assert.ok(computeBackoffMs(2) > computeBackoffMs(0));
  db.close();
});
