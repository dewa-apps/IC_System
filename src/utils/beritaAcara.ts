import * as XLSX from 'xlsx';
import Papa from 'papaparse';
import { BeritaAcaraTableBlock } from '../types';

export const PROCESS_PRESETS = [
  'Rekonsiliasi',
  'Stock Opname',
  'Adjustment',
  'Claim',
];

export const SUBJECT_PRESETS: { name: string; code: string }[] = [
  { name: 'Monthly Stock Take', code: 'MST' },
  { name: 'Monthly Cycle Count', code: 'MCC' },
  { name: 'Book to Book', code: 'BTB' },
];

export const EXTERNAL_PARTY_TYPES = ['WH', '3PL', 'Brand', 'Vendor', 'Courier'];

export const SIGNER_ROLE_PRESETS = ['Dibuat oleh,', 'Disetujui,', 'Mengetahui,'];

export const ROMAN_MONTHS = [
  'I',
  'II',
  'III',
  'IV',
  'V',
  'VI',
  'VII',
  'VIII',
  'IX',
  'X',
  'XI',
  'XII',
];

export const INDONESIAN_MONTHS = [
  'Januari',
  'Februari',
  'Maret',
  'April',
  'Mei',
  'Juni',
  'Juli',
  'Agustus',
  'September',
  'Oktober',
  'November',
  'Desember',
];

export const INDONESIAN_DAYS = [
  'Minggu',
  'Senin',
  'Selasa',
  'Rabu',
  'Kamis',
  'Jumat',
  'Sabtu',
];

export function getPeriodLabel(month: number, year: number): string {
  const monthName = INDONESIAN_MONTHS[(month - 1 + 12) % 12] || 'Januari';
  return `${monthName} ${year}`;
}

export function getRomanMonth(month: number): string {
  return ROMAN_MONTHS[(month - 1 + 12) % 12] || 'I';
}

export function getDefaultSubjectCode(subjectName: string): string {
  const normalized = subjectName.trim().toLowerCase();
  const matched = SUBJECT_PRESETS.find((p) => p.name.toLowerCase() === normalized);
  if (matched) return matched.code;

  const stopWords = new Set(['to', 'dan', 'and', 'of', 'the', 'di', 'ke', 'per']);
  const words = subjectName
    .trim()
    .split(/[\s\-_/]+/)
    .filter(Boolean);
  if (words.length === 0) return 'BA';

  const initials = words
    .filter((w) => !stopWords.has(w.toLowerCase()) || words.length <= 3)
    .map((w) => w[0]?.toUpperCase() || '')
    .join('');

  if (initials.length >= 2) return initials.slice(0, 6);
  return subjectName.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 4) || 'BA';
}

export function getDefaultExternalCode(externalPartyName: string): string {
  const cleaned = externalPartyName.trim();
  if (!cleaned) return 'EXT';

  const words = cleaned.split(/[\s\-_/]+/).filter(Boolean);
  if (words.length === 0) return 'EXT';

  // If the first word is an abbreviation like "BKS" or "JNE" (2+ uppercase letters)
  const firstAlpha = words[0].replace(/[^a-zA-Z0-9]/g, '');
  if (
    firstAlpha.length >= 2 &&
    firstAlpha.length <= 6 &&
    firstAlpha === firstAlpha.toUpperCase()
  ) {
    return firstAlpha;
  }

  if (words.length >= 2) {
    const initials = words.map((w) => w[0]?.toUpperCase() || '').join('');
    if (initials.length >= 2) return initials.slice(0, 6);
  }

  return firstAlpha.toUpperCase().slice(0, 4) || 'EXT';
}

export function slugifyKeyPart(val: string): string {
  return (
    val
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'default'
  );
}

export function buildBaSequenceDocId(
  processName: string,
  subjectName: string,
  year: number,
  month: number
): string {
  const procSlug = slugifyKeyPart(processName);
  const subjSlug = slugifyKeyPart(subjectName);
  const mm = String(month).padStart(2, '0');
  return `ba_seq_${procSlug}__${subjSlug}__${year}_${mm}`;
}

