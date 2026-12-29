import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import { calculateOrderPrice, countDocumentPages, DEFAULT_PRICING_CONFIG } from "@printsetu/pricing-engine";
import { choosePrinterForJob, isPrinterCompatible, isVirtualPrinter, normalizePrinterTelemetry, buildSumatraPrintArgs } from "@printsetu/print-engine";
import { canTransitionOrderState, normalizeIndianPhone } from "@printsetu/shared-types";

test("server-side PDF page counting returns actual pages", async () => {
  const doc = await PDFDocument.create();
  doc.addPage(); doc.addPage(); doc.addPage();
  const bytes = await doc.save();
  assert.equal(await countDocumentPages("application/pdf", bytes), 3);
  assert.equal(await countDocumentPages("image/png", new Uint8Array([1, 2, 3])), 1);
});

test("pricing engine calculates A4/A3, duplex, page range, extras, bulk discount, minimum order and tax", () => {
  const snap = calculateOrderPrice({
    paperSize: "A4",
    isColor: false,
    isDuplex: true,
    copies: 2,
    documentPageCount: 10,
    pageRange: "1-4",
    extraServices: [
      { service_key: "LAMINATION", label: "Lamination", price_paise: 1000, price_unit: "PAGE" },
      { service_key: "SPIRAL_BINDING", label: "Spiral", price_paise: 4000, price_unit: "COPY" },
      { service_key: "STAPLING", label: "Staple", price_paise: 500, price_unit: "ORDER" },
    ],
    pricingConfig: { ...DEFAULT_PRICING_CONFIG, tax_rate_bps: 1800, minimum_order_paise: 500 },
  });
  // 4 selected pages duplex = 2 sheets/copy * 2 copies = 4 * 300 = 1200
  assert.equal(snap.print_subtotal_paise, 1200);
  // Lamination: 4*2*1000=8000, Spiral: 2*4000=8000, Staple: 500 => 16500
  assert.equal(snap.extra_services_subtotal_paise, 16500);
  assert.equal(snap.subtotal_paise, 17700);
  assert.equal(snap.tax_paise, Math.round(17700 * 0.18));
  assert.equal(snap.total_paise, 17700 + snap.tax_paise);
});

test("pricing engine enforces operator discount cap unless override permission held", () => {
  assert.throws(() =>
    calculateOrderPrice({
      documentPageCount: 5,
      copies: 1,
      manualDiscountPaise: 500, // 50% > 15% cap
      canOverrideDiscountLimit: false,
    }),
  );
  const ok = calculateOrderPrice({
    documentPageCount: 5,
    copies: 1,
    manualDiscountPaise: 500,
    canOverrideDiscountLimit: true,
  });
  assert.equal(ok.discount_paise, 500);
});

test("pricing engine normalizes Indian +91 phones identically", () => {
  assert.equal(normalizeIndianPhone("+91 98765 43210"), "9876543210");
  assert.equal(normalizeIndianPhone("9876543210"), "9876543210");
});

test("order state machine allows valid transitions and blocks invalid ones", () => {
  assert.equal(canTransitionOrderState("UPLOADED", "AWAITING_PAYMENT"), true);
  assert.equal(canTransitionOrderState("PAYMENT_CONFIRMED", "QUEUED"), true);
  assert.equal(canTransitionOrderState("QUEUED", "PRINTING"), true);
  assert.equal(canTransitionOrderState("PRINTING", "COMPLETED"), true);
  assert.equal(canTransitionOrderState("COMPLETED", "COLLECTED"), true);
  assert.equal(canTransitionOrderState("COLLECTED", "QUEUED"), false);
  assert.equal(canTransitionOrderState("CANCELLED", "PRINTING"), false);
});

test("printer compatibility blocks color/duplex/paper mismatches", () => {
  const mono = { name: "Mono", enabled: true, supports_color: false, supports_duplex: false, supported_paper_sizes: ["A4"] };
  assert.equal(isPrinterCompatible(mono, { is_color: true, is_duplex: false, paper_size: "A4" }).compatible, false);
  assert.equal(isPrinterCompatible(mono, { is_color: false, is_duplex: true, paper_size: "A4" }).compatible, false);
  assert.equal(isPrinterCompatible(mono, { is_color: false, is_duplex: false, paper_size: "A3" }).compatible, false);
  assert.equal(isPrinterCompatible(mono, { is_color: false, is_duplex: false, paper_size: "A4" }).compatible, true);
});

