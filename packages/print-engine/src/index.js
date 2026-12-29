import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { AppError } from "@printsetu/shared-types";

export function isPrinterCompatible(printer, job) {
  if (!printer || printer.enabled === false || printer.enabled === 0) {
    return { compatible: false, reason: "Printer is disabled." };
  }
  if (job.is_color && !printer.supports_color) {
    return { compatible: false, reason: `Printer "${printer.name}" does not support colour printing.` };
  }
  if (job.is_duplex && !printer.supports_duplex) {
    return { compatible: false, reason: `Printer "${printer.name}" does not support duplex printing.` };
  }
  const sizes = Array.isArray(printer.supported_paper_sizes)
    ? printer.supported_paper_sizes.map((s) => String(s).toUpperCase())
    : ["A4"];
  const requestedPaper = String(job.paper_size || "A4").toUpperCase();
  if (requestedPaper !== "CUSTOM" && !sizes.includes(requestedPaper)) {
    return { compatible: false, reason: `Printer "${printer.name}" does not support paper size ${requestedPaper}.` };
  }
  return { compatible: true, reason: null };
}

/**
 * Safe, fail-closed printer selection.
 * - Filters strictly by enabled + capability compatibility.
 * - Excludes WARNING, PAUSED, OFFLINE, ERROR, UNKNOWN printers.
 * - Fails closed (returns null) if telemetry is missing/empty during auto-balancing.
 * - Orders by configured priority (lower number = higher priority), then queue length, then name.
 */
export function choosePrinterForJob({
  printers = [],
  telemetryRows = [],
  healthAvailable = false,
  job = {},
  preferredPrinterName = null,
  autoBalance = true,
  allowOverrideIncompatible = false,
}) {
  const compatible = printers.filter((p) => isPrinterCompatible(p, job).compatible);

  if (preferredPrinterName) {
    const requested = printers.find((p) => p.name === preferredPrinterName);
    if (!requested) {
      return { printer: null, reason: `Requested printer "${preferredPrinterName}" is not registered.` };
    }
    const compat = isPrinterCompatible(requested, job);
    if (!compat.compatible && !allowOverrideIncompatible) {
      return { printer: null, reason: compat.reason };
    }
    const health = telemetryRows.find((t) => t.printer_name === requested.name);
    if (healthAvailable && health && !["READY", "PRINTING"].includes(health.state)) {
      return { printer: null, reason: `Printer "${requested.name}" is currently ${health.state}.` };
    }
    return { printer: requested, reason: null };
  }

  if (!compatible.length) {
    return { printer: null, reason: "No enabled printer supports the requested job settings." };
  }

  if (autoBalance) {
    // Fail closed if telemetry is unavailable or empty
    if (!healthAvailable || !telemetryRows.length) {
      return { printer: null, reason: "Printer health telemetry unavailable; job kept queued safely." };
    }
    const telemetryByName = new Map(telemetryRows.map((row) => [row.printer_name, row]));
    const healthy = compatible
      .map((printer) => ({ printer, health: telemetryByName.get(printer.name) }))
      .filter(({ health }) => health && ["READY", "PRINTING"].includes(health.state))
      .sort((a, b) => {
        const prioDiff = (Number(a.printer.priority) || 100) - (Number(b.printer.priority) || 100);
        if (prioDiff !== 0) return prioDiff;
        const qDiff = (Number(a.health.queue_length) || 0) - (Number(b.health.queue_length) || 0);
        if (qDiff !== 0) return qDiff;
        return a.printer.name.localeCompare(b.printer.name);
      });

    if (!healthy.length) {
      return { printer: null, reason: "All compatible printers are offline, warning, errored, or unknown." };
    }
    return { printer: healthy[0].printer, reason: null };
  }

  const ordered = [...compatible].sort((a, b) => {
    const prioDiff = (Number(a.priority) || 100) - (Number(b.priority) || 100);
    return prioDiff !== 0 ? prioDiff : a.name.localeCompare(b.name);
  });
  return { printer: ordered[0], reason: null };
}

/**
 * Normalizes Windows WMI/Get-Printer telemetry rows.
 * Never fabricates numeric supply percentages — leaves them null when unavailable.
 */
