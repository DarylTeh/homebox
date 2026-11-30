import {
  SCHEMA_VERSION, emptyMeasurement,
  type Connection, type ConnectionKind, type Dir, type EntityBase, type EntityMap, type EntityType, type ID,
  type Item, type Location, type Measurement, type Provenance, type Relation, type Room, type StorageKind,
  type StorageObject, type Wall, type LocationKind,
} from './types';
import { SHAPE_DIRS, type RoomShape } from './geometry';

export function uid(): ID {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  // Fallback for non-secure contexts (plain http on a LAN address).
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

export const now = (): string => new Date().toISOString();

export function base<T extends EntityType>(type: T, houseId: ID, userId: ID, id: ID = uid()): EntityBase & { type: T } {
  const t = now();
  return { id, houseId, type, version: 0, schemaVersion: SCHEMA_VERSION, createdAt: t, updatedAt: t, updatedBy: userId, deletedAt: null };
}

export function entered(mm: number, userId: ID): Measurement {
  return { mm, source: 'entered', verified: true, verifiedAt: now(), verifiedBy: userId };
}

export function estimate(mm: number): Measurement {
  return { mm, source: 'estimate', verified: false };
}

export function makeWalls(shape: RoomShape, existing: Wall[] = []): Wall[] {
  return SHAPE_DIRS[shape].map((dir: Dir, i) => ({
    id: existing[i]?.id ?? uid(),
    dir,
    length: existing[i] && existing[i].dir === dir ? existing[i].length : emptyMeasurement(),
  }));
}

export function makeRoom(houseId: ID, userId: ID, levelId: ID, order: number, name?: string): Room {
  return {
    ...base('room', houseId, userId),
    name: name?.trim() || `Room ${order + 1}`,
    nameConfirmed: !!name?.trim(),
    levelId,
    order,
    walls: makeWalls('rect'),
    ceiling: emptyMeasurement(),
    method: 'tape',
    confirmed: false,
    geometryVersion: 0,
    scanVersion: 0,
    notes: '',
  };
}

export function makeConnection(
  houseId: ID, userId: ID, kind: ConnectionKind, aRoomId: ID, bRoomId: ID | null, fromScan: boolean,
): Connection {
  return {
    ...base('connection', houseId, userId),
    kind,
    a: { roomId: aRoomId, wallId: null, offset: emptyMeasurement() },
    b: bRoomId ? { roomId: bRoomId, wallId: null, offset: emptyMeasurement() } : null,
    width: emptyMeasurement(),
    height: emptyMeasurement(),
    thicknessMm: 100,
    confirmed: false,
    fromScan,
  };
}

export interface StorageTemplate {
  kind: StorageKind;
  label: string;
  /** Typical size in mm, used only for planned objects and as a sketch size. */
  size: { w: number; d: number; h: number };
  locations: { kind: LocationKind; relation: Relation; name: string }[];
}

const inside = (name: string) => ({ kind: 'compartment' as const, relation: 'inside' as const, name });
const on = (name: string) => ({ kind: 'surface' as const, relation: 'on' as const, name });

export const STORAGE_TEMPLATES: StorageTemplate[] = [
  { kind: 'cabinet', label: 'Cabinet', size: { w: 800, d: 450, h: 900 }, locations: [inside('Inside'), on('Top')] },
  { kind: 'cupboard', label: 'Cupboard', size: { w: 900, d: 500, h: 1900 }, locations: [inside('Upper shelf'), inside('Lower shelf')] },
  { kind: 'drawers', label: 'Drawers', size: { w: 800, d: 450, h: 800 }, locations: [inside('Drawer 1'), inside('Drawer 2'), inside('Drawer 3'), on('Top')] },
  { kind: 'shelf', label: 'Shelf unit', size: { w: 900, d: 300, h: 1800 }, locations: [on('Shelf 1'), on('Shelf 2'), on('Shelf 3'), on('Shelf 4')] },
  { kind: 'rack', label: 'Rack', size: { w: 1000, d: 400, h: 1600 }, locations: [on('Level 1'), on('Level 2'), on('Level 3')] },
  { kind: 'shoe_rack', label: 'Shoe rack', size: { w: 700, d: 300, h: 600 }, locations: [on('Row 1'), on('Row 2'), on('Top')] },
  { kind: 'fridge', label: 'Fridge', size: { w: 600, d: 650, h: 1700 }, locations: [inside('Freezer'), inside('Shelves'), inside('Door')] },
  { kind: 'bin', label: 'Bin / box', size: { w: 400, d: 300, h: 300 }, locations: [inside('Inside')] },
  { kind: 'basket', label: 'Basket', size: { w: 350, d: 250, h: 200 }, locations: [inside('Inside')] },
  { kind: 'table', label: 'Table', size: { w: 1200, d: 700, h: 750 }, locations: [on('Tabletop')] },
  { kind: 'counter', label: 'Counter', size: { w: 1800, d: 600, h: 900 }, locations: [on('Countertop'), inside('Cupboard below')] },
  { kind: 'custom', label: 'Custom', size: { w: 600, d: 400, h: 600 }, locations: [inside('Inside')] },
];

export const templateFor = (kind: StorageKind): StorageTemplate => STORAGE_TEMPLATES.find((t) => t.kind === kind)!;

/** A storage object plus its default locations. Sizes are only pre-filled for planned objects. */
export function makeStorage(
  houseId: ID, userId: ID, roomId: ID, kind: StorageKind, provenance: Provenance, ordinal: number, pos: { x: number; y: number },
): { object: StorageObject; locations: Location[] } {
  const t = templateFor(kind);
  const object: StorageObject = {
    ...base('storageObject', houseId, userId),
    roomId,
    kind,
    name: null,
    defaultName: ordinal > 1 ? `${t.label} ${ordinal}` : t.label,
    provenance,
    x: pos.x,
    y: pos.y,
    rot: 0,
    size: provenance === 'planned' ? { ...t.size } : { w: null, d: null, h: null },
    sizeVerified: false,
    onTopOf: null,
    notes: '',
  };
  const locations = t.locations.map((l, index) => makeLocation(houseId, userId, roomId, object.id, l.kind, l.relation, l.name, index, provenance));
  return { object, locations };
}

export function makeLocation(
  houseId: ID, userId: ID, roomId: ID, objectId: ID | null, kind: LocationKind, relation: Relation,
  defaultName: string, index: number, provenance: Provenance, rect: Location['rect'] = null,
): Location {
  return {
    ...base('location', houseId, userId),
    roomId, objectId, kind, relation, name: null, defaultName, index, provenance, rect, notes: '',
  };
}

export function makeItem(houseId: ID, userId: ID, fields: Partial<Item> & { name: string }): Item {
  return {
    ...base('item', houseId, userId),
    aliases: [], category: '', locationId: null, qty: 1, unit: '', qtyKind: 'count',
    lowStockAt: null, expiry: null, size: '', specs: '', barcode: '', notes: '',
    ...fields,
  };
}

export const displayName = (x: { name: string | null; defaultName: string }): string => x.name?.trim() || x.defaultName;

export type AnyOf<T extends EntityType> = EntityMap[T];