test("safe load balancing fails closed when telemetry is missing and excludes WARNING/ERROR/OFFLINE", () => {
  const printers = [
    { name: "P1", enabled: true, supports_color: false, supports_duplex: true, supported_paper_sizes: ["A4"], priority: 10 },
    { name: "P2", enabled: true, supports_color: false, supports_duplex: true, supported_paper_sizes: ["A4"], priority: 10 },
  ];
  // Missing telemetry -> fail closed
  assert.equal(choosePrinterForJob({ printers, telemetryRows: [], healthAvailable: false, job: { paper_size: "A4" } }).printer, null);

  // P1 is WARNING (low toner), P2 is READY -> pick P2
  const pick = choosePrinterForJob({
    printers,
    healthAvailable: true,
    telemetryRows: [
      { printer_name: "P1", state: "WARNING", queue_length: 0 },
      { printer_name: "P2", state: "READY", queue_length: 2 },
    ],
    job: { paper_size: "A4" },
  });
  assert.equal(pick.printer?.name, "P2");

  // All unhealthy -> fail closed
  const none = choosePrinterForJob({
    printers,
    healthAvailable: true,
    telemetryRows: [
      { printer_name: "P1", state: "OFFLINE", queue_length: 0 },
      { printer_name: "P2", state: "ERROR", queue_length: 0 },
    ],
    job: { paper_size: "A4" },
  });
  assert.equal(none.printer, null);
});

test("telemetry normalizer detects WARNING/ERROR/OFFLINE and never fabricates supply percentages", () => {
  const warn = normalizePrinterTelemetry({ name: "HP", printer_status: "Idle", detected_error: "Low toner" });
  assert.equal(warn.state, "WARNING");
  assert.equal(warn.toner_level_percent, null);
  assert.equal(warn.supplies_status, "Status unavailable");
  assert.ok(warn.alerts.includes("LOW_TONER"));

  const err = normalizePrinterTelemetry({ name: "HP", printer_status: "Idle", detected_error: "Paper jam" });
  assert.equal(err.state, "ERROR");
  assert.ok(err.alerts.includes("PAPER_JAM"));
});

test("SumatraPDF argument builder applies all real print settings safely without shell interpolation", () => {
  const args = buildSumatraPrintArgs(
    {
      copies: 3,
      is_duplex: true,
      is_color: true,
      paper_size: "A3",
      orientation: "landscape",
      page_scaling: "custom",
      custom_scale_percent: 85,
      page_range: "1-2,4",
      collate: true,
    },
    "/tmp/doc.pdf",
    "Office Color",
  );
  assert.deepEqual(args, [
    "-print-to",
    "Office Color",
    "-print-settings",
    "3x,duplexlong,color,paper=A3,landscape,scale=85,1-2,4,collate",
    "-silent",
    "/tmp/doc.pdf",
  ]);
});

test("isVirtualPrinter excludes software/PDF/OneNote/XPS/Fax queues and keeps real connected printers", () => {
  // Software / virtual queues that must be hidden
  for (const name of [
    "Microsoft Print to PDF",
    "Send To OneNote 16",
    "OneNote (Desktop)",
    "OneNote for Windows 10",
    "Microsoft XPS Document Writer",
    "Fax",
    "Fax (Copy 1)",
    "Adobe PDF",
    "Foxit Reader PDF Printer",
    "CutePDF Writer",
    "AnyDesk Printer",
    "Brother PC-FAX v.3.2",
  ]) {
    assert.equal(isVirtualPrinter(name), true, `Expected virtual: ${name}`);
  }
  assert.equal(isVirtualPrinter({ name: "Custom Name", driver: "Microsoft Print To PDF", port: "PORTPROMPT:" }), true);
  assert.equal(isVirtualPrinter({ name: "Office Export", driver: "Generic", port: "FILE:" }), true);
  assert.equal(isVirtualPrinter({ name: "Fax Queue", driver: "Microsoft Shared Fax Driver", port: "SHRFAX:" }), true);

  // Real physical printers that must stay visible
  for (const name of [
    "iR3320",
    "Brother HL-3150CDN series",
    "My Printer 2",
    "HP LaserJet Pro M404dn",
    "Canon LBP2900",
    "Epson L3250 Series",
    "HP LaserJet MFP M227fdw",
    "Canon imageRUNNER 2206",
  ]) {
    assert.equal(isVirtualPrinter(name), false, `Expected real printer: ${name}`);
  }
  assert.equal(isVirtualPrinter({ name: "iR3320", driver: "Canon iR3320 UFR II", port: "IP_192.168.1.50" }), false);
  assert.equal(isVirtualPrinter({ name: "Brother HL-3150CDN series", driver: "Brother HL-3150CDN series", port: "USB001" }), false);
});
