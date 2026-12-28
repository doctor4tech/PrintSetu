import { PDFDocument, degrees, rgb, StandardFonts } from "pdf-lib";
import { basename } from "node:path";
import { AppError, SUPPORTED_UPLOAD_MIME_TYPES } from "@printsetu/shared-types";

export const PASSPORT_PHOTO_PRESETS = Object.freeze([
  { id: "in_passport", country: "India", label: "India Passport (35 × 45 mm)", widthMm: 35, heightMm: 45 },
  { id: "us_passport", country: "United States", label: "US Passport / Visa (2 × 2 in)", widthMm: 50.8, heightMm: 50.8 },
  { id: "uk_eu_passport", country: "UK / EU", label: "UK / Schengen (35 × 45 mm)", widthMm: 35, heightMm: 45 },
  { id: "cn_visa", country: "China", label: "Visa (33 × 48 mm)", widthMm: 33, heightMm: 48 },
  { id: "stamp_small", country: "General", label: "Stamp Size (20 × 25 mm)", widthMm: 20, heightMm: 25 },
  { id: "photo_4x6", country: "General", label: "Photo Print 4 × 6 in", widthMm: 101.6, heightMm: 152.4 },
  { id: "custom", country: "Custom", label: "Custom Dimensions (mm)", widthMm: 35, heightMm: 45 },
]);

export const PAPER_DIMENSIONS_MM = Object.freeze({
  A4: { widthMm: 210, heightMm: 297 },
  A3: { widthMm: 297, heightMm: 420 },
  A5: { widthMm: 148, heightMm: 210 },
  "4X6": { widthMm: 101.6, heightMm: 152.4 },
  "5X7": { widthMm: 127, heightMm: 177.8 },
});

export function sanitizeFileName(rawName) {
  const base = basename(String(rawName || "document.pdf")).replace(/[^a-zA-Z0-9._\- ]/g, "_").trim();
  return (base || "document.pdf").slice(0, 120);
}

export function detectMagicMime(bytes) {
  if (!bytes || bytes.length < 4) return null;
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  // PDF: %PDF-
  if (b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) return "application/pdf";
  // PNG
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  // JPEG
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  // WEBP (RIFF....WEBP)
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) {
    return "image/webp";
  }
  // ZIP (DOCX / PPTX)
  if (b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04) return "application/zip";
  // OLE2 (DOC / PPT)
  if (b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0) return "application/x-ole";
  // Reject Windows PE / ELF / scripts
  if (b[0] === 0x4d && b[1] === 0x5a) return "application/x-msdownload";
  if (b[0] === 0x7f && b[1] === 0x45 && b[2] === 0x4c && b[3] === 0x46) return "application/x-elf";
  return null;
}

export function validateUploadFile({ fileName, mimeType, bytes, maxBytes = 50 * 1024 * 1024 }) {
  const safeName = sanitizeFileName(fileName);
  const declaredMime = String(mimeType || "").toLowerCase().split(";")[0].trim();
  if (!SUPPORTED_UPLOAD_MIME_TYPES[declaredMime]) {
    throw new AppError("UNSUPPORTED_FILE_TYPE", `Unsupported file type: ${declaredMime || "unknown"}.`, 415);
  }
  if (/\.(exe|bat|cmd|ps1|sh|js|vbs|msi|scr|com|php|py)$/i.test(safeName)) {
    throw new AppError("DISALLOWED_FILE", "Executable and script files are rejected.", 415);
  }
  const size = bytes?.byteLength ?? bytes?.length ?? 0;
  if (size <= 0) throw new AppError("EMPTY_FILE", "Uploaded file is empty.", 400);
  if (size > maxBytes) {
    throw new AppError("FILE_TOO_LARGE", `File exceeds maximum allowed size (${Math.round(maxBytes / (1024 * 1024))} MB).`, 413);
  }

  const magic = detectMagicMime(bytes);
  if (magic === "application/x-msdownload" || magic === "application/x-elf") {
    throw new AppError("MALWARE_REJECTED", "Executable binary signature detected and rejected.", 415);
  }
  if (declaredMime === "application/pdf" && magic !== "application/pdf") {
    throw new AppError("FILE_CONTENT_MISMATCH", "File declares PDF but does not have a valid PDF header.", 400);
  }
  if (["image/png", "image/jpeg", "image/webp"].includes(declaredMime) && magic !== declaredMime) {
    throw new AppError("FILE_CONTENT_MISMATCH", `File content does not match declared type ${declaredMime}.`, 400);
  }
  if (
    (declaredMime.includes("officedocument") && magic !== "application/zip") ||
    ((declaredMime === "application/msword" || declaredMime === "application/vnd.ms-powerpoint") && magic !== "application/x-ole")
  ) {
    throw new AppError("FILE_CONTENT_MISMATCH", `File content does not match declared Office document type.`, 400);
  }

  return { safeName, mimeType: declaredMime, ext: SUPPORTED_UPLOAD_MIME_TYPES[declaredMime], size };
}

