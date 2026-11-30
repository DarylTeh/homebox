import type { ID, Item, Location, Room, StorageObject } from './types';
import { displayName } from './factory';

export interface Place {
  location: Location | null;
  object: StorageObject | null;
  room: Room | null;
  /** "Kitchen → Entryway table · Top" */
  path: string;
  /** "in" / "on" / "at" wording for the location. */
  relation: string;
}

export interface SearchIndex {
  rooms: Map<ID, Room>;
  objects: Map<ID, StorageObject>;
  locations: Map<ID, Location>;
}

export function buildIndex(rooms: Room[], objects: StorageObject[], locations: Location[]): SearchIndex {
  return {
    rooms: new Map(rooms.map((r) => [r.id, r])),
    objects: new Map(objects.map((o) => [o.id, o])),
    locations: new Map(locations.map((l) => [l.id, l])),
  };
}

const placesIn = (objectId: ID, ix: SearchIndex): number => {
  let n = 0;
  for (const l of ix.locations.values()) if (l.objectId === objectId && !l.deletedAt) n++;
  return n;
};

export function placeOf(locationId: ID | null, ix: SearchIndex): Place {
  const location = locationId ? ix.locations.get(locationId) ?? null : null;
  if (!location) return { location: null, object: null, room: null, path: 'No location yet', relation: '' };
  const object = location.objectId ? ix.objects.get(location.objectId) ?? null : null;
  const room = ix.rooms.get(location.roomId) ?? null;
  const parts = [room?.name ?? 'Unknown room'];
  if (object) parts.push(placesIn(object.id, ix) === 1 ? displayName(object) : `${displayName(object)} · ${displayName(location)}`);
  else parts.push(displayName(location));
  return { location, object, room, path: parts.join(' → '), relation: location.relation === 'inside' ? 'in' : location.relation };
}

/** "in Fridge · Freezer", "on Entryway table", "at Corner by the window" — without the room. */
export function placePhrase(p: Place): string {
  if (!p.location) return 'with no location yet';
  return `${p.relation} ${p.path.split(' → ').slice(1).join(' → ')}`;
}

export interface SearchResult {
  item: Item;
  place: Place;
  score: number;
  /** Found only by allowing for a typo; shown as a suggestion, not a match. */
  approximate?: boolean;
}

const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');

/** Words of a text: lower-case, accents removed, split on anything that is not a letter or digit. */
export const words = (s: string): string[] => norm(s).split(/[^a-z0-9]+/).filter(Boolean);

/** Light plural stemming so "cables" finds "cable" and "battery" finds "batteries". */
export function stem(w: string): string {
  if (w.length <= 3) return w;
  if (w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (/(ches|shes|xes|sses)$/.test(w)) return w.slice(0, -2);
  if (w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us')) return w.slice(0, -1);
  return w;
}

/** True when a and b differ by at most `max` single-character edits (insert, delete, replace, swap). */
export function within(a: string, b: string, max: number): boolean {
  if (Math.abs(a.length - b.length) > max) return false;
  let prev2: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur[j] = v;
      best = Math.min(best, v);
    }
    if (best > max) return false;
    prev2 = prev;
    prev = cur;
  }
  return prev[b.length] <= max;
}

interface Field {
  tokens: string[];
  stems: string[];
  /** All words run together, so "usbc" finds "USB-C" and "icecream" finds "ice cream". */
  compact: string;
}

const field = (text: string): Field => {
  const tokens = words(text);
  return { tokens, stems: tokens.map(stem), compact: tokens.join('') };
};

/**
 * How well one query word matches a field:
 * 4 whole word, 3 start of a word, 2 inside the text, 1 probable typo, 0 no match.
 */
function wordScore(w: string, f: Field, fuzzy = false): number {
  const ws = stem(w);
  if (f.tokens.includes(w) || f.stems.includes(ws)) return 4;
  if (f.tokens.some((t) => t.startsWith(w)) || (ws.length >= 3 && f.stems.some((t) => t.startsWith(ws)))) return 3;
  if (w.length >= 3 && f.compact.includes(w)) return 2;
  if (fuzzy && ws.length >= 4 && f.stems.some((t) => within(ws, t, ws.length >= 8 ? 2 : 1))) return 1;
  return 0;
}

