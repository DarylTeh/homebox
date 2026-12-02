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

/**
 * Tall plain rectangles are easily mistaken for these: doors and doorways read as fridges
 * and wardrobes. They need a more confident match than other furniture.
 */
const DOOR_LIKE = new Set(['a door', 'a doorway']);
/** Labels the detector may still return from older saved runs but that are no longer used. */
const RETIRED = new Set(['a staircase', 'a radiator']);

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
  // tables and worktops
  { prompt: 'a desk', kind: 'table' },
  { prompt: 'a table', kind: 'table' },
  { prompt: 'a dining table', kind: 'table' },
  { prompt: 'a coffee table', kind: 'table' },
  { prompt: 'a kitchen counter', kind: 'counter' },
  { prompt: 'a kitchen island', kind: 'counter' },
  { prompt: 'a bathroom vanity', kind: 'counter' },
  // drawers
  { prompt: 'a chest of drawers', kind: 'drawers' },
  { prompt: 'a drawer unit', kind: 'drawers' },
  { prompt: 'a dresser', kind: 'drawers' },
  { prompt: 'a bedside table', kind: 'drawers' },
  // cabinets
  { prompt: 'a cabinet', kind: 'cabinet' },
  { prompt: 'kitchen cabinets', kind: 'cabinet' },
  { prompt: 'a sideboard', kind: 'cabinet' },
  { prompt: 'a tv console', kind: 'cabinet' },
  { prompt: 'a filing cabinet', kind: 'cabinet' },
  // tall cupboards
  { prompt: 'a cupboard', kind: 'cupboard' },
  { prompt: 'a wardrobe', kind: 'cupboard' },
  { prompt: 'a built-in wardrobe', kind: 'cupboard' },
  // shelving
  { prompt: 'a bookshelf', kind: 'shelf' },
  { prompt: 'a bookcase', kind: 'shelf' },
  { prompt: 'a shelf', kind: 'shelf' },
  { prompt: 'a shelving unit', kind: 'shelf' },
  { prompt: 'a display cabinet', kind: 'shelf' },
  { prompt: 'a shoe rack', kind: 'shoe_rack' },
  { prompt: 'a refrigerator', kind: 'fridge' },
];

/**
 * Things that are common in a room and easily confused with furniture. They
 * are asked for only so a box can be recognised as "not storage" and dropped.
 */
export const CLUTTER_PROMPTS = [
  // on and around furniture
  'a computer monitor', 'a laptop', 'a keyboard', 'a television', 'a lamp', 'a fan', 'a plant', 'a backpack', 'a bag',
  'a cardboard box', 'a suitcase', 'a trunk', 'a trash can', 'a pile of clothes', 'a pillow', 'a blanket', 'a painting',
  // furniture and fittings that do not hold things
  'a chair', 'an office chair', 'a stool', 'a bench', 'a sofa', 'an armchair', 'a bed', 'a crib', 'a piano',
  'a stove', 'an oven', 'a washing machine', 'a sink', 'a bathtub', 'a toilet', 'a fireplace',
  // parts of the room itself
  'a door', 'a doorway', 'a window', 'a curtain', 'a mirror', 'a picture frame', 'a rug', 'a wall', 'the floor', 'the ceiling',
  'a person',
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
  /** Largest share of the photo one piece may cover. A box around nearly everything is not a piece. */
  maxArea: number;
  /** A "refrigerator" needs at least this confidence: plain tall rectangles (doors) read as fridges. */
  fridgeMin: number;
  /**
   * A "refrigerator" below fridgeMin but at or above this is kept as a tall cupboard instead:
   * when no door label claimed the spot, a weak fridge match is usually some other tall unit.
   */
  weakFridgeAsCupboard: number;
  /** A tall cupboard whose box is as narrow as a single door needs at least this confidence. */
  doorShapedMin: number;
  /**
   * A wide "wardrobe" box beats a "door" label on the same spot when its score is at least this
   * share of the door's. Built-in wardrobes are rows of door panels, so the two score closely.
   */
  wardrobeOverDoor: number;
  /**
   * A kitchen counter includes the cabinets and drawers under its worktop, so boxes inside a
   * counter's box are its parts, not separate pieces.
   */
  counterOwnsParts: boolean;
  /** Cabinet boxes side by side at the same height (a run of wall cabinets) are joined into one. */
  mergeRuns: boolean;
  /** Boxes cut off by the photo's left or right edge and narrower than this are ignored. */
  sliverWidth: number;
  /** Two boxes overlapping more than this are the same object. */
  sameObjectIou: number;
  max: number;
}