export function formatBaNumber(params: {
  subjectCode: string;
  externalPartyCode: string;
  month: number;
  year: number;
  sequenceNumber: number;
  isDraft?: boolean;
}): string {
  const sub = (params.subjectCode || 'MST').trim().toUpperCase();
  const ext = (params.externalPartyCode || 'EXT').trim().toUpperCase();
  const roman = getRomanMonth(params.month);
  const seqStr =
    params.isDraft || params.sequenceNumber <= 0
      ? 'DRAFT'
      : String(params.sequenceNumber).padStart(3, '0');
  return `BA/IC/${sub}/${ext}/${roman}/${params.year}/${seqStr}`;
}

export function buildSuggestedEmailSubject(
  externalPartyName: string,
  subjectName: string,
  month: number,
  year: number
): string {
  const partner = externalPartyName.trim() || 'Partner';
  const subj = subjectName.trim() || 'Monthly Stock Take';
  const mm = String(month).padStart(2, '0');
  return `[${partner}] ${subj} ${mm}-${year}`;
}

export function formatIndonesianDate(dateStr: string): string {
  if (!dateStr) return '-';
  const parts = dateStr.split('-').map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return dateStr;
  const [year, month, day] = parts;
  const monthName = INDONESIAN_MONTHS[month - 1] || '';
  return `${day} ${monthName} ${year}`;
}

export function formatIndonesianFullDate(dateStr: string): string {
  if (!dateStr) return '-';
  const parts = dateStr.split('-').map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return dateStr;
  const [year, month, day] = parts;
  const dt = new Date(year, month - 1, day);
  const dayName = INDONESIAN_DAYS[dt.getDay()] || '';
  const monthName = INDONESIAN_MONTHS[month - 1] || '';
  return `${dayName}, ${day} ${monthName} ${year}`;
}

export function isNegativeOrWarningCell(value: string): boolean {
  const v = (value || '').trim();
  if (!v) return false;
  if (/^\([\d.,\sRpIDR-]+\)$/i.test(v)) return true;
  if (/^-\s*Rp/i.test(v) || /Rp\s*-/i.test(v)) return true;
  if (/^-\s*\d[\d.,]*$/.test(v)) return true;
  return false;
}

export function isNumericLikeCell(value: string): boolean {
  const v = (value || '').trim();
  if (!v) return false;
  if (/^-?\s*Rp/i.test(v) || /^\(?-?[\d.,]+\)?$/.test(v)) return true;
  return false;
}

function splitRowsIntoTableBlocks(
  rawRows: string[][],
  sheetTitle?: string
): BeritaAcaraTableBlock[] {
  // Trim trailing empty cells in each row and strip completely blank leading/trailing rows
  const cleanedRows = rawRows.map((row) => row.map((c) => (c ?? '').toString().trim()));

  // Split by completely empty rows to support multiple summary blocks on one sheet
  const segments: string[][][] = [];
  let current: string[][] = [];

  for (const row of cleanedRows) {
    const hasContent = row.some((cell) => cell !== '');
    if (hasContent) {
      current.push(row);
    } else if (current.length > 0) {
      segments.push(current);
      current = [];
    }
  }
  if (current.length > 0) {
    segments.push(current);
  }

  return segments
    .map((segment, index) => {
      // Determine effective column bounds across this block
      let minCol = Infinity;
      let maxCol = -1;
      for (const row of segment) {
        row.forEach((cell, idx) => {
          if (cell !== '') {
            if (idx < minCol) minCol = idx;
            if (idx > maxCol) maxCol = idx;
          }
        });
      }
      if (maxCol < minCol) return null;

      const sliced = segment.map((row) => {
        const out: string[] = [];
        for (let c = minCol; c <= maxCol; c++) {
          out.push(row[c] ?? '');
        }
        return out;
      });

      const headers = sliced[0] || [];
      const rows = sliced.slice(1);
      const lastRow = rows[rows.length - 1] || [];
      const highlightTotal = lastRow.some((cell) =>
        /^(total|total claim|grand total)$/i.test(cell.trim())
      );

      const block: BeritaAcaraTableBlock = {
        id: `tbl_${Date.now()}_${index}_${Math.random().toString(36).slice(2, 7)}`,
        headers,
        rows,
        highlight_total_row: highlightTotal,
      };
      if (sheetTitle && segments.length === 1) {
        block.title = sheetTitle;
      }
      return block;
    })
    .filter((b): b is BeritaAcaraTableBlock => b !== null && b.headers.length > 0);
}

