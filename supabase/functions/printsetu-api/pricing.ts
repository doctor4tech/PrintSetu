import { PDFDocument } from "npm:pdf-lib@1.17.1";

export type ExtraService = {
  service_key: string;
  label: string;
  price_paise: number;
  price_unit: "ORDER" | "COPY" | "PAGE";
};

export const DEFAULT_RATES_PAISE: Record<string, Record<string, number>> = {
  A4: { bw_simplex: 200, bw_duplex: 300, color_simplex: 1000, color_duplex: 1800 },
  A3: { bw_simplex: 500, bw_duplex: 800, color_simplex: 2000, color_duplex: 3500 },
  A5: { bw_simplex: 150, bw_duplex: 250, color_simplex: 800, color_duplex: 1400 },
  LEGAL: { bw_simplex: 300, bw_duplex: 450, color_simplex: 1200, color_duplex: 2200 },
  LETTER: { bw_simplex: 200, bw_duplex: 300, color_simplex: 1000, color_duplex: 1800 },
  "4X6": { bw_simplex: 1500, bw_duplex: 1500, color_simplex: 2000, color_duplex: 2000 },
};

export function validateUploadedMagicBytes(mimeType: string, bytes: Uint8Array, maxBytes = 50 * 1024 * 1024): { ok: boolean; reason?: string } {
  if (!bytes || bytes.byteLength < 1) return { ok: false, reason: "Uploaded file is empty." };
  if (bytes.byteLength > maxBytes) return { ok: false, reason: "Uploaded file exceeds 50 MB limit." };
  const has = (...sig: number[]) => sig.length <= bytes.byteLength && sig.every((b, i) => bytes[i] === b);
  const asciiAt = (offset: number, s: string) =>
    offset + s.length <= bytes.byteLength && [...s].every((ch, i) => bytes[offset + i] === ch.charCodeAt(0));

  switch (mimeType) {
    case "application/pdf":
      return has(0x25, 0x50, 0x44, 0x46, 0x2d) ? { ok: true } : { ok: false, reason: "File content is not a valid PDF." };
    case "image/jpeg":
      return has(0xff, 0xd8, 0xff) ? { ok: true } : { ok: false, reason: "File content is not a valid JPEG image." };
    case "image/png":
      return has(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a) ? { ok: true } : { ok: false, reason: "File content is not a valid PNG image." };
    case "image/webp":
      return asciiAt(0, "RIFF") && asciiAt(8, "WEBP") ? { ok: true } : { ok: false, reason: "File content is not a valid WebP image." };
    case "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    case "application/vnd.openxmlformats-officedocument.presentationml.presentation":
      return (has(0x50, 0x4b, 0x03, 0x04) || has(0x50, 0x4b, 0x05, 0x06)) ? { ok: true } : { ok: false, reason: "File content is not a valid Office document." };
    case "application/msword":
    case "application/vnd.ms-powerpoint":
      return has(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1) ? { ok: true } : { ok: false, reason: "File content is not a valid legacy Office document." };
    case "text/plain": {
      const sampleLen = Math.min(bytes.byteLength, 4096);
      for (let i = 0; i < sampleLen; i++) {
        if (bytes[i] === 0x00) return { ok: false, reason: "Binary content is not allowed in plain text uploads." };
      }
      return { ok: true };
    }
    default:
      return { ok: false, reason: "Unsupported file type." };
  }
}

export async function countPdfOrImagePages(mimeType: string, bytes: Uint8Array): Promise<number | null> {
  if (mimeType === "application/pdf") {
    const pdf = await PDFDocument.load(bytes, { ignoreEncryption: false, updateMetadata: false });
    const pages = pdf.getPageCount();
    if (!Number.isSafeInteger(pages) || pages < 1 || pages > 2000) {
      throw new Error("PDF page count must be between 1 and 2000.");
    }
    return pages;
  }
  if (mimeType.startsWith("image/")) return 1;
  return null;
}

export function calculateTrustedPrice(args: {
  paperSize: string;
  isColor: boolean;
  isDuplex: boolean;
  copies: number;
  pageCount: number;
  pricingConfig?: { rates_paise?: Record<string, Record<string, number>>; tax_rate_bps?: number; minimum_order_paise?: number };
  extraServices: ExtraService[];
}) {
  const copies = Math.max(1, Math.min(500, Math.floor(args.copies || 1)));
  const pageCount = Math.max(1, Math.min(2000, Math.floor(args.pageCount || 1)));
  const paper = String(args.paperSize || "A4").toUpperCase();
  const rates = { ...DEFAULT_RATES_PAISE, ...(args.pricingConfig?.rates_paise || {}) };
  const paperRates = rates[paper] || rates.A4;
  const key = `${args.isColor ? "color" : "bw"}_${args.isDuplex ? "duplex" : "simplex"}`;
  const unitRatePaise = Number(paperRates[key] ?? 200);
  const sheets = args.isDuplex ? Math.ceil(pageCount / 2) : pageCount;
  const printSubtotal = unitRatePaise * sheets * copies;

  let extrasSubtotal = 0;
  const services = args.extraServices.map((s) => {
    const price = Math.max(0, Number(s.price_paise) || 0);
    const qty = s.price_unit === "ORDER" ? 1 : s.price_unit === "COPY" ? copies : pageCount * copies;
    const total = price * qty;
    extrasSubtotal += total;
    return { ...s, price_paise: price, quantity: qty, total_paise: total };
  });

  const subtotal = printSubtotal + extrasSubtotal;
  const minOrder = Math.max(0, Number(args.pricingConfig?.minimum_order_paise || 0));
  const taxableBase = subtotal > 0 && subtotal < minOrder ? minOrder : subtotal;
  const taxBps = Math.max(0, Math.min(5000, Number(args.pricingConfig?.tax_rate_bps || 0)));
  const taxPaise = Math.round((taxableBase * taxBps) / 10000);
  const totalPaise = taxableBase + taxPaise;

  return {
    currency: "INR",
    paper_size: paper,
    is_color: args.isColor,
    is_duplex: args.isDuplex,
    copies,
    page_count: pageCount,
    unit_rate_paise: unitRatePaise,
    print_subtotal_paise: printSubtotal,
    extra_services: services,
    extra_services_subtotal_paise: extrasSubtotal,
    subtotal_paise: subtotal,
    tax_rate_bps: taxBps,
    tax_paise: taxPaise,
    total_paise: totalPaise,
    calculated_at: new Date().toISOString(),
  };
}