export const DEFAULT_FILTER: FilterOptions = {
  minArea: 0.02, maxArea: 0.85, minScore: 0.14, sameObjectIou: 0.55, max: 12,
  fridgeMin: 0.3, weakFridgeAsCupboard: 1, doorShapedMin: 0.2, wardrobeOverDoor: 0.6, sliverWidth: 0.1, counterOwnsParts: true, mergeRuns: true,
};

/** A thin strip cut off by the edge of the photo: usually a door frame or the side of something out of shot. */
function isEdgeSliver(b: Box, sliverWidth: number): boolean {
  const w = b.x1 - b.x0;
  const h = b.y1 - b.y0;
  return ((b.x0 < 0.02 || b.x1 > 0.98) && w < sliverWidth) || ((b.y0 < 0.02 || b.y1 > 0.98) && h < 0.1);
}

const clamp = (b: Box): Box => ({ x0: Math.max(0, b.x0), y0: Math.max(0, b.y0), x1: Math.min(1, b.x1), y1: Math.min(1, b.y1) });

/**
 * Keeps large storage furniture and drops everything else:
 *  1. a box whose best label is clutter (monitor, chair, bag…) is not storage;
 *  2. small boxes are items, not furniture;
 *  3. overlapping boxes for the same object collapse to the most confident one;
 *  4. what remains is checked for stacking (one piece standing on another).
 */