export async function parseSpreadsheetFile(file: File): Promise<BeritaAcaraTableBlock[]> {
  const lowerName = file.name.toLowerCase();

  if (lowerName.endsWith('.csv')) {
    return new Promise((resolve, reject) => {
      Papa.parse<string[]>(file, {
        skipEmptyLines: false,
        complete: (results) => {
          try {
            const raw = (results.data || []) as string[][];
            const blocks = splitRowsIntoTableBlocks(raw);
            resolve(blocks);
          } catch (err) {
            reject(err);
          }
        },
        error: (err) => reject(err),
      });
    });
  }

  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array', cellNF: true, cellText: true });
  const allBlocks: BeritaAcaraTableBlock[] = [];

  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet || !sheet['!ref']) continue;

    const range = XLSX.utils.decode_range(sheet['!ref']);
    const rawRows: string[][] = [];
    for (let r = range.s.r; r <= range.e.r; r++) {
      const rowValues: string[] = [];
      for (let c = range.s.c; c <= range.e.c; c++) {
        const addr = XLSX.utils.encode_cell({ r, c });
        const cell = sheet[addr];
        if (!cell) {
          rowValues.push('');
        } else {
          // Prefer formatted display text (`cell.w`) so Rp / (1) formatting matches Excel
          const display =
            typeof cell.w === 'string' && cell.w.trim() !== ''
              ? cell.w
              : cell.v !== undefined && cell.v !== null
              ? String(cell.v)
              : '';
          rowValues.push(display);
        }
      }
      rawRows.push(rowValues);
    }

    const blocks = splitRowsIntoTableBlocks(
      rawRows,
      workbook.SheetNames.length > 1 ? sheetName : undefined
    );
    allBlocks.push(...blocks);
  }

  return allBlocks;
}

export async function compressImageFile(
  file: File,
  options: { maxWidth?: number; quality?: number; preserveTransparency?: boolean } = {}
): Promise<string> {
  const maxWidth = options.maxWidth ?? 1400;
  const quality = options.quality ?? 0.85;
  const preserveTransparency = options.preserveTransparency ?? false;

  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Gagal membaca file gambar.'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('File gambar tidak valid.'));
    image.src = dataUrl;
  });

  const scale = img.width > maxWidth ? maxWidth / img.width : 1;
  const targetWidth = Math.max(1, Math.round(img.width * scale));
  const targetHeight = Math.max(1, Math.round(img.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;

  const ctx = canvas.getContext('2d');
  if (!ctx) return dataUrl;

  if (!preserveTransparency) {
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, targetWidth, targetHeight);
  }
  ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

  const mimeType = preserveTransparency ? 'image/png' : 'image/jpeg';
  return canvas.toDataURL(mimeType, quality);
}

export function getJakartaTodayDateStr(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

const SHORT_EN_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

export function formatCertifiedTimestamp(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: 'numeric',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const getPart = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value || '';

  const monthIdx = Math.max(0, Math.min(11, Number(getPart('month')) - 1));
  const monthShort = SHORT_EN_MONTHS[monthIdx] || 'Jan';
  const day = getPart('day').padStart(2, '0');
  const year = getPart('year');
  const hour = getPart('hour') === '24' ? '00' : getPart('hour').padStart(2, '0');
  const minute = getPart('minute').padStart(2, '0');
  const second = getPart('second').padStart(2, '0');

  return `${monthShort} ${day}, ${year}-${hour}:${minute}:${second} GMT +0700`;
}

export function stripUndefinedDeep<T>(value: T): T {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    return value;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v !== undefined) {
      out[k] = stripUndefinedDeep(v);
    }
  }
  return out as T;
}