export function normalizePrinterTelemetry(rawRow) {
  const name = String(rawRow?.name || rawRow?.printer_name || "").trim().slice(0, 120);
  const status = String(rawRow?.printer_status || "").toLowerCase();
  const detail = String(rawRow?.detected_error || "").toLowerCase();
  const offline = rawRow?.work_offline === true || status.includes("offline") || detail.includes("offline");
  const failed = /error|paused|stopped|out of paper|out of toner|paper jam|door open|service requested|output bin full/.test(`${status} ${detail}`);
  const warning = /low paper|low toner|toner low|paper low|low ink|ink low/.test(`${status} ${detail}`);
  const queueLength = Math.max(0, Number(rawRow?.queue_length) || 0);

  let state = "UNKNOWN";
  if (offline) state = "OFFLINE";
  else if (failed) state = "ERROR";
  else if (warning) state = "WARNING";
  else if (status.includes("paused")) state = "PAUSED";
  else if (queueLength > 0 || status.includes("print")) state = "PRINTING";
  else if (status.includes("idle") || status.includes("ready") || status.includes("normal")) state = "READY";

  const alerts = [];
  if (offline) alerts.push("OFFLINE");
  if (/out of paper/.test(detail)) alerts.push("PAPER_OUT");
  if (/paper jam/.test(detail)) alerts.push("PAPER_JAM");
  if (/low paper|paper low/.test(detail)) alerts.push("LOW_PAPER");
  if (/out of toner/.test(detail)) alerts.push("TONER_OUT");
  if (/low toner|toner low/.test(detail)) alerts.push("LOW_TONER");
  if (/low ink|ink low/.test(detail)) alerts.push("LOW_INK");
  if (/door open/.test(detail)) alerts.push("DOOR_OPEN");
  if (/output bin full/.test(detail)) alerts.push("OUTPUT_BIN_FULL");
  if (failed && alerts.length === 0) alerts.push("PRINTER_ERROR");

  // Only pass through genuine numeric driver supply levels in [0, 100]; otherwise null.
  const cleanPct = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100 ? Math.round(v) : null);

  return {
    printer_name: name,
    state,
    queue_length: queueLength,
    paper_level_percent: cleanPct(rawRow?.paper_level_percent),
    toner_level_percent: cleanPct(rawRow?.toner_level_percent),
    ink_level_percent: cleanPct(rawRow?.ink_level_percent),
    supplies_status:
      cleanPct(rawRow?.paper_level_percent) === null &&
      cleanPct(rawRow?.toner_level_percent) === null &&
      cleanPct(rawRow?.ink_level_percent) === null
        ? "Status unavailable"
        : "Driver telemetry",
    alerts,
    status_detail: [status, detail].filter(Boolean).join(" · ") || (offline ? "Offline" : "Status unavailable"),
  };
}

/**
 * Builds an argument array for SumatraPDF — never interpolates into a shell string.
 * Applies copies, color, duplex, paper size, orientation, scaling, custom scale %, page range, collate.
 */
export function buildSumatraPrintArgs(job, filePath, printerName) {
  const copies = Math.max(1, Math.min(500, Number(job.copies) || 1));
  const parts = [`${copies}x`];

  parts.push(job.is_duplex ? "duplexlong" : "simplex");
  parts.push(job.is_color ? "color" : "monochrome");

  const paperMap = {
    A4: "paper=A4",
    A3: "paper=A3",
    A5: "paper=A5",
    LEGAL: "paper=legal",
    LETTER: "paper=letter",
  };
  const paperFlag = paperMap[String(job.paper_size || "A4").toUpperCase()];
  if (paperFlag) parts.push(paperFlag);

  if (job.orientation === "landscape") parts.push("landscape");
  else if (job.orientation === "portrait") parts.push("portrait");

  const scaleMode = String(job.page_scaling || "fit").toLowerCase();
  if (scaleMode === "actual") parts.push("noscale");
  else if (scaleMode === "shrink") parts.push("shrink");
  else if (scaleMode === "custom") {
    const pct = Math.max(10, Math.min(400, Number(job.custom_scale_percent) || 100));
    parts.push(`scale=${pct}`);
  } else {
    parts.push("fit");
  }

  if (job.page_range && String(job.page_range).trim().toLowerCase() !== "all") {
    const cleanRange = String(job.page_range).replace(/[^0-9,\-]/g, "");
    if (cleanRange) parts.push(cleanRange);
  }

  if (job.collate === false) parts.push("nocollate");
  else if (copies > 1) parts.push("collate");

  return ["-print-to", printerName, "-print-settings", parts.join(","), "-silent", filePath];
}

