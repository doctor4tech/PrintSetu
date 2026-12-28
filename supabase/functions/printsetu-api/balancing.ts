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
  const validPool = [...new Set(args.pool.filter((name) => typeof name === "string" && args.installed.includes(name)))];
  if (args.requestedPrinter && args.installed.includes(args.requestedPrinter)) {
    const row = args.healthRows.find((r) => r.printer_name === args.requestedPrinter);
    if (!args.healthAvailable || !row || ["READY", "PRINTING"].includes(row.state)) {
      return args.requestedPrinter;
    }
    return null;
  }
  const candidates = validPool.length ? validPool : args.installed;
  if (!candidates.length) return null;

  if (args.autoBalance && candidates.length > 1) {
    if (!args.healthAvailable || !args.healthRows.length) return null;
    const healthy = args.healthRows
      .filter((r) => candidates.includes(r.printer_name) && ["READY", "PRINTING"].includes(r.state))
      .sort((a, b) => (Number(a.queue_length) || 0) - (Number(b.queue_length) || 0) || a.printer_name.localeCompare(b.printer_name));
    return healthy[0]?.printer_name || null;
  }
  return candidates[0];
}
