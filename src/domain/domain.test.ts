import { describe, expect, it } from 'vitest';
import { formatLength, parseLength } from './units';
import { parseQuickAdd } from './quickAdd';
import { buildSample } from './sample';
import { closureError, dragWall, layoutHouse } from './geometry';
import { setupIssues, type SetupInput } from './validation';
import { applyEvent } from './sync';
import { CLUTTER_PROMPTS, STORAGE_PROMPTS, leftToRight, selectStorage, type RawDetection } from './storageDetect';
import { MESSY_BEDROOM, WARDROBE_BEDROOM, WORKSHOP_BENCH, type Row } from './storageDetect.fixtures';
import { buildIndex, searchItems, searchPlaces } from './search';
import { base, entered, estimate, makeConnection, makeRoom, makeWalls } from './factory';
import type { Connection, Entity, House, Item, Location, Room, StorageObject, SyncEvent } from './types';

const H = 'house-1';
const U = 'user-1';

function house(over: Partial<House> = {}): House {
  return {
    ...base('house', H, U, H), name: 'Test', units: 'metric', levels: [{ id: 'L0', name: 'Ground', index: 0 }],
    setup: { status: 'draft', sessionId: null, connectionsConfirmed: true, storageConfirmed: true }, isSample: true, ...over,
  };
}

function sampleInput(): SetupInput {
  const all = buildSample(H, U, 'L0');
  const of = <T extends Entity>(t: string) => all.filter((e) => e.type === t) as T[];
  return { house: house(), session: null, rooms: of<Room>('room'), connections: of<Connection>('connection'), segments: [], objects: of<StorageObject>('storageObject'), locations: of<Location>('location') };
}

describe('units', () => {
  it('parses metric and imperial entry', () => {
    expect(parseLength('3.45', 'm')).toBe(3450);
    expect(parseLength('3,45', 'm')).toBe(3450);
    expect(parseLength('345', 'cm')).toBe(3450);
    expect(parseLength("11' 6\"", 'ft')).toBe(Math.round(11 * 304.8 + 6 * 25.4));
    expect(parseLength('11 6', 'ft')).toBe(Math.round(11 * 304.8 + 6 * 25.4));
    expect(parseLength('6 1/2', 'in')).toBe(Math.round(6.5 * 25.4));
    expect(parseLength('abc', 'm')).toBeNull();
  });
  it('formats lengths', () => {
    expect(formatLength(3450, 'metric')).toBe('3.45 m');
    expect(formatLength(3505, 'imperial')).toBe(`11' 6"`);
  });
});

describe('quick add', () => {
  it('parses the example from the brief', () => {
    const r = parseQuickAdd('5 USB-C cables, 1 box rubber bands, 2 tubs vanilla ice cream');
    expect(r.map((e) => [e.qty, e.unit, e.name])).toEqual([[5, '', 'USB-C cable'], [1, 'box', 'Rubber bands'], [2, 'tub', 'Vanilla ice cream']]);
    expect(r.every((e) => e.doubts.length === 0)).toBe(true);
  });
  it('handles measures, number words and flags ambiguity', () => {
    const [flour, eggs, tape, weird] = parseQuickAdd('500g flour, a dozen eggs, tape, 2 4-packs of soda');
    expect([flour.qty, flour.unit, flour.qtyKind]).toEqual([500, 'g', 'measure']);
    expect(eggs.qty).toBe(12);
    expect(tape.doubts.length).toBeGreaterThan(0);
    expect(weird.doubts.length).toBeGreaterThan(0);
  });
});

