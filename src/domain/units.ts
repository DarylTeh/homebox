import type { UnitSystem } from './types';

/** Display / entry units. All stored values are millimetres. */
export type LengthUnit = 'm' | 'cm' | 'ft' | 'in';

export const UNITS_FOR: Record<UnitSystem, [LengthUnit, LengthUnit]> = {
  metric: ['m', 'cm'],
  imperial: ['ft', 'in'],
};

const MM_PER: Record<LengthUnit, number> = { m: 1000, cm: 10, ft: 304.8, in: 25.4 };

export function toMm(value: number, unit: LengthUnit): number {
  return Math.round(value * MM_PER[unit]);
}

export function fromMm(mm: number, unit: LengthUnit): number {
  return mm / MM_PER[unit];
}

/**
 * Parse what a person types into a measurement field.
 * Accepts "3.45", "3,45", "345" (in the active unit), and in imperial also
 * `11' 6"`, `11ft 6in`, `11 6` (feet inches) and fractions like `6 1/2`.
 * Returns millimetres, or null when the text is not a measurement.
 */
export function parseLength(text: string, unit: LengthUnit): number | null {
  const t = text.trim().toLowerCase().replace(',', '.');
  if (!t) return null;

  const num = (s: string): number | null => {
    const frac = s.trim().match(/^(\d+(?:\.\d+)?)?\s*(?:(\d+)\/(\d+))?$/);
    if (!frac || (frac[1] === undefined && frac[2] === undefined)) return null;
    const whole = frac[1] ? parseFloat(frac[1]) : 0;
    const part = frac[2] && Number(frac[3]) !== 0 ? Number(frac[2]) / Number(frac[3]) : 0;
    return whole + part;
  };

  // Explicit feet / inches.
  const ftIn = t.match(/^([\d.]+)\s*(?:'|ft|feet|foot)\s*(?:([\d.\s/]+)\s*(?:"|in|inch|inches)?)?$/);
  if (ftIn) {
    const ft = parseFloat(ftIn[1]);
    const inch = ftIn[2] ? num(ftIn[2]) : 0;
    if (isNaN(ft) || inch === null) return null;
    return Math.round(ft * 304.8 + inch * 25.4);
  }
  // Explicit unit suffix.
  const suffixed = t.match(/^([\d.\s/]+)\s*(mm|cm|m|in|inch|inches|")$/);
  if (suffixed) {
    const v = num(suffixed[1]);
    if (v === null) return null;
    const u = suffixed[2];
    if (u === 'mm') return Math.round(v);
    if (u === 'cm') return toMm(v, 'cm');
    if (u === 'm') return toMm(v, 'm');
    return toMm(v, 'in');
  }
  // "11 6" in feet mode = 11 ft 6 in.
  if (unit === 'ft') {
    const two = t.match(/^(\d+)\s+([\d.]+(?:\s+\d+\/\d+)?|\d+\/\d+)$/);
    if (two) {
      const inch = num(two[2]);
      if (inch === null) return null;
      return Math.round(parseInt(two[1], 10) * 304.8 + inch * 25.4);
    }
  }
  const v = num(t);
  if (v === null) return null;
  return toMm(v, unit);
}

/** Text for an input field in the given unit (no unit suffix). */
export function formatInput(mm: number | null, unit: LengthUnit): string {
  if (mm === null) return '';
  const v = fromMm(mm, unit);
  const digits = unit === 'm' ? 3 : unit === 'ft' ? 3 : 1;
  return String(parseFloat(v.toFixed(digits)));
}

/** Human-readable length for labels, e.g. "3.45 m" or `11' 4"`. */
export function formatLength(mm: number | null, system: UnitSystem): string {
  if (mm === null) return '—';
  if (system === 'metric') {
    if (mm < 1000) return `${parseFloat((mm / 10).toFixed(1))} cm`;
    return `${(mm / 1000).toFixed(2)} m`;
  }
  const totalIn = mm / 25.4;
  let ft = Math.floor(totalIn / 12);
  let inch = Math.round((totalIn - ft * 12) * 2) / 2;
  if (inch >= 12) {
    ft += 1;
    inch = 0;
  }
  return ft > 0 ? `${ft}' ${inch}"` : `${inch}"`;
}

export function formatArea(mm2: number, system: UnitSystem): string {
  if (system === 'metric') return `${(mm2 / 1e6).toFixed(1)} m²`;
  return `${(mm2 / 92903.04).toFixed(0)} sq ft`;
}
