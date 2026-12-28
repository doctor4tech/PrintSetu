import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("PrintSetu apps include reference print-shop UX, image studio, CR80 ID scanner, embedded Print Tools, and SAMEORIGIN frame safety", () => {
  const cust = readFileSync("apps/customer-portal/index.html", "utf8");
  const studio = readFileSync("apps/customer-portal/image-studio.js", "utf8");
  const idScan = readFileSync("apps/customer-portal/tools-id-scanner.js", "utf8");
  const admin = readFileSync("apps/admin-portal/index.html", "utf8");
  const pp = readFileSync("apps/customer-portal/tools-passport.js", "utf8");
  const pdf = readFileSync("apps/customer-portal/tools-pdf.js", "utf8");
  const tpl = readFileSync("apps/customer-portal/tools-templates.js", "utf8");
  const sw = readFileSync("apps/customer-portal/sw.js", "utf8");
  const helpers = readFileSync("apps/windows-agent/src/helpers.js", "utf8");

  // PrintSetu blue palette & embedded tool mode
  assert.match(cust, /--g:#087ab7/);
  assert.match(cust, /image-studio\.js/);
  assert.match(cust, /tools-id-scanner\.js/);
  assert.match(cust, /id="toPdf"/);
  assert.match(cust, /id="en"/);
  assert.match(cust, /id="pv"/);
  assert.match(cust, /body\.tool/);
  assert.match(cust, /pdf\.worker\.min\.js/);
  assert.match(cust, /id="apiConnectBtn"/);
  assert.doesNotMatch(cust, /awaitBufferSafe/);

  // Image Studio algorithms
  assert.match(studio, /enhanceAuto/);
  assert.match(studio, /enhanceDoc/);
  assert.match(studio, /detectDocQuad/);
  assert.match(studio, /detectCrop/);
  assert.match(studio, /cropDialog/);

  // ID Card CR80 A4 Scanner + Designer
  assert.match(idScan, /PrintSetuIdScanner/);
  assert.match(idScan, /id="idcv"/);
  assert.match(idScan, /2480/);
  assert.match(idScan, /id="idSubMake"/);
  assert.match(idScan, /id="idOrientLand"/);
  assert.match(idScan, /id="idOrientPort"/);
  assert.match(idScan, /id="autoF"/);
  assert.match(studio, /detectCardQuad/);
  assert.match(studio, /orderQuad/);

  // Admin Portal disconnect card + embedded Print Tools
  assert.match(admin, /id="connect-form"/);
  assert.match(admin, /id="view-tools"/);
  assert.match(admin, /openToolFrame/);
  assert.match(helpers, /X-Frame-Options", "SAMEORIGIN"/);

  // Modular tools + SW cache
  assert.match(pp, /PrintSetuPassport/);
  assert.match(pdf, /PrintSetuPdfTools/);
  assert.match(tpl, /PrintSetuTemplates/);
  assert.match(sw, /image-studio\.js/);
  assert.match(sw, /tools-id-scanner\.js/);
});
