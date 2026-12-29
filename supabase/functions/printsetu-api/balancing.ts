export type PrinterHealthRow = {
  printer_name: string;
  state: string;
  queue_length?: number | null;
};

/**
 * Fail-closed printer selector:
 * - Only READY and PRINTING printers are eligible (excludes WARNING, PAUSED, OFFLINE, ERROR, UNKNOWN).
 * - Returns null if telemetry is missing/empty when auto-balancing is enabled.
 */
export function choosePrinterForJob(args: {
  pool: string[];
  installed: string[];
  autoBalance: boolean;
  healthRows: PrinterHealthRow[];
  healthAvailable: boolean;
  requestedPrinter?: string | null;
}): string | null {
  const configuredPool = [...new Set((args.pool || []).filter((name) => typeof name === "string" && name.trim()).map((n) => n.trim()))];
  const validPool = configuredPool.filter((name) => args.installed.includes(name));
  if (args.requestedPrinter && args.installed.includes(args.requestedPrinter)) {
    const row = args.healthRows.find((r) => r.printer_name === args.requestedPrinter);
    if (!args.healthAvailable || !row || ["READY", "PRINTING"].includes(row.state)) {
      return args.requestedPrinter;
    }
    return null;
  }
  // If the shop explicitly assigned printers for this color mode (e.g. Color-only or B&W-only),
  // NEVER fall back to an unassigned printer (prevents printing Color on a B&W laser or wasting color ink on B&W).
  if (configuredPool.length > 0 && validPool.length === 0) return null;

  const candidates = validPool.length ? validPool : args.installed;
  if (!candidates.length) return null;

  if (args.autoBalance && candidates.length > 1) {
    if (!args.healthAvailable || !args.healthRows.length) return null;
    const healthy = args.healthRows
      .filter((r) => candidates.includes(r.printer_name) && ["READY", "PRINTING"].includes(r.state))
      .sort((a, b) => (Number(a.queue_length) || 0) - (Number(b.queue_length) || 0) || a.printer_name.localeCompare(b.printer_name));
    return healthy[0]?.printer_name || null;
  }
  if (configuredPool.length > 0 && args.healthAvailable && args.healthRows.length) {
    const healthy = candidates.filter((name) => {
      const row = args.healthRows.find((r) => r.printer_name === name);
      return !row || ["READY", "PRINTING"].includes(row.state);
    });
    return healthy[0] || null;
  }
  return candidates[0];
}