describe('geometry and setup gate', () => {
  it('lays out the sample flat with no issues', () => {
    const input = sampleInput();
    const layout = layoutHouse(input.rooms, input.connections);
    expect(layout.components).toHaveLength(1);
    expect(layout.overlaps).toHaveLength(0);
    expect(layout.mismatches).toHaveLength(0);
    expect(setupIssues(input, layout)).toEqual([]);
  });

  it('blocks completion without video, measurements and doorways', () => {
    const room = makeRoom(H, U, 'L0', 0);
    const issues = setupIssues({ house: house({ isSample: undefined, setup: { status: 'draft', sessionId: null, connectionsConfirmed: false, storageConfirmed: false } }), session: null, rooms: [room], connections: [], segments: [], objects: [], locations: [] });
    const ids = issues.map((i) => i.id).join(' ');
    expect(ids).toContain('capture:none');
    expect(ids).toContain(`rooms:name:${room.id}`);
    expect(ids).toContain(`measure:${room.id}:ceiling:missing`);
    expect(ids).toContain(`conn:room:${room.id}`);
    expect(ids).toContain('storage:all');
    expect(issues.filter((i) => i.step === 'measure')).toHaveLength(5);
  });

  it('never accepts an estimate as verified, and flags contradictory walls', () => {
    const input = sampleInput();
    const r = input.rooms[0];
    r.walls[0].length = estimate(2000);
    expect(setupIssues(input).some((i) => i.id.endsWith(':estimate'))).toBe(true);
    r.walls[0].length = entered(2600, U);
    expect(closureError(r).x).toBe(600);
    expect(setupIssues(input).some((i) => i.id.endsWith(':closure'))).toBe(true);
  });

  it('detects a doorway that does not fit and a disconnected room', () => {
    const input = sampleInput();
    input.connections[1].a.offset = entered(2200, U); // 2.2 m + 0.8 m on a 2.4 m wall
    expect(setupIssues(input).some((i) => i.id.endsWith(':fit'))).toBe(true);
    const lonely = { ...makeRoom(H, U, 'L0', 9, 'Shed'), confirmed: true, ceiling: entered(2400, U) };
    lonely.walls = makeWalls('rect').map((w, i) => ({ ...w, length: entered(i % 2 ? 2000 : 3000, U) }));
    const again = sampleInput();
    again.rooms.push(lonely);
    const ids = setupIssues(again).map((i) => i.id);
    expect(ids).toContain(`conn:room:${lonely.id}`);
    expect(ids).toContain('conn:disconnected');
  });

  it('reports a loop of rooms that does not line up', () => {
    const input = sampleInput();
    const [, kitchen, living] = input.rooms;
    const c = makeConnection(H, U, 'door', kitchen.id, living.id, false);
    c.a = { roomId: kitchen.id, wallId: kitchen.walls[2].id, offset: entered(200, U) };
    c.b = { roomId: living.id, wallId: living.walls[0].id, offset: entered(200, U) };
    c.width = entered(800, U);
    c.height = entered(2000, U);
    c.confirmed = true;
    input.connections.push(c);
    expect(layoutHouse(input.rooms, input.connections).mismatches).toHaveLength(1);
  });

  it('drags a wall and keeps the room closed', () => {
    const r = sampleInput().rooms[0];
    const d = dragWall(r, 1, 500); // push the right wall out
    expect(d.lengths).toEqual([2500, 2400, 2500, 2400]);
    const top = dragWall(r, 0, 300);
    expect(top.lengths).toEqual([2000, 2700, 2000, 2700]);
    expect(top.originShift).toEqual({ x: 0, y: 300 });
  });
});

describe('sync rules', () => {
  const item = { ...base('item', H, U, 'i1'), name: 'Cable', qty: 3, version: 1 } as unknown as Item;
  const ev = (over: Partial<SyncEvent>): SyncEvent => ({ id: 'e', houseId: H, entityType: 'item', entityId: 'i1', op: 'upsert', patch: {}, baseVersion: 1, actorId: U, clientId: 'c', createdAt: '2026-01-01T00:00:00Z', ...over });

  it('adds concurrent quantity deltas', () => {
    const a = applyEvent(item, ev({ op: 'adjust', patch: { qty: 2 } }));
    const b = a.ok ? applyEvent(a.entity, ev({ op: 'adjust', patch: { qty: -1 } })) : a;
    expect(b.ok && (b.entity as Item).qty).toBe(4);
    expect(b.ok && b.entity.version).toBe(3);
  });
  it('lets tombstones win, but allows an explicit restore', () => {
    const del = applyEvent(item, ev({ op: 'delete' }));
    if (!del.ok) throw new Error('delete failed');
    expect(applyEvent(del.entity, ev({ patch: { name: 'X' } }))).toEqual({ ok: false, reason: 'deleted' });
    const back = applyEvent(del.entity, ev({ patch: { deletedAt: null } }));
    expect(back.ok && back.entity.deletedAt).toBeNull();
  });
  it('merges field by field', () => {
    const a = applyEvent(item, ev({ patch: { name: 'USB cable' } }));
    const b = a.ok ? applyEvent(a.entity, ev({ patch: { category: 'Electronics' } })) : a;
    expect(b.ok && [(b.entity as Item).name, (b.entity as Item).category]).toEqual(['USB cable', 'Electronics']);
  });
});