export async function mergePdfs(pdfBytesArray) {
  if (!Array.isArray(pdfBytesArray) || pdfBytesArray.length < 2) {
    throw new AppError("INVALID_INPUT", "At least two PDFs are required to merge.", 400);
  }
  const out = await PDFDocument.create();
  for (const bytes of pdfBytesArray) {
    const src = await PDFDocument.load(bytes, { ignoreEncryption: false });
    const pages = await out.copyPages(src, src.getPageIndices());
    for (const page of pages) out.addPage(page);
  }
  return out.save();
}

export async function extractPdfPages(pdfBytes, pageNumbers1Based) {
  const src = await PDFDocument.load(pdfBytes, { ignoreEncryption: false });
  const total = src.getPageCount();
  const indices = pageNumbers1Based.map((p) => {
    const idx = Number(p) - 1;
    if (!Number.isInteger(idx) || idx < 0 || idx >= total) {
      throw new AppError("INVALID_PAGE_RANGE", `Page ${p} out of bounds (1-${total}).`, 400);
    }
    return idx;
  });
  const out = await PDFDocument.create();
  const copied = await out.copyPages(src, indices);
  for (const page of copied) out.addPage(page);
  return out.save();
}

export async function rotatePdfPages(pdfBytes, angleDegrees, pageNumbers1Based = null) {
  if (![90, 180, 270, -90].includes(angleDegrees)) {
    throw new AppError("INVALID_ROTATION", "Rotation angle must be 90, 180, 270, or -90 degrees.", 400);
  }
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: false });
  const pages = doc.getPages();
  const targets = pageNumbers1Based
    ? pageNumbers1Based.map((p) => p - 1)
    : pages.map((_, i) => i);
  for (const idx of targets) {
    if (pages[idx]) {
      const current = pages[idx].getRotation().angle;
      pages[idx].setRotation(degrees((current + angleDegrees + 360) % 360));
    }
  }
  return doc.save();
}

export function calculatePassportSheetLayout({
  photoWidthMm = 35,
  photoHeightMm = 45,
  paperSize = "A4",
  marginMm = 8,
  gapMm = 4,
}) {
  const paper = PAPER_DIMENSIONS_MM[String(paperSize).toUpperCase()] || PAPER_DIMENSIONS_MM.A4;
  const usableW = paper.widthMm - marginMm * 2;
  const usableH = paper.heightMm - marginMm * 2;
  const cols = Math.max(1, Math.floor((usableW + gapMm) / (photoWidthMm + gapMm)));
  const rows = Math.max(1, Math.floor((usableH + gapMm) / (photoHeightMm + gapMm)));
  return {
    paperSize,
    paperWidthMm: paper.widthMm,
    paperHeightMm: paper.heightMm,
    photoWidthMm,
    photoHeightMm,
    cols,
    rows,
    maxPhotosPerSheet: cols * rows,
    marginMm,
    gapMm,
  };
}

