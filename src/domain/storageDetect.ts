import type { StorageKind } from './types';

/**
 * Turning raw detector output into a short list of storage furniture.
 *
 * A real room is full of things. HomeBox models only the furniture that
 * holds things — desks, tables, drawer units, cabinets, shelves, wardrobes,
 * fridges. Everything else (laptops, monitors, pens, bags, fans, plants) is
 * left out of the model on purpose: those are *items* the user adds to a
 * storage piece afterwards.
 *
 * This file is pure logic so it can be unit tested without a model.
 */

/** Kinds that look alike in a photo; overlapping boxes within a family are treated as one piece. */
const FAMILY: Partial<Record<StorageKind, string>> = {
  table: 'surface', counter: 'surface',
  drawers: 'case', cabinet: 'case', cupboard: 'case', fridge: 'case',
  shelf: 'shelving', rack: 'shelving', shoe_rack: 'shelving',
};

/** A box in image coordinates, as fractions of the image width / height (0..1). */
export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface RawDetection {
  label: string;
  score: number;
  box: Box;
}

export interface StorageCandidate {
  id: string;
  kind: StorageKind;
  /** What the detector called it, e.g. "chest of drawers". */
  label: string;
  score: number;
  box: Box;
  /** Candidate this one appears to stand on (a drawer unit on another, a shelf on a desk). */
  onTopOf: string | null;
  /** Added by the user by drawing a box, rather than found automatically. */
  manual?: boolean;
}

/** Text prompts given to the detector, and the storage kind each one means. */
export const STORAGE_PROMPTS: { prompt: string; kind: StorageKind }[] = [
  { prompt: 'a desk', kind: 'table' },
  { prompt: 'a table', kind: 'table' },
  { prompt: 'a chest of drawers', kind: 'drawers' },
  { prompt: 'a drawer unit', kind: 'drawers' },
  { prompt: 'a cabinet', kind: 'cabinet' },
  { prompt: 'a cupboard', kind: 'cupboard' },
  { prompt: 'a wardrobe', kind: 'cupboard' },
  { prompt: 'a bookshelf', kind: 'shelf' },
  { prompt: 'a shelf', kind: 'shelf' },
  { prompt: 'a shelving unit', kind: 'shelf' },
  { prompt: 'a refrigerator', kind: 'fridge' },
  { prompt: 'a kitchen counter', kind: 'counter' },
  { prompt: 'a shoe rack', kind: 'shoe_rack' },
];

/**
 * Things that are common in a room and easily confused with furniture. They
 * are asked for only so a box can be recognised as "not storage" and dropped.
 */
export const CLUTTER_PROMPTS = [
  'a computer monitor', 'a laptop', 'a keyboard', 'a chair', 'a fan', 'a backpack', 'a bag', 'a plant',
  'a curtain', 'a window', 'a door', 'a television', 'a lamp', 'a bed', 'a person',
];

export const area = (b: Box): number => Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0);

export function intersection(a: Box, b: Box): number {
  return area({ x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) });
}

export function iou(a: Box, b: Box): number {
  const i = intersection(a, b);
  const u = area(a) + area(b) - i;
  return u > 0 ? i / u : 0;
}

export interface FilterOptions {
  /** Smallest share of the photo a storage piece may cover. Smaller boxes are treated as items. */
  minArea: number;
  minScore: number;
  /** Two boxes overlapping more than this are the same object. */
  sameObjectIou: number;
  max: number;
}

export const DEFAULT_FILTER: FilterOptions = { minArea: 0.02, minScore: 0.14, sameObjectIou: 0.55, max: 12 };

const clamp = (b: Box): Box => ({ x0: Math.max(0, b.x0), y0: Math.max(0, b.y0), x1: Math.min(1, b.x1), y1: Math.min(1, b.y1) });

/**
 * Keeps large storage furniture and drops everything else:
 *  1. a box whose best label is clutter (monitor, chair, bag…) is not storage;
 *  2. small boxes are items, not furniture;
 *  3. overlapping boxes for the same object collapse to the most confident one;
 *  4. what remains is checked for stacking (one piece standing on another).
 */
export function selectStorage(raw: RawDetection[], opts: FilterOptions = DEFAULT_FILTER): StorageCandidate[] {
  const kindOf = new Map(STORAGE_PROMPTS.map((p) => [p.prompt, p.kind]));
  const familyOf = (label: string): string => FAMILY[kindOf.get(label) ?? 'custom'] ?? label;
  const sorted = raw
    .map((d) => ({ ...d, box: clamp(d.box) }))
    .filter((d) => d.score >= opts.minScore && area(d.box) >= opts.minArea)
    .sort((a, b) => b.score - a.score);

  // Non-maximum suppression across storage *and* clutter labels, so a monitor
  // box that also scores as "a cabinet" is decided by its strongest label.
  const kept: RawDetection[] = [];
  for (const d of sorted) {
    const dup = kept.some(
      (k) =>
        iou(k.box, d.box) > opts.sameObjectIou ||
        // One box mostly inside another of the same family is the same piece seen twice
        // (a desk and "the whole desk area"). Different families may overlap freely:
        // drawers under a table, a shelf standing on a desk.
        (familyOf(k.label) === familyOf(d.label) && intersection(k.box, d.box) / Math.min(area(k.box), area(d.box)) > 0.6),
    );
    if (!dup) kept.push(d);
  }

  const storage = kept.filter((d) => kindOf.has(d.label)).slice(0, opts.max);
  const out: StorageCandidate[] = storage.map((d, i) => ({
    id: `c${i}`, kind: kindOf.get(d.label)!, label: d.label.replace(/^an? /, ''), score: d.score, box: d.box, onTopOf: null,
  }));
  return inferStacking(out);
}

/**
 * A stands on B when A's bottom edge meets B's top edge and they overlap
 * sideways. Photos are perspective views, so the tolerances are generous.
 */
export function inferStacking(list: StorageCandidate[]): StorageCandidate[] {
  return list.map((a) => {
    let best: { id: string; fit: number } | null = null;
    const aw = a.box.x1 - a.box.x0;
    const ah = a.box.y1 - a.box.y0;
    for (const b of list) {
      if (b.id === a.id) continue;
      const bh = b.box.y1 - b.box.y0;
      const overlapX = Math.min(a.box.x1, b.box.x1) - Math.max(a.box.x0, b.box.x0);
      const bw = b.box.x1 - b.box.x0;
      // The lower piece is often half hidden (a bag in front of it), so compare with the narrower of the two.
      if (overlapX < Math.min(aw, bw) * 0.5) continue;
      // A's bottom close to B's top, and A mostly above B.
      const gap = Math.abs(a.box.y1 - b.box.y0);
      const tolerance = Math.max(0.04, Math.min(ah, bh) * 0.35);
      const centreAbove = (a.box.y0 + a.box.y1) / 2 < b.box.y0 + bh * 0.25;
      if (gap > tolerance || !centreAbove) continue;
      const fit = overlapX / Math.min(aw, bw) - gap * 4;
      if (!best || fit > best.fit) best = { id: b.id, fit };
    }
    return { ...a, onTopOf: best?.id ?? null };
  });
}

/** Left-to-right order, the way a person would list what they see. */
export const leftToRight = (list: StorageCandidate[]): StorageCandidate[] =>
  [...list].sort((a, b) => (a.box.x0 + a.box.x1) / 2 - (b.box.x0 + b.box.x1) / 2);