describe('storage detection', () => {
  // Detector output for a real, cluttered desk photo (boxes as fractions of the image).
  const raw: RawDetection[] = [
    { label: 'a table', score: 0.382, box: { x0: 0.44, y0: 0.51, x1: 1, y1: 0.99 } }, // black table
    { label: 'a drawer unit', score: 0.338, box: { x0: 0.34, y0: 0.61, x1: 0.45, y1: 0.81 } }, // black drawers
    { label: 'a shelving unit', score: 0.325, box: { x0: 0.08, y0: 0.22, x1: 0.45, y1: 0.47 } }, // wood shelf
    { label: 'a computer monitor', score: 0.31, box: { x0: 0.78, y0: 0.32, x1: 1, y1: 0.54 } },
    { label: 'a fan', score: 0.3, box: { x0: 0.05, y0: 0.5, x1: 0.33, y1: 0.99 } },
    { label: 'a backpack', score: 0.27, box: { x0: 0.33, y0: 0.72, x1: 0.62, y1: 0.99 } },
    { label: 'a drawer unit', score: 0.237, box: { x0: 0.34, y0: 0.6, x1: 0.54, y1: 0.82 } }, // duplicate
    { label: 'a desk', score: 0.218, box: { x0: 0, y0: 0.44, x1: 0.56, y1: 0.88 } }, // wood table
    { label: 'a shelving unit', score: 0.164, box: { x0: 0.34, y0: 0.41, x1: 0.59, y1: 0.58 } }, // white drawers
    { label: 'a shelf', score: 0.157, box: { x0: 0.01, y0: 0.33, x1: 0.41, y1: 0.5 } }, // duplicate of the shelf
    { label: 'a laptop', score: 0.2, box: { x0: 0.02, y0: 0.44, x1: 0.2, y1: 0.53 } }, // small: an item
    { label: 'a shelving unit', score: 0.123, box: { x0: 0.31, y0: 0.42, x1: 0.59, y1: 0.83 } }, // weak
    { label: 'a desk', score: 0.108, box: { x0: 0.02, y0: 0.53, x1: 1, y1: 0.99 } }, // weak, whole scene
  ];

  it('keeps only the storage furniture and drops clutter and duplicates', () => {
    const found = leftToRight(selectStorage(raw));
    expect(found.map((c) => c.kind)).toEqual(['shelf', 'table', 'drawers', 'shelf', 'table']);
    expect(found.map((c) => c.label)).toEqual(['shelving unit', 'desk', 'drawer unit', 'shelving unit', 'table']);
  });

  it('works out what stands on what', () => {
    const found = selectStorage(raw);
    const by = (label: string, x0: number) => found.find((c) => c.label === label && c.box.x0 === x0)!;
    const woodShelf = by('shelving unit', 0.08);
    const whiteDrawers = by('shelving unit', 0.34);
    expect(found.find((c) => c.id === woodShelf.onTopOf)?.label).toBe('desk');
    expect(found.find((c) => c.id === whiteDrawers.onTopOf)?.label).toBe('drawer unit');
    expect(found.filter((c) => c.onTopOf === null).map((c) => c.label).sort()).toEqual(['desk', 'drawer unit', 'table']);
  });
});

