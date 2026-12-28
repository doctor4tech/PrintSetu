import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("PWA screenshot fixes: admin connect screen, PDF auto page-count & preview, interactive tools", () => {
  const cust = readFileSync("apps/customer-portal/index.html", "utf8");
  const admin = readFileSync("apps/admin-portal/index.html", "utf8");
  const pp = readFileSync("apps/customer-portal/tools-passport.js", "utf8");
  const pdf = readFileSync("apps/customer-portal/tools-pdf.js", "utf8");
  const tpl = readFileSync("apps/customer-portal/tools-templates.js", "utf8");
  const sw = readFileSync("apps/customer-portal/sw.js", "utf8");

  // Admin portal shows connect screen instead of broken login when unreachable or static host
  assert.match(admin, /id="connect-form"/);
  assert.match(admin, /IS_STATIC_HOST/);
  assert.match(admin, /showConnectScreen/);

  // Customer portal mobile layout & PDF inspection
  assert.match(cust, /\.tabs\{display:flex;flex-wrap:wrap/);
  assert.match(cust, /pdf\.min\.js/);
  assert.match(cust, /pdf\.worker\.min\.js/);
  assert.match(cust, /PDFDocument\.load/);
  assert.match(cust, /id="clear-file"/);
  assert.match(cust, /id="api-connect-btn"/);
  assert.match(cust, /id="id-photo"/);

  // Modular tools
  assert.match(pp, /PrintSetuPassport/);
  assert.match(pp, /buildSheetPdf/);
  assert.match(pdf, /PrintSetuPdfTools/);
  assert.match(pdf, /mergeSelected/);
  assert.match(tpl, /PrintSetuTemplates/);
  assert.match(sw, /tools-passport\.js/);
  assert.match(sw, /tools-pdf\.js/);
  assert.match(sw, /tools-templates\.js/);
});
