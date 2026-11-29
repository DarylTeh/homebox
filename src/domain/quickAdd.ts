/** Quick Add parser: "5 USB-C cables, 1 box rubber bands, 2 tubs vanilla ice cream". */

export interface ParsedEntry {
  raw: string;
  name: string;
  qty: number;
  unit: string;
  qtyKind: 'count' | 'measure';
  /** Why a person should look at this row before saving. Empty = confident. */
  doubts: string[];
}

const NUMBER_WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, dozen: 12, couple: 2, pair: 2, half: 0.5,
};

const CONTAINERS = [
  'box', 'boxes', 'tub', 'tubs', 'pack', 'packs', 'packet', 'packets', 'bag', 'bags', 'bottle', 'bottles',
  'can', 'cans', 'jar', 'jars', 'roll', 'rolls', 'tube', 'tubes', 'carton', 'cartons', 'case', 'cases',
  'bunch', 'bunches', 'set', 'sets', 'pair', 'pairs', 'sheet', 'sheets', 'tin', 'tins', 'bar', 'bars',
];

const MEASURES = ['kg', 'g', 'mg', 'l', 'ml', 'cl', 'oz', 'lb', 'lbs', 'm', 'cm', 'mm', 'ft', 'in', 'litre', 'litres', 'liter', 'liters', 'gram', 'grams', 'kilo', 'kilos'];

const singularUnit = (u: string): string => {
  if (u === 'boxes') return 'box';
  if (u === 'bunches') return 'bunch';
  if (u === 'lbs') return 'lb';
  if (['litre', 'litres', 'liter', 'liters'].includes(u)) return 'l';
  if (['gram', 'grams'].includes(u)) return 'g';
  if (['kilo', 'kilos'].includes(u)) return 'kg';
  return u.length > 3 && u.endsWith('s') ? u.slice(0, -1) : u;
};

/** "cables" -> "cable". Conservative: leaves words like "glass", "scissors-like" endings alone. */
export function singularize(name: string): string {
  const words = name.split(' ');
  const last = words[words.length - 1];
  const lower = last.toLowerCase();
  let out = last;
  if (/(ss|us|is)$/.test(lower) || lower.length < 4) out = last;
  else if (/ies$/.test(lower)) out = last.slice(0, -3) + 'y';
  else if (/(ches|shes|xes|sses)$/.test(lower)) out = last.slice(0, -2);
  else if (/s$/.test(lower)) out = last.slice(0, -1);
  words[words.length - 1] = out;
  return words.join(' ');
}

export function splitEntries(text: string): string[] {
  return text
    .split(/[\n,;]+|\s+and\s+(?=(?:\d|a\s|an\s|one\s|two\s|three\s|four\s|five\s|six\s|seven\s|eight\s|nine\s|ten\s))/i)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function parseEntry(raw: string): ParsedEntry {
  const doubts: string[] = [];
  let rest = raw.trim().replace(/\s+/g, ' ');
  let qty = 1;
  let unit = '';
  let qtyKind: 'count' | 'measure' = 'count';
  let foundQty = false;

  // Leading number, optionally glued to a measure unit: "500g flour", "1.5 l milk", "3x batteries".
  const lead = rest.match(/^(\d+(?:[.,]\d+)?)\s*(x|×)?\s*/i);
  if (lead) {
    qty = parseFloat(lead[1].replace(',', '.'));
    foundQty = true;
    rest = rest.slice(lead[0].length);
    if (!lead[2]) {
      const glued = rest.match(/^([a-z]+)\b\s*(?:of\s+)?/i);
      if (glued && MEASURES.includes(glued[1].toLowerCase()) && rest.length > glued[0].length) {
        unit = singularUnit(glued[1].toLowerCase());
        qtyKind = 'measure';
        rest = rest.slice(glued[0].length);
      }
    }
  } else {
    const word = rest.match(/^([a-z]+)\s+(?:of\s+)?/i);
    if (word && word[1].toLowerCase() in NUMBER_WORDS && rest.length > word[0].length) {
      qty = NUMBER_WORDS[word[1].toLowerCase()];
      foundQty = true;
      rest = rest.slice(word[0].length);
      // "a dozen eggs", "a couple of batteries"
      const mult = rest.match(/^(dozen|couple|pair)\s+(?:of\s+)?/i);
      if (qty === 1 && mult && rest.length > mult[0].length) {
        qty = NUMBER_WORDS[mult[1].toLowerCase()];
        rest = rest.slice(mult[0].length);
      }
    }
  }
  // Container word: "box rubber bands", "tubs of vanilla ice cream".
  if (qtyKind === 'count') {
    const cont = rest.match(/^([a-z]+)\s+(?:of\s+)?/i);
    if (cont && CONTAINERS.includes(cont[1].toLowerCase()) && rest.length > cont[0].length) {
      unit = singularUnit(cont[1].toLowerCase());
      rest = rest.slice(cont[0].length);
    }
  }
  // Trailing quantity: "batteries x4", "AA batteries (12)".
  if (!foundQty) {
    const tail = rest.match(/^(.*?)[\s(]*(?:x|×)\s*(\d+)\)?$/i) || rest.match(/^(.*?)\s*\((\d+)\)$/);
    if (tail && tail[1].trim()) {
      rest = tail[1].trim();
      qty = parseInt(tail[2], 10);
      foundQty = true;
    }
  }
  let name = rest.trim();
  if (!name) {
    name = raw.trim();
    doubts.push('Could not find an item name');
  }
  if (!foundQty) doubts.push('No quantity given — assumed 1');
  if (/^\d/.test(name)) doubts.push('The name starts with a number — check the quantity');
  if (qty <= 0 || !isFinite(qty)) {
    qty = 1;
    doubts.push('Quantity was not a positive number');
  }
  if (qtyKind === 'count' && !Number.isInteger(qty)) doubts.push('Fractional count — is this a measured amount?');
  if (qtyKind === 'count' && !unit && qty !== 1) {
    const s = singularize(name);
    if (s !== name) name = s;
  }
  name = name.charAt(0).toUpperCase() + name.slice(1);
  return { raw, name, qty, unit, qtyKind, doubts };
}

export function parseQuickAdd(text: string): ParsedEntry[] {
  return splitEntries(text).map(parseEntry);
}

export function formatQty(qty: number, unit: string): string {
  const n = Number.isInteger(qty) ? String(qty) : String(parseFloat(qty.toFixed(2)));
  if (!unit) return n;
  const glued = ['g', 'kg', 'mg', 'ml', 'l', 'cl', 'oz', 'lb', 'm', 'cm', 'mm'].includes(unit);
  if (glued) return `${n} ${unit}`;
  return `${n} ${qty === 1 ? unit : unit.endsWith('x') || unit.endsWith('ch') ? unit + 'es' : unit + 's'}`;
}
