import { PDFDocument } from "pdf-lib";
import { AppError, parsePageRange } from "@printsetu/shared-types";

export const DEFAULT_PRICING_CONFIG = Object.freeze({
  currency: "INR",
  rates_paise: {
    A4: { bw_simplex: 200, bw_duplex: 300, color_simplex: 1000, color_duplex: 1800 },
    A3: { bw_simplex: 500, bw_duplex: 800, color_simplex: 2000, color_duplex: 3500 },
    A5: { bw_simplex: 150, bw_duplex: 250, color_simplex: 800, color_duplex: 1400 },
    LEGAL: { bw_simplex: 300, bw_duplex: 450, color_simplex: 1200, color_duplex: 2200 },
    LETTER: { bw_simplex: 200, bw_duplex: 300, color_simplex: 1000, color_duplex: 1800 },
    "4X6": { bw_simplex: 1500, bw_duplex: 1500, color_simplex: 2000, color_duplex: 2000 },
    "5X7": { bw_simplex: 2500, bw_duplex: 2500, color_simplex: 3500, color_duplex: 3500 },
    CUSTOM: { bw_simplex: 300, bw_duplex: 500, color_simplex: 1500, color_duplex: 2500 },
  },
  service_flat_paise: {
    COUNTER_PHOTOCOPY_BW: 200,
    COUNTER_PHOTOCOPY_COLOR: 1000,
    PASSPORT_PHOTO_SHEET: 4000,
    ID_CARD_SINGLE: 5000,
    ID_CARD_DUPLEX: 8000,
    SCAN_PAGE: 500,
    DOC_PROCESSING: 1000,
  },
  minimum_order_paise: 0,
  tax_rate_bps: 0, // basis points, e.g. 1800 = 18%
  bulk_discount: {
    enabled: false,
    min_pages: 50,
    discount_bps: 1000, // 10%
  },
  max_operator_discount_bps: 1500, // 15% cap for operators without override permission
});

export async function countDocumentPages(mimeType, bytes) {
  if (mimeType === "application/pdf") {
    try {
      const pdf = await PDFDocument.load(bytes, { ignoreEncryption: false, updateMetadata: false });
      const pages = pdf.getPageCount();
      if (!Number.isSafeInteger(pages) || pages < 1 || pages > 2000) {
        throw new AppError("INVALID_PAGE_COUNT", "PDF page count is outside the supported range (1-2000).", 400);
      }
      return pages;
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError("INVALID_PDF", "PDF could not be read or is password-protected/corrupt.", 400);
    }
  }
  if (typeof mimeType === "string" && mimeType.startsWith("image/")) return 1;
  if (mimeType === "text/plain") {
    const text = Buffer.from(bytes).toString("utf8");
    const lines = Math.max(1, text.split(/\r?\n/).length);
    return Math.max(1, Math.ceil(lines / 45));
  }
  return null; // Office docs require conversion/manual verification
}

export function calculateExtraServicePricing(configured, copies, billablePages) {
  if (!Number.isSafeInteger(copies) || copies < 1 || copies > 500) {
    throw new AppError("INVALID_COPIES", "Copies must be an integer between 1 and 500.", 400);
  }
  if (!Number.isSafeInteger(billablePages) || billablePages < 1 || billablePages > 2000) {
    throw new AppError("INVALID_PAGE_COUNT", "Billable page count must be between 1 and 2000.", 400);
  }
  let subtotal = 0;
  const services = [];
  for (const service of configured) {
    const unit = String(service.price_unit || "").toUpperCase();
    if (!["ORDER", "COPY", "PAGE"].includes(unit)) {
      throw new AppError("INVALID_SERVICE_UNIT", `Unsupported pricing unit: ${unit}.`, 400);
    }
    const price = Number(service.price_paise);
    if (!Number.isSafeInteger(price) || price < 0) {
      throw new AppError("INVALID_SERVICE_PRICE", "Invalid configured extra-service price.", 400);
    }
    const quantity = unit === "ORDER" ? 1 : unit === "COPY" ? copies : billablePages * copies;
    const total = price * quantity;
    if (!Number.isSafeInteger(total) || total < 0) {
      throw new AppError("PRICE_OVERFLOW", "Configured extra-service total is too large.", 400);
    }
    subtotal += total;
    services.push({
      service_key: String(service.service_key),
      label: String(service.label || service.service_key),
      price_paise: price,
      price_unit: unit,
      quantity,
      total_paise: total,
    });
  }
  return { services, subtotal_paise: subtotal };
}