function runExec(cmd, args, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(String(stderr || err.message || "Command failed").trim().slice(0, 300)));
      else resolve(String(stdout || ""));
    });
  });
}

export class MockPrintDriver {
  constructor({ printers = null } = {}) {
    this.printers = printers || [
      {
        name: "Mock Office Laser BW",
        model: "Simulated Mono Laser",
        supports_color: false,
        supports_duplex: true,
        supported_paper_sizes: ["A4", "LEGAL", "LETTER", "A5"],
        priority: 10,
        enabled: true,
      },
      {
        name: "Mock Studio Color Inkjet",
        model: "Simulated Color Printer",
        supports_color: true,
        supports_duplex: true,
        supported_paper_sizes: ["A4", "A3", "4X6", "5X7", "LETTER"],
        priority: 20,
        enabled: true,
      },
    ];
    this.history = [];
    this.telemetryOverrides = new Map();
    this.failNext = null;
  }

  async discoverPrinters() {
    return this.printers.map((p) => ({ ...p }));
  }

  async readTelemetry(printerNames) {
    return printerNames.map((name) => {
      const override = this.telemetryOverrides.get(name);
      if (override) return normalizePrinterTelemetry({ name, ...override });
      return normalizePrinterTelemetry({
        name,
        printer_status: "Idle",
        queue_length: 0,
        paper_level_percent: null,
        toner_level_percent: null,
        ink_level_percent: null,
      });
    });
  }

  setTelemetryOverride(printerName, override) {
    if (!override) this.telemetryOverrides.delete(printerName);
    else this.telemetryOverrides.set(printerName, override);
  }

  async printJob(job, filePath, printerName) {
    const args = buildSumatraPrintArgs(job, filePath, printerName);
    if (this.failNext) {
      const msg = this.failNext;
      this.failNext = null;
      throw new AppError("PRINT_FAILED", msg, 500);
    }
    const record = {
      job_id: job.id,
      printer_name: printerName,
      file_path: filePath,
      args,
      printed_at: new Date().toISOString(),
    };
    this.history.push(record);
    return { ok: true, driver: "mock", args };
  }
}

const VIRTUAL_PRINTER_NAME_RE = /(?:^fax(?:\s*\(copy\s*\d+\))?$|\bmicrosoft print to pdf\b|\bmicrosoft xps document writer\b|\bxps document writer\b|\bsend to onenote\b|\bonenote(?:\s*\(desktop\)|\s*for windows(?:\s*\d+)?|\s*\d+)?\b|\bmicrosoft shared fax\b|\bpc[-\s]?fax\b|\blan[-\s]?fax\b|\badobe pdf\b|\bfoxit.*pdf\b|\bcutepdf\b|\bpdfcreator\b|\bbullzip\b|\bdopdf\b|\bprimopdf\b|\bnitro pdf\b|\banydesk printer\b|\bteamviewer printer\b|\bsnagit\b|\bwebex document loader\b|\bevernote\b|\bpdf writer\b|\bpdf printer\b|\bvirtual printer\b)/i;
const VIRTUAL_PRINTER_PORT_RE = /^(?:PORTPROMPT:|FILE:|SHRFAX:|XPSPORT:|NUL:|ADOBEPDF:|FOXIT|PDFCREATOR|ONENOTE|MICROSOFT\.OFFICE\.ONENOTE)/i;

/**
 * Returns true for software/virtual printers (e.g. Microsoft Print to PDF,
 * Send To OneNote 16, XPS Document Writer, Fax, PDF writers) so only real
 * connected physical printers are shown and routed jobs.
 */
export function isVirtualPrinter(printer) {
  if (!printer) return false;
  if (typeof printer === "string") return VIRTUAL_PRINTER_NAME_RE.test(printer.trim());
  const name = String(printer.name || printer.Name || printer.printer_name || "").trim();
  const driver = String(printer.model || printer.driver || printer.DriverName || "").trim();
  const port = String(printer.port || printer.port_name || printer.PortName || "").trim();
  if (name && VIRTUAL_PRINTER_NAME_RE.test(name)) return true;
  if (driver && VIRTUAL_PRINTER_NAME_RE.test(driver)) return true;
  if (port && VIRTUAL_PRINTER_PORT_RE.test(port)) return true;
  return false;
}