describe('storage detection on real cluttered rooms', () => {
  const all = [...STORAGE_PROMPTS.map((p) => p.prompt), ...CLUTTER_PROMPTS];
  const toRaw = (rows: Row[]): RawDetection[] =>
    rows.map(([label, score, x0, y0, x1, y1]) => ({ label: all.find((p) => p.replace(/^(an?|the) /, '') === label.replace(/^the /, '')) ?? label, score, box: { x0, y0, x1, y1 } }));
  const summary = (rows: Row[]) => leftToRight(selectStorage(toRaw(rows))).map((c) => `${c.kind}@${c.box.x0.toFixed(2)}`);

  it('bedroom: keeps the wardrobe, chest of drawers and bedside cabinet; drops the mirror, bed, rug and a blob', () => {
    expect(summary(WARDROBE_BEDROOM)).toEqual(['drawers@0.08', 'cupboard@0.54', 'drawers@0.72']);
  });

  it('workshop: one bank of drawers is one piece, next to the bench', () => {
    const found = leftToRight(selectStorage(toRaw(WORKSHOP_BENCH)));
    expect(found.map((c) => c.kind)).toEqual(['table', 'drawers']);
    const drawers = found[1].box;
    expect(drawers.y0).toBeLessThan(0.6); // joined from the separate drawer boxes
    expect(drawers.y1).toBeGreaterThan(0.9);
  });

  it('messy bedroom: one dresser is not counted three times, and a door is not a wardrobe', () => {
    expect(summary(MESSY_BEDROOM)).toEqual(['table@0.08', 'shelf@0.45']);
  });

  it('ignores slivers at the edge of the photo and boxes around the whole picture', () => {
    const junk: RawDetection[] = [
      { label: 'a cabinet', score: 0.5, box: { x0: 0, y0: 0.2, x1: 0.09, y1: 0.9 } },
      { label: 'a shelving unit', score: 0.5, box: { x0: 0, y0: 0, x1: 0.99, y1: 0.98 } },
    ];
    expect(selectStorage(junk)).toEqual([]);
  });
});

describe('search', () => {
  it('finds items by name, alias and place name, and survives renames', () => {
    const all = buildSample(H, U, 'L0');
    const of = <T extends Entity>(t: string) => all.filter((e) => e.type === t) as T[];
    const rooms = of<Room>('room');
    const ix = buildIndex(rooms, of<StorageObject>('storageObject'), of<Location>('location'));
    const items = of<Item>('item');
    const usb = searchItems('usb', items, ix)[0];
    expect(usb.item.name).toBe('USB-C cable');
    expect(usb.place.path).toBe('Entryway → Entryway table');
    expect(searchItems('type c', items, ix)[0].item.name).toBe('USB-C cable');
    expect(searchItems('wardrobe', items, ix).map((r) => r.item.name)).toContain('Passport');
    const names = (q: string) => searchItems(q, items, ix).map((r) => r.item.name);
    // plurals, hyphens, run-together words and typos
    expect(names('cables')).toEqual(['HDMI cable', 'USB-C cable']);
    expect(names('battery')).toEqual(['AA batteries']);
    expect(names('usbc')).toEqual(['USB-C cable']);
    expect(names('ice-cream')).toEqual(['Vanilla ice cream']);
    expect(names('icecream')).toEqual(['Vanilla ice cream']);
    expect(names('pasport')).toEqual(['Passport']);
    expect(names('milk fridge')).toEqual(['Milk']);
    expect(names('zzz')).toEqual([]);
    // an exact name outranks a looser match
    expect(names('rice')[0]).toBe('Rice');
    // places are found even when nothing is stored there
    expect(searchPlaces('shoe rack', ix)[0].label).toBe('Entryway → Shoe rack');
    expect(searchPlaces('kitchen', ix).map((p) => p.kind)).toEqual(['room']);
    expect(searchPlaces('kitchen fridge', ix)[0].label).toBe('Kitchen → Fridge');
    expect(searchPlaces('freezer', ix)[0].label).toBe('Kitchen → Fridge · Freezer');
    rooms[0].name = 'Hall';
    expect(searchItems('hall', items, buildIndex(rooms, of<StorageObject>('storageObject'), of<Location>('location'))).length).toBeGreaterThan(0);
  });
});
