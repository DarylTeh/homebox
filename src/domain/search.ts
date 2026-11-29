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

export function placeOf(locationId: ID | null, ix: SearchIndex): Place {
  const location = locationId ? ix.locations.get(locationId) ?? null : null;
  if (!location) return { location: null, object: null, room: null, path: 'No location', relation: '' };
  const object = location.objectId ? ix.objects.get(location.objectId) ?? null : null;
  const room = ix.rooms.get(location.roomId) ?? null;
  const parts = [room?.name ?? 'Unknown room'];
  if (object) {
    const single = [...ix.locations.values()].filter((l) => l.objectId === object.id && !l.deletedAt).length === 1;
    parts.push(single ? displayName(object) : `${displayName(object)} · ${displayName(location)}`);
  } else {
    parts.push(displayName(location));
  }
  return { location, object, room, path: parts.join(' → '), relation: location.relation === 'inside' ? 'in' : location.relation };
}

export interface SearchResult {
  item: Item;
  place: Place;
  score: number;
}

const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');

/**
 * Text search over item names, aliases, categories, details and the
 * user-visible names of rooms, storage and locations (custom and default).
 * Every query word must match somewhere; name matches rank first.
 */
export function searchItems(query: string, items: Item[], ix: SearchIndex): SearchResult[] {
  const words = norm(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const out: SearchResult[] = [];
  for (const item of items) {
    if (item.deletedAt) continue;
    const place = placeOf(item.locationId, ix);
    const name = norm(item.name);
    const aliases = item.aliases.map(norm);
    const details = norm([item.category, item.size, item.specs, item.notes, item.barcode, item.unit].join(' '));
    const where = norm(
      [place.room?.name, place.object?.name, place.object?.defaultName, place.location?.name, place.location?.defaultName].filter(Boolean).join(' '),
    );
    let score = 0;
    let all = true;
    for (const w of words) {
      let s = 0;
      if (name === w) s = 12;
      else if (name.startsWith(w)) s = 9;
      else if (name.split(/[\s-]+/).some((t) => t.startsWith(w))) s = 7;
      else if (name.includes(w)) s = 5;
      else if (aliases.some((a) => a.includes(w))) s = 5;
      else if (details.includes(w)) s = 3;
      else if (where.includes(w)) s = 2;
      if (!s) {
        all = false;
        break;
      }
      score += s;
    }
    if (all) out.push({ item, place, score });
  }
  return out.sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name));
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