export function calculateOrderPrice({
  sourceType = "CUSTOMER_UPLOAD",
  paperSize = "A4",
  isColor = false,
  isDuplex = false,
  copies = 1,
  documentPageCount = 1,
  pageRange = "all",
  extraServices = [],
  pricingConfig = DEFAULT_PRICING_CONFIG,
  manualDiscountPaise = 0,
  canOverrideDiscountLimit = false,
  freePrintReward = false,
}) {
  if (!Number.isSafeInteger(copies) || copies < 1 || copies > 500) {
    throw new AppError("INVALID_COPIES", "Copies must be an integer between 1 and 500.", 400);
  }
  const totalPages = Math.max(1, Number(documentPageCount) || 1);
  if (!Number.isSafeInteger(totalPages) || totalPages > 2000) {
    throw new AppError("INVALID_PAGE_COUNT", "Document page count must be between 1 and 2000.", 400);
  }
  const selectedPages = parsePageRange(pageRange, totalPages);
  const billablePagesPerCopy = selectedPages.length;
  const totalImpressions = billablePagesPerCopy * copies;
  const normalizedPaper = String(paperSize || "A4").toUpperCase();
  const cfg = {
    ...DEFAULT_PRICING_CONFIG,
    ...(pricingConfig || {}),
    rates_paise: {
      ...DEFAULT_PRICING_CONFIG.rates_paise,
      ...((pricingConfig && pricingConfig.rates_paise) || {}),
    },
    service_flat_paise: {
      ...DEFAULT_PRICING_CONFIG.service_flat_paise,
      ...((pricingConfig && pricingConfig.service_flat_paise) || {}),
    },
    bulk_discount: {
      ...DEFAULT_PRICING_CONFIG.bulk_discount,
      ...((pricingConfig && pricingConfig.bulk_discount) || {}),
    },
  };

  let unitRatePaise;
  let printSubtotalPaise;
  let pricingBasis;

  if (sourceType === "PASSPORT_PHOTO") {
    unitRatePaise = Number(cfg.service_flat_paise.PASSPORT_PHOTO_SHEET);
    printSubtotalPaise = unitRatePaise * copies;
    pricingBasis = "PASSPORT_PHOTO_SHEET";
  } else if (sourceType === "ID_CARD") {
    unitRatePaise = Number(isDuplex ? cfg.service_flat_paise.ID_CARD_DUPLEX : cfg.service_flat_paise.ID_CARD_SINGLE);
    printSubtotalPaise = unitRatePaise * copies;
    pricingBasis = isDuplex ? "ID_CARD_DUPLEX" : "ID_CARD_SINGLE";
  } else if (sourceType === "COUNTER_PHOTOCOPY") {
    unitRatePaise = Number(isColor ? cfg.service_flat_paise.COUNTER_PHOTOCOPY_COLOR : cfg.service_flat_paise.COUNTER_PHOTOCOPY_BW);
    const sheets = isDuplex ? Math.ceil(billablePagesPerCopy / 2) : billablePagesPerCopy;
    printSubtotalPaise = isDuplex
      ? Math.round(unitRatePaise * 1.5) * sheets * copies
      : unitRatePaise * billablePagesPerCopy * copies;
    pricingBasis = isColor ? "PHOTOCOPY_COLOR" : "PHOTOCOPY_BW";
  } else {
    const paperRates = cfg.rates_paise[normalizedPaper] || cfg.rates_paise.A4;
    const rateKey = `${isColor ? "color" : "bw"}_${isDuplex ? "duplex" : "simplex"}`;
    unitRatePaise = Number(paperRates[rateKey]);
    if (!Number.isSafeInteger(unitRatePaise) || unitRatePaise < 0) {
      throw new AppError("INVALID_RATE", `Invalid configured rate for ${normalizedPaper} ${rateKey}.`, 500);
    }
    const sheetsPerCopy = isDuplex ? Math.ceil(billablePagesPerCopy / 2) : billablePagesPerCopy;
    printSubtotalPaise = unitRatePaise * sheetsPerCopy * copies;
    pricingBasis = `${normalizedPaper}_${rateKey.toUpperCase()}`;
  }

  const extras = calculateExtraServicePricing(extraServices, copies, billablePagesPerCopy);
  const grossSubtotalPaise = printSubtotalPaise + extras.subtotal_paise;

  // Bulk discount
  let bulkDiscountPaise = 0;
  if (cfg.bulk_discount?.enabled && totalImpressions >= Number(cfg.bulk_discount.min_pages || 0)) {
    const bps = Math.max(0, Math.min(10000, Number(cfg.bulk_discount.discount_bps || 0)));
    bulkDiscountPaise = Math.floor((printSubtotalPaise * bps) / 10000);
  }

  // Manual discount with permission cap
  const reqManual = Number(manualDiscountPaise || 0);
  if (!Number.isSafeInteger(reqManual) || reqManual < 0) {
    throw new AppError("INVALID_DISCOUNT", "Discount must be a non-negative integer in paise.", 400);
  }
  const maxOperatorBps = Math.max(0, Math.min(10000, Number(cfg.max_operator_discount_bps ?? 1500)));
  const maxAllowedManual = Math.floor((grossSubtotalPaise * maxOperatorBps) / 10000);
  if (reqManual > maxAllowedManual && !canOverrideDiscountLimit) {
    throw new AppError(
      "DISCOUNT_LIMIT_EXCEEDED",
      `Requested discount exceeds operator cap (${(maxOperatorBps / 100).toFixed(1)}%). Approval/override permission required.`,
      403,
    );
  }

  // Loyalty free print covers print subtotal of 1 copy (extra services still charged unless waived)
  let loyaltyDiscountPaise = 0;
  if (freePrintReward) {
    loyaltyDiscountPaise = Math.min(printSubtotalPaise, unitRatePaise * (isDuplex ? Math.ceil(billablePagesPerCopy / 2) : billablePagesPerCopy));
  }

  const discountPaise = Math.min(grossSubtotalPaise, bulkDiscountPaise + reqManual + loyaltyDiscountPaise);
  const afterDiscountPaise = grossSubtotalPaise - discountPaise;

  const minOrderPaise = Math.max(0, Number(cfg.minimum_order_paise || 0));
  const minOrderAdjustmentPaise =
    !freePrintReward && afterDiscountPaise > 0 && afterDiscountPaise < minOrderPaise
      ? minOrderPaise - afterDiscountPaise
      : 0;

  const taxableBasePaise = afterDiscountPaise + minOrderAdjustmentPaise;
  const taxBps = Math.max(0, Math.min(5000, Number(cfg.tax_rate_bps || 0)));
  const taxPaise = Math.round((taxableBasePaise * taxBps) / 10000);
  const totalPaise = taxableBasePaise + taxPaise;

  return {
    currency: cfg.currency || "INR",
    pricing_basis: pricingBasis,
    paper_size: normalizedPaper,
    is_color: Boolean(isColor),
    is_duplex: Boolean(isDuplex),
    copies,
    document_page_count: totalPages,
    selected_page_count: billablePagesPerCopy,
    total_impressions: totalImpressions,
    unit_rate_paise: unitRatePaise,
    print_subtotal_paise: printSubtotalPaise,
    extra_services: extras.services,
    extra_services_subtotal_paise: extras.subtotal_paise,
    subtotal_paise: grossSubtotalPaise,
    bulk_discount_paise: bulkDiscountPaise,
    manual_discount_paise: reqManual,
    loyalty_discount_paise: loyaltyDiscountPaise,
    discount_paise: discountPaise,
    minimum_order_adjustment_paise: minOrderAdjustmentPaise,
    tax_rate_bps: taxBps,
    tax_paise: taxPaise,
    total_paise: totalPaise,
    free_print_reward: Boolean(freePrintReward),
    calculated_at: new Date().toISOString(),
  };
}