/**
 * Text search over item names, aliases, categories, details and the
 * user-visible names of rooms, storage and places (custom and default).
 * Every query word must match somewhere. Plurals, hyphens and run-together
 * words are treated as the same word; matches in the item name rank first.
 * Only when nothing matches are single typos in item names allowed, and those
 * results are marked approximate.
 */
export function searchItems(query: string, items: Item[], ix: SearchIndex): SearchResult[] {
  const exact = matchItems(query, items, ix, false);
  return exact.length ? exact : matchItems(query, items, ix, true).map((r) => ({ ...r, approximate: true }));
}

function matchItems(query: string, items: Item[], ix: SearchIndex, fuzzy: boolean): SearchResult[] {
  const q = words(query);
  if (!q.length) return [];
  const out: SearchResult[] = [];
  for (const item of items) {
    if (item.deletedAt) continue;
    const place = placeOf(item.locationId, ix);
    const fields: [Field, number][] = [
      [field(item.name), 3],
      [field(item.aliases.join(' ')), 2.5],
      [field([item.category, item.size, item.specs, item.notes, item.barcode, item.unit].join(' ')), 1.5],
      [field([place.room?.name, place.object?.name, place.object?.defaultName, place.location?.name, place.location?.defaultName].filter(Boolean).join(' ')), 1],
    ];
    let score = 0;
    let all = true;
    for (const w of q) {
      // Typos are only forgiven in the item's own name and aliases.
      const best = Math.max(...fields.map(([f, weight], i) => wordScore(w, f, fuzzy && i < 2) * weight));
      if (!best) {
        all = false;
        break;
      }
      score += best;
    }
    if (all) out.push({ item, place, score });
  }
  return out.sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name));
}

export interface PlaceResult {
  kind: 'room' | 'object' | 'location';
  id: ID;
  roomId: ID;
  label: string;
  score: number;
}

/**
 * Rooms, storage and places whose own name matches the query, so searching
 * "shoe rack" finds the shoe rack even when it is empty. Words may also match
 * the names above it ("kitchen fridge"), but at least one must match its own.
 */
export function searchPlaces(query: string, ix: SearchIndex): PlaceResult[] {
  const q = words(query);
  if (!q.length) return [];
  const out: PlaceResult[] = [];
  const consider = (kind: PlaceResult['kind'], id: ID, roomId: ID, own: string, parents: string, label: string) => {
    const o = field(own);
    const p = field(parents);
    let score = 0;
    let ownHit = false;
    for (const w of q) {
      const a = wordScore(w, o);
      const b = wordScore(w, p);
      if (a < 2 && b < 2) return; // typo-level matches are too loose for place names
      if (a >= 2) ownHit = true;
      score += Math.max(a * 2, b);
    }
    if (ownHit) out.push({ kind, id, roomId, label, score });
  };
  for (const r of ix.rooms.values()) consider('room', r.id, r.id, r.name, '', r.name);
  for (const o of ix.objects.values()) {
    const room = ix.rooms.get(o.roomId)?.name ?? '';
    consider('object', o.id, o.roomId, `${o.name ?? ''} ${o.defaultName}`, room, `${room} → ${displayName(o)}`);
  }
  for (const l of ix.locations.values()) {
    const o = l.objectId ? ix.objects.get(l.objectId) : null;
    // A storage piece with a single place is already listed as the piece itself.
    if (o && placesIn(o.id, ix) === 1) continue;
    const room = ix.rooms.get(l.roomId)?.name ?? '';
    consider('location', l.id, l.roomId, `${l.name ?? ''} ${l.defaultName}`, `${room} ${o ? displayName(o) : ''}`, placeOf(l.id, ix).path);
  }
  return out.sort((a, b) => b.score - a.score || a.label.localeCompare(b.label)).slice(0, 6);
}

export const isLowStock = (i: Item): boolean => i.qty > 0 && i.lowStockAt !== null && i.qty <= i.lowStockAt;
export const isOut = (i: Item): boolean => i.qty <= 0;

export function expiryState(i: Item, today = new Date()): 'none' | 'expired' | 'soon' | 'ok' {
  if (!i.expiry) return 'none';
  const days = (new Date(i.expiry).getTime() - today.getTime()) / 86_400_000;
  if (days < 0) return 'expired';
  if (days < 7) return 'soon';
  return 'ok';
}