export class WindowsPrintDriver {
  constructor({ sumatraPath = "SumatraPDF.exe" } = {}) {
    this.sumatraPath = sumatraPath;
  }

  async discoverPrinters() {
    if (process.platform !== "win32") {
      throw new AppError("UNSUPPORTED_PLATFORM", "Windows printer discovery requires Windows.", 501);
    }
    const ps = "Get-Printer | Select-Object Name,DriverName,PortName | ConvertTo-Json -Compress";
    const out = await runExec("powershell.exe", ["-NoProfile", "-Command", ps], 20000);
    const parsed = out.trim() ? JSON.parse(out) : [];
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    return rows
      .filter((r) => r && r.Name && !isVirtualPrinter({ name: r.Name, driver: r.DriverName, port: r.PortName }))
      .map((r, idx) => ({
        name: String(r.Name),
        model: String(r.DriverName || "Windows Printer"),
        supports_color: /color|colour|inkjet|pixma|ecotank|laserjet pro.*c/i.test(`${r.Name} ${r.DriverName}`),
        supports_duplex: /duplex|d\b/i.test(`${r.Name} ${r.DriverName}`),
        supported_paper_sizes: ["A4", "LETTER", "LEGAL"],
        priority: (idx + 1) * 10,
        enabled: true,
      }));
  }

  async readTelemetry(printerNames) {
    if (process.platform !== "win32") return [];
    const realNames = (printerNames || []).filter((n) => n && !isVirtualPrinter(n));
    if (!realNames.length) return [];
    const script = "$wmi = Get-CimInstance Win32_Printer -ErrorAction SilentlyContinue; Get-Printer | ForEach-Object { $p = $_; $n = @(Get-PrintJob -PrinterName $p.Name -ErrorAction SilentlyContinue).Count; $w = $wmi | Where-Object { $_.Name -eq $p.Name } | Select-Object -First 1; $err = [int]($w.DetectedErrorState); $detail = @{ 3 = 'Low paper'; 4 = 'Out of paper'; 5 = 'Low toner'; 6 = 'Out of toner'; 7 = 'Door open'; 8 = 'Paper jam'; 9 = 'Offline'; 10 = 'Service requested'; 11 = 'Output bin full' }[$err]; $printerStatus = 'Unknown'; if ($w) { $wmiStatus = [int]$w.PrinterStatus; $mappedStatus = @{ 3 = 'Idle'; 4 = 'Printing'; 5 = 'Warmup'; 6 = 'Stopped Printing'; 7 = 'Offline' }[$wmiStatus]; if (-not $mappedStatus) { $mappedStatus = 'Unknown' }; $printerStatus = $mappedStatus }; [pscustomobject]@{ name = $p.Name; printer_status = $printerStatus; work_offline = [bool]$p.WorkOffline; detected_error = [string]$detail; queue_length = [int]$n } } | ConvertTo-Json -Compress";
    try {
      const out = await runExec("powershell.exe", ["-NoProfile", "-Command", script], 20000);
      const parsed = out.trim() ? JSON.parse(out) : [];
      const rows = Array.isArray(parsed) ? parsed : [parsed];
      return rows
        .filter((r) => realNames.includes(String(r.name)))
        .map((r) => normalizePrinterTelemetry(r));
    } catch {
      return realNames.map((name) =>
        normalizePrinterTelemetry({ name, printer_status: "Unknown", detected_error: "" }),
      );
    }
  }

  async printJob(job, filePath, printerName) {
    if (process.platform !== "win32") {
      throw new AppError("UNSUPPORTED_PLATFORM", "Windows printing requires Windows.", 501);
    }
    if (!existsSync(this.sumatraPath)) {
      throw new AppError("SUMATRA_MISSING", `SumatraPDF not found at ${this.sumatraPath}.`, 500);
    }
    const args = buildSumatraPrintArgs(job, filePath, printerName);
    await runExec(this.sumatraPath, args, 120000);
    return { ok: true, driver: "windows-sumatra", args };
  }
}
