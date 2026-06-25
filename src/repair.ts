/** Normalise common LLM field-name mistakes before Zod validation. */

import { logger } from "./config.js";
import type { InvoiceExtraction, LineItem } from "./types.js";

/** Known ISO codes and symbols we accept after stripping junk. */
const VALID_CURRENCY_PATTERN = /^[A-Z]{2,4}$|^\$|^€|^£|^¥|^₹|^₩|^฿|^Fr$/i;

export interface RepairResult {
  extraction : InvoiceExtraction;
  repairs    : string[];
}

function toNumber(val: unknown): number | null {
  if (val === null || val === undefined) return null;
  if (typeof val === "number") return Number.isNaN(val) ? null : val;
  if (typeof val === "string") {
    const cleaned = val
      .trim()
      .replace(/^[^\d.-]+/, "")
      .replace(/,/g, "");
    if (
      cleaned === "" ||
      ["null", "none", "n/a", "-"].includes(cleaned.toLowerCase())
    ) {
      return null;
    }
    const n = Number.parseFloat(cleaned);
    return Number.isNaN(n) ? null : n;
  }
  return null;
}

function trimOrNull(val: string | null | undefined): string | null {
  if (val === null || val === undefined) return null;
  const trimmed = val.trim();
  return trimmed === "" ? null : trimmed;
}

/**
 * Normalises alternate line-item field names.
 * Maps: price → unit_price + total_price, amount → total_price, qty → quantity.
 */
function repairLineItem(
  raw: Record<string, unknown>,
  repairs: string[],
  index: number,
): LineItem {
  const prefix = `line_items[${index}]`;

  if (raw.price !== undefined && raw.unit_price === undefined) {
    raw.unit_price = raw.price;
    repairs.push(`${prefix}: price → unit_price`);
  }
  if (raw.price !== undefined && raw.total_price === undefined) {
    raw.total_price = raw.price;
    repairs.push(`${prefix}: price → total_price`);
  }
  if (raw.amount !== undefined && raw.total_price === undefined) {
    raw.total_price = raw.amount;
    repairs.push(`${prefix}: amount → total_price`);
  }
  if (raw.qty !== undefined && raw.quantity === undefined) {
    raw.quantity = raw.qty;
    repairs.push(`${prefix}: qty → quantity`);
  }
  if (raw.Qty !== undefined && raw.quantity === undefined) {
    raw.quantity = raw.Qty;
    repairs.push(`${prefix}: Qty → quantity`);
  }

  const quantity =
    toNumber(raw.quantity) ??
    toNumber(raw.qty) ??
    toNumber(raw.Qty);

  let unit_price =
    toNumber(raw.unit_price) ??
    toNumber(raw.price) ??
    toNumber(raw.unitPrice);

  let total_price =
    toNumber(raw.total_price) ??
    toNumber(raw.amount) ??
    toNumber(raw.line_total);

  // Single-price line items: copy price to both fields when one is missing
  if (unit_price !== null && total_price === null) {
    total_price = unit_price;
    repairs.push(`${prefix}: copied unit_price → total_price`);
  }
  if (total_price !== null && unit_price === null) {
    unit_price = total_price;
    repairs.push(`${prefix}: copied total_price → unit_price`);
  }

  const description = trimOrNull(
    typeof raw.description === "string"
      ? raw.description
      : typeof raw.name === "string"
        ? raw.name
        : typeof raw.item === "string"
          ? raw.item
          : null,
  );

  return { description, quantity, unit_price, total_price };
}

function isEmptyLineItem(item: LineItem): boolean {
  const hasDescription = item.description !== null && item.description !== "";
  const hasNumbers =
    item.quantity !== null ||
    item.unit_price !== null ||
    item.total_price !== null;
  return !hasDescription && !hasNumbers;
}

function repairCurrency(raw: string | null): string | null {
  const trimmed = trimOrNull(raw);
  if (!trimmed) return null;

  const cleaned = trimmed.replace(/[^\w$€£¥₹₩฿]/g, "").trim();
  if (!cleaned) return null;

  if (VALID_CURRENCY_PATTERN.test(cleaned) || /^[A-Z]{2,4}$/i.test(cleaned)) {
    return /^[A-Za-z]{2,4}$/.test(cleaned) ? cleaned.toUpperCase() : cleaned;
  }

  return null;
}

/**
 * Repairs raw parsed LLM JSON before Zod validation.
 * Maps alternate field names and logs every repair.
 */
export function repairRawJson(
  raw: Record<string, unknown>,
  fileName: string = "unknown",
): RepairResult {
  const repairs: string[] = [];

  const lineItemsSource = Array.isArray(raw.line_items) ? raw.line_items : [];
  const line_items = lineItemsSource
    .map((item, idx) =>
      repairLineItem(
        typeof item === "object" && item !== null
          ? { ...(item as Record<string, unknown>) }
          : {},
        repairs,
        idx,
      ),
    )
    .filter((item) => !isEmptyLineItem(item));

  const extraction: InvoiceExtraction = {
    vendor_name: trimOrNull(
      typeof raw.vendor_name === "string" ? raw.vendor_name : null,
    ),
    date: trimOrNull(typeof raw.date === "string" ? raw.date : null),
    line_items,
    subtotal: toNumber(raw.subtotal),
    tax: toNumber(raw.tax),
    total: toNumber(raw.total),
    currency: repairCurrency(
      typeof raw.currency === "string" ? raw.currency : null,
    ),
  };

  if (repairs.length > 0) {
    logger.info(`[${fileName}] Schema repairs: ${repairs.join("; ")}`);
  }

  return { extraction, repairs };
}