export function selectStorage(raw: RawDetection[], opts: FilterOptions = DEFAULT_FILTER, imageAspect = 4 / 3): StorageCandidate[] {
  /** As narrow, for its height, as a single door (about 0.9 m by 2.1 m). Wardrobes are wider. */
  const doorShaped = (b: Box) => ((b.x1 - b.x0) * imageAspect) / Math.max(0.001, b.y1 - b.y0) < 0.5;
  const kindOf = new Map(STORAGE_PROMPTS.map((p) => [p.prompt, p.kind]));
  const familyOf = (label: string): string => FAMILY[kindOf.get(label) ?? 'custom'] ?? label;
  const sorted = raw
    .filter((d) => !RETIRED.has(d.label))
    .map((d) => ({ ...d, box: clamp(d.box) }))
    .filter((d) => d.score >= opts.minScore && area(d.box) >= opts.minArea && area(d.box) <= opts.maxArea && !isEdgeSliver(d.box, opts.sliverWidth))
    .sort((a, b) => b.score - a.score);

  // Non-maximum suppression across storage *and* clutter labels, so a monitor
  // box that also scores as "a cabinet" is decided by its strongest label.
  const kept: RawDetection[] = [];
  for (const d of sorted) {
    // A wide wardrobe that narrowly lost its box to "a door" takes it back.
    if (kindOf.get(d.label) === 'cupboard' && !doorShaped(d.box)) {
      const i = kept.findIndex((k) => DOOR_LIKE.has(k.label) && iou(k.box, d.box) > opts.sameObjectIou && d.score >= k.score * opts.wardrobeOverDoor);
      if (i >= 0) {
        kept[i] = d;
        continue;
      }
    }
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

  // Parts of a bigger piece are not pieces: the compartments of a shelf unit, the doors of a
  // wardrobe. Likewise one loose box drawn around two pieces is not a piece. Whenever one
  // box sits inside another and the outer one is a case or shelving (not a table, which things
  // legitimately stand on and under), only the more confident of the two is kept.
  let storage: RawDetection[] = [];
  const relabel = new Map<RawDetection, string>();
  const inside = (inner: RawDetection, outer: RawDetection) =>
    area(outer.box) >= area(inner.box) && intersection(outer.box, inner.box) / area(inner.box) > 0.75;
  for (const d of kept) {
    if (!kindOf.has(d.label)) continue;
    // A weak "fridge" or "wardrobe" is most likely a door. It stays in `kept` above so that it
    // still claims its box; otherwise the same door would come back as a "cabinet".
    const kind = kindOf.get(d.label)!;
    if (kind === 'fridge' && d.score < opts.fridgeMin) {
      if (d.score < opts.weakFridgeAsCupboard) continue;
      relabel.set(d, 'a cupboard');
    }
    // A wardrobe is a big thing. A small or door-narrow "cupboard" box needs more confidence.
    if (kind === 'cupboard' && d.score < 0.3 && (area(d.box) < 0.05 || (doorShaped(d.box) && d.score < opts.doorShapedMin))) continue;

    // d is less confident than everything already accepted.
    // 1. d lies inside an accepted piece.
    const within = storage.find((k) => inside(d, k));
    if (within) {
      if (familyOf(within.label) !== 'surface' || (opts.counterOwnsParts && kindOf.get(within.label) === 'counter')) {
        if (area(within.box) >= area(d.box) * 1.5) continue; // a part of that piece
      } else if (d.box.x1 - d.box.x0 > (within.box.x1 - within.box.x0) * 0.7 || area(d.box) >= area(within.box) * 0.45) {
        // Inside a table's box: a narrow piece is a separate thing under or in front of it
        // (a drawer pedestal). One as wide as the table is the same furniture seen again
        // under another name (a dresser called both "table" and "drawers").
        continue;
      }
    }
    // 2. d wraps around accepted pieces and is itself a case or shelving.
    if (familyOf(d.label) !== 'surface' || (opts.counterOwnsParts && kindOf.get(d.label) === 'counter')) {
      const parts = storage.filter((k) => inside(k, d) && area(d.box) >= area(k.box) * 1.5);
      if (parts.length) {
        // A far more confident piece inside a vague outer box: the outer box is a loose blob
        // around several things. Similar confidence: the outer box is the real piece (a shelf
        // unit) and what was accepted is one of its shelves.
        if (parts.some((k) => k.score >= d.score * 1.5)) continue;
        storage = storage.filter((k) => !parts.includes(k));
      }
    }
    storage.push(d);
    if (storage.length >= opts.max) break;
  }
  storage = mergeSplitPieces(storage.map((d) => (relabel.has(d) ? { ...d, label: relabel.get(d)! } : d)), familyOf, opts.mergeRuns ? (l) => kindOf.get(l) : undefined);
  const out: StorageCandidate[] = storage.map((d, i) => ({
    id: `c${i}`, kind: kindOf.get(d.label)!, label: d.label.replace(/^an? /, ''), score: d.score, box: d.box, onTopOf: null,
  }));
  return inferStacking(out);
}

/**
 * A bank of drawers is often returned as several boxes, one per drawer or two. Boxes of the
 * same family that line up sideways and overlap vertically are one piece: join them.
 * Two separate units stacked on each other touch but do not overlap, so they stay apart.
 */
function mergeSplitPieces(list: RawDetection[], familyOf: (label: string) => string, kindOfLabel?: (label: string) => StorageKind | undefined): RawDetection[] {
  const out = [...list];
  for (let changed = true; changed; ) {
    changed = false;
    outer: for (let i = 0; i < out.length; i++) {
      for (let j = i + 1; j < out.length; j++) {
        const a = out[i].box;
        const b = out[j].box;
        if (familyOf(out[i].label) !== familyOf(out[j].label) || familyOf(out[i].label) === 'surface') continue;
        const overlapX = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
        const overlapY = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
        const stackedSplit = overlapX >= Math.min(a.x1 - a.x0, b.x1 - b.x0) * 0.8 && overlapY >= Math.min(a.y1 - a.y0, b.y1 - b.y0) * 0.15;
        // A run of cabinets: the same kind, level with each other, touching or overlapping sideways.
        const kind = kindOfLabel?.(out[i].label);
        const run = !!kindOfLabel && kind === 'cabinet' && kindOfLabel(out[j].label) === 'cabinet' && overlapY >= Math.min(a.y1 - a.y0, b.y1 - b.y0) * 0.6 && overlapX >= -0.03;
        if (!stackedSplit && !run) continue;
        const best = out[i].score >= out[j].score ? out[i] : out[j];
        out[i] = { ...best, box: { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) } };
        out.splice(j, 1);
        changed = true;
        break outer;
      }
    }
  }
  return out;
}

/** Below this the detector is guessing; such pieces are shown as "not sure" for the user to check. */
export const UNSURE_BELOW = 0.25;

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
      const tolerance = Math.max(0.035, Math.min(ah, bh) * 0.2);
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
