/**
 * Shared OCR text matching for verify and validate layers.
 */

export function textInOcr(needle: string, ocrText: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
  const n = norm(needle);
  return n.length > 0 && norm(ocrText).includes(n);
}

/** Non-digit boundaries prevent "1" matching inside "170.00". */
export function amountAppearsInOcr(amount: number, ocrText: string): boolean {
  const variants = [
    amount.toFixed(2),
    amount.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ","),
    Number.isInteger(amount) ? String(amount) : null,
  ].filter((v): v is string => v !== null);

  for (const v of variants) {
    const escaped = v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`(?<!\\d)${escaped}(?!\\d)`).test(ocrText)) return true;
  }
  return false;
}

/** Supports OCR decimal-drop (500 in text ↔ 5.00 payment total). */
export function amountSupportedInOcr(amount: number, ocrText: string): boolean {
  if (amountAppearsInOcr(amount, ocrText)) return true;
  if (amount > 0 && amount < 1000) {
    const ocrInteger = Math.round(amount * 100);
    if (ocrInteger >= 10 && amountAppearsInOcr(ocrInteger, ocrText)) return true;
  }
  return false;
}

/** Street/postcode-shaped strings are not merchant names. */
export function vendorLooksLikeAddress(vendor: string): boolean {
  const v = vendor.trim();
  if (!v) return false;
  const lower = v.toLowerCase();
  if (/^no\.?\s*\d+/i.test(v)) return true;
  if (/\b(jalan|jln|lorong|persiaran|street|road|avenue|blvd|lane|darul ehsan)\b/i.test(lower)) {
    return true;
  }
  if (/\b\d{5}\b/.test(v)) return true;
  if ((v.match(/,/g) ?? []).length >= 2) return true;
  return false;
}

export function vendorMatchesOcr(vendor: string, ocrText: string): boolean {
  if (textInOcr(vendor, ocrText)) return true;
  const tokens = vendor
    .split(/\s+/)
    .map((t) => t.replace(/[^a-zA-Z0-9]/g, ""))
    .filter((t) => t.length >= 3);
  if (tokens.length === 0) return false;
  const ocr = ocrText.toLowerCase().replace(/\s+/g, " ");
  return tokens.every((t) => ocr.includes(t.toLowerCase()));
}
