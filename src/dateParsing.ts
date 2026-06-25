/**
 * Shared receipt date parsing — used by validator, verify, and regex extract.
 */

const MONTHS: Record<string, number> = {
  jan: 0,
  feb: 1,
  mar: 2,
  apr: 3,
  may: 4,
  jun: 5,
  jul: 6,
  aug: 7,
  sep: 8,
  oct: 9,
  nov: 10,
  dec: 11,
  january: 0,
  february: 1,
  march: 2,
  april: 3,
  june: 5,
  july: 6,
  august: 7,
  september: 8,
  october: 9,
  november: 10,
  december: 11,
};

interface DatePattern {
  label: string;
  regex: RegExp;
  parse: (m: RegExpMatchArray) => Date | null;
}

function twoDigitYear(yy: number): number {
  return yy >= 70 ? 1900 + yy : 2000 + yy;
}

function isValidDateParts(year: number, month: number, day: number): boolean {
  if (month < 0 || month > 11 || day < 1 || day > 31 || year < 1990) return false;
  const d = new Date(year, month, day);
  return (
    d.getFullYear() === year &&
    d.getMonth() === month &&
    d.getDate() === day
  );
}

const DATE_PATTERNS: DatePattern[] = [
  {
    label: "YYYY-MM-DD",
    regex: /^(\d{4})-(\d{2})-(\d{2})$/,
    parse: (m) => new Date(+m[1]!, +m[2]! - 1, +m[3]!),
  },
  {
    label: "DD-MM-YYYY",
    regex: /^(\d{2})-(\d{2})-(\d{4})$/,
    parse: (m) => new Date(+m[3]!, +m[2]! - 1, +m[1]!),
  },
  {
    label: "DD/MM/YYYY",
    regex: /^(\d{2})\/(\d{2})\/(\d{4})$/,
    parse: (m) => new Date(+m[3]!, +m[2]! - 1, +m[1]!),
  },
  {
    label: "DD/MM/YY",
    regex: /^(\d{2})\/(\d{2})\/(\d{2})$/,
    parse: (m) => new Date(twoDigitYear(+m[3]!), +m[2]! - 1, +m[1]!),
  },
  {
    label: "DD-MM-YY",
    regex: /^(\d{2})-(\d{2})-(\d{2})$/,
    parse: (m) => new Date(twoDigitYear(+m[3]!), +m[2]! - 1, +m[1]!),
  },
  {
    label: "DD.MM.YYYY",
    regex: /^(\d{2})\.(\d{2})\.(\d{4})$/,
    parse: (m) => new Date(+m[3]!, +m[2]! - 1, +m[1]!),
  },
  {
    label: "YYYY/MM/DD",
    regex: /^(\d{4})\/(\d{2})\/(\d{2})$/,
    parse: (m) => new Date(+m[1]!, +m[2]! - 1, +m[3]!),
  },
  {
    label: "DDMMYYYY",
    regex: /^(\d{2})(\d{2})(\d{4})$/,
    parse: (m) => {
      const day = +m[1]!;
      const month = +m[2]! - 1;
      const year = +m[3]!;
      return isValidDateParts(year, month, day) ? new Date(year, month, day) : null;
    },
  },
  {
    label: "text date",
    regex:
      /^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$|^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})$/,
    parse: (m) => {
      let day: number, month: number, year: number;
      if (m[1] !== undefined) {
        day = +m[1]!;
        month = MONTHS[m[2]!.toLowerCase()] ?? -1;
        year = +m[3]!;
      } else {
        month = MONTHS[m[4]!.toLowerCase()] ?? -1;
        day = +m[5]!;
        year = +m[6]!;
      }
      return month === -1 ? null : new Date(year, month, day);
    },
  },
  {
    label: "DD MMM YY",
    regex: /^(\d{1,2})\s+([A-Za-z]+)\s+(\d{2})$/,
    parse: (m) => {
      const day = +m[1]!;
      const month = MONTHS[m[2]!.toLowerCase().slice(0, 3)] ?? -1;
      const year = twoDigitYear(+m[3]!);
      return month === -1 ? null : new Date(year, month, day);
    },
  },
  {
    label: "DD MMM YYYY",
    regex: /^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/,
    parse: (m) => {
      const day = +m[1]!;
      const month = MONTHS[m[2]!.toLowerCase().slice(0, 3)] ?? -1;
      const year = +m[3]!;
      return month === -1 ? null : new Date(year, month, day);
    },
  },
];

/** Strip labels and trailing clock / OCR-garbled time tokens. */
export function normalizeDateInput(raw: string): string {
  return raw
    .replace(/^(?:date|tarikh|issued|vdate)\s*[:.]?\s*/i, "")
    .replace(/\s+\d{1,2}:\d{2}(:\d{2})?\s*(AM|PM)?$/i, "")
    .replace(/\s+\d{5,6}\s*(AM|PM)?$/i, "")
    .trim();
}

/** Extract leading compact date token from strings like `11022017 93548 AM`. */
function extractCompactDateToken(raw: string): string {
  const compact = raw.match(/\b(\d{2})(\d{2})(\d{4})\b/);
  return compact?.[0] ?? raw;
}

export function tryParseDate(raw: string): Date | null {
  const cleaned = normalizeDateInput(raw);
  const candidates = [cleaned, extractCompactDateToken(raw), raw.trim()];

  for (const candidate of candidates) {
    for (const pat of DATE_PATTERNS) {
      const m = candidate.match(pat.regex);
      if (!m) continue;
      const d = pat.parse(m);
      if (d && !isNaN(d.getTime())) return d;
    }
  }

  for (const pat of DATE_PATTERNS) {
    const looseSource = pat.regex.source.replace(/^\^/, "").replace(/\$$/, "");
    const loose = new RegExp(looseSource, "i");
    for (const candidate of candidates) {
      const m = candidate.match(loose);
      if (!m) continue;
      const d = pat.parse(m);
      if (d && !isNaN(d.getTime())) return d;
    }
  }

  return null;
}

export function isValidDateString(raw: string): boolean {
  return tryParseDate(raw) !== null;
}

/** Normalise a parsed date to DD/MM/YYYY for consistent CSV output. */
export function formatDateDdMmYyyy(raw: string): string | null {
  const d = tryParseDate(raw);
  if (!d) return null;
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const yyyy = d.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}