const MM_TO_PT = 72 / 25.4;

/**
 * Generates a generic, customer-defined ID card PDF (front + optional back) with zero school dependencies.
 */
export async function renderIdCardPdf({
  templateName = "Standard ID Card",
  widthMm = 85.6,
  heightMm = 54,
  primaryColor = "#0f766e",
  records = [],
  includeBack = true,
  backInstructions = "If found, please return to the issuing organisation.",
}) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  const hexToRgb = (hex) => {
    const clean = String(hex || "#0f766e").replace("#", "");
    const n = parseInt(clean.padEnd(6, "0").slice(0, 6), 16);
    return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
  };
  const accent = hexToRgb(primaryColor);

  const wPt = widthMm * MM_TO_PT;
  const hPt = heightMm * MM_TO_PT;

  for (const record of records) {
    const front = doc.addPage([wPt, hPt]);
    front.drawRectangle({ x: 0, y: hPt - 28, width: wPt, height: 28, color: accent });
    front.drawText(String(record.organization || templateName).slice(0, 38), {
      x: 10,
      y: hPt - 18,
      size: 10,
      font: bold,
      color: rgb(1, 1, 1),
    });

    // Photo box placeholder
    front.drawRectangle({ x: 10, y: 22, width: 52, height: 64, borderColor: accent, borderWidth: 1 });
    front.drawText("PHOTO", { x: 20, y: 50, size: 7, font, color: rgb(0.45, 0.45, 0.45) });

    let y = hPt - 44;
    front.drawText(String(record.full_name || "Cardholder").slice(0, 30), { x: 72, y, size: 11, font: bold, color: rgb(0.1, 0.1, 0.1) });
    y -= 14;
    if (record.id_number) {
      front.drawText(`ID: ${String(record.id_number).slice(0, 24)}`, { x: 72, y, size: 8, font, color: rgb(0.25, 0.25, 0.25) });
      y -= 12;
    }
    const fields = record.fields && typeof record.fields === "object" ? Object.entries(record.fields) : [];
    for (const [k, v] of fields.slice(0, 5)) {
      front.drawText(`${String(k).slice(0, 14)}: ${String(v).slice(0, 24)}`, { x: 72, y, size: 7.5, font, color: rgb(0.3, 0.3, 0.3) });
      y -= 10;
    }

    if (includeBack) {
      const back = doc.addPage([wPt, hPt]);
      back.drawRectangle({ x: 0, y: hPt - 14, width: wPt, height: 14, color: accent });
      back.drawText("CARD DETAILS & RETURN NOTICE", { x: 10, y: hPt - 30, size: 8, font: bold, color: rgb(0.15, 0.15, 0.15) });
      back.drawText(String(record.back_text || backInstructions).slice(0, 120), {
        x: 10,
        y: hPt - 46,
        size: 7.5,
        font,
        color: rgb(0.3, 0.3, 0.3),
        maxWidth: wPt - 20,
        lineHeight: 10,
      });
      if (record.qr_payload) {
        back.drawText(`REF: ${String(record.qr_payload).slice(0, 40)}`, { x: 10, y: 18, size: 7, font, color: rgb(0.2, 0.2, 0.2) });
      }
    }
  }

  return doc.save();
}

/**
 * Explicit visual signature notice — distinguishes drawn visual marks from cryptographic signatures.
 */
export const SIGNATURE_CAPABILITY_NOTICE = Object.freeze({
  visual_mark: "Visual drawn signatures or stamps are graphical annotations only and are NOT legally equivalent to cryptographic digital signatures.",
  cryptographic: "Cryptographic PKCS#7 / PAdES signing requires a verified certificate authority or hardware token and is not performed automatically in the browser.",
});
