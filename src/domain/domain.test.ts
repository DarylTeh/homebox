import { describe, expect, it } from 'vitest';
import { formatLength, parseLength } from './units';
import { parseQuickAdd } from './quickAdd';
import { buildSample } from './sample';
import { closureError, dragWall, layoutHouse } from './geometry';
import { setupIssues, type SetupInput } from './validation';
import { applyEvent } from './sync';
import { CLUTTER_PROMPTS, STORAGE_PROMPTS, leftToRight, selectStorage, type RawDetection } from './storageDetect';
import { doorEnds, nearestWall, rewireDoors, roomRect, snapRect } from './plan';
import { placeFromPhoto, placeInRow, shotFromDoor } from './placement';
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

  it('HDB kitchen: the counter owns the drawers and doors under it, and wall cabinets are one run', () => {
    const kitchen: RawDetection[] = [
      { label: 'a kitchen counter', score: 0.5, box: { x0: 0.38, y0: 0.56, x1: 0.9, y1: 1 } },
      { label: 'a drawer unit', score: 0.4, box: { x0: 0.5, y0: 0.63, x1: 0.62, y1: 0.88 } }, // drawer bank in the counter
      { label: 'a cupboard', score: 0.28, box: { x0: 0.6, y0: 0.66, x1: 0.88, y1: 0.98 } }, // door panels in the counter
      { label: 'kitchen cabinets', score: 0.34, box: { x0: 0.43, y0: 0.22, x1: 0.56, y1: 0.44 } }, // wall cabinets, in three boxes
      { label: 'a cabinet', score: 0.25, box: { x0: 0.54, y0: 0.2, x1: 0.63, y1: 0.44 } },
      { label: 'a cabinet', score: 0.27, box: { x0: 0.64, y0: 0.19, x1: 0.99, y1: 0.45 } },
    ];
    const found = selectStorage(kitchen);
    expect(found.map((c) => c.kind).sort()).toEqual(['cabinet', 'counter']);
    const wall = found.find((c) => c.kind === 'cabinet')!;
    expect([wall.box.x0, wall.box.x1]).toEqual([0.43, 0.99]);
  });

  it('HDB bedroom: a wide built-in wardrobe beats a narrow "door" reading, but a real door does not become one', () => {
    const wardrobe = { x0: 0.56, y0: 0.07, x1: 0.91, y1: 0.9 }; // four door panels wide
    const door = { x0: 0.1, y0: 0.1, x1: 0.24, y1: 0.85 }; // one door wide
    const found = selectStorage([
      { label: 'a door', score: 0.33, box: wardrobe },
      { label: 'a built-in wardrobe', score: 0.3, box: wardrobe },
      { label: 'a door', score: 0.4, box: door },
      { label: 'a wardrobe', score: 0.33, box: door },
    ]);
    expect(found.map((c) => [c.kind, c.box.x0])).toEqual([['cupboard', 0.56]]);
  });

  it('ignores slivers at the edge of the photo and boxes around the whole picture', () => {
    const junk: RawDetection[] = [
      { label: 'a cabinet', score: 0.5, box: { x0: 0, y0: 0.2, x1: 0.09, y1: 0.9 } },
      { label: 'a shelving unit', score: 0.5, box: { x0: 0, y0: 0, x1: 0.99, y1: 0.98 } },
    ];
    expect(selectStorage(junk)).toEqual([]);
  });
});

describe('draw-the-house plan', () => {
  const planRoom = (name: string, x: number, y: number, w: number, d: number): Room => {
    const r = makeRoom(H, U, 'L0', 0, name);
    r.pos = { x, y };
    r.walls = r.walls.map((wall, i) => ({ ...wall, length: entered(i % 2 === 0 ? w : d, U) }));
    r.ceiling = entered(2500, U);
    r.confirmed = true;
    return r;
  };
  const hall = planRoom('Hall', 0, 0, 2000, 3000);
  const kitchen = planRoom('Kitchen', 2000, 0, 3000, 3000);

  it('a door on a shared wall joins the two rooms; elsewhere it leads outside', () => {
    const shared = doorEnds([hall, kitchen], hall, 1, 1000, 800, U); // hall's right wall
    expect(shared.b?.roomId).toBe(kitchen.id);
    expect(shared.b?.wallId).toBe(kitchen.walls[3].id);
    // Kitchen's left wall runs bottom to top, so its offset is measured from the bottom.
    expect(shared.b?.offset.mm).toBe(3000 - 1000 - 800);
    expect(doorEnds([hall, kitchen], hall, 3, 1000, 800, U).b).toBeNull();
  });

  it('uses the hand-placed positions and re-attaches doors when a room moves away', () => {
    const c = makeConnection(H, U, 'door', hall.id, kitchen.id, false);
    Object.assign(c, doorEnds([hall, kitchen], hall, 1, 1000, 800, U), { width: entered(800, U), height: entered(2000, U), confirmed: true });
    const layout = layoutHouse([hall, kitchen], [c]);
    expect(layout.placements[kitchen.id]).toEqual({ x: 2000, y: 0, rot: 0 });
    expect(layout.components).toHaveLength(1);
    const moved = { ...kitchen, pos: { x: 6000, y: 0 } };
    const patches = rewireDoors([hall, moved], [c], U);
    expect(patches).toHaveLength(1);
    expect(patches[0].patch.b).toBeNull();
  });

  it('snaps a dragged room against its neighbour and finds the wall under a dropped door', () => {
    expect(snapRect({ x: 2090, y: 40, w: 3000, d: 3000 }, [roomRect(hall)])).toMatchObject({ x: 2000, y: 0 });
    const hit = nearestWall([hall, kitchen], { x: 3500, y: 3100 })!;
    expect([hit.room.id, hit.wallIndex]).toEqual([kitchen.id, 2]);
  });

  it('plan setup needs a name, a door and a photo for every room — not a video', () => {
    const room = { ...planRoom('', 0, 0, 3000, 3000) };
    const input: SetupInput = {
      house: house({ isSample: undefined, setup: { status: 'draft', mode: 'plan', sessionId: null, connectionsConfirmed: false, storageConfirmed: true } }),
      session: null, rooms: [room], connections: [], segments: [], objects: [], locations: [],
    };
    const ids = setupIssues(input).map((i) => `${i.step}/${i.id.split(':')[0]}`);
    expect(ids.sort()).toEqual(['layout/conn', 'layout/rooms', 'photos/photos']);
    const door = makeConnection(H, U, 'door', room.id, null, false);
    Object.assign(door, doorEnds([room], room, 2, 1000, 800, U), { width: entered(800, U), height: entered(2000, U), confirmed: true });
    const done = { ...room, name: 'Study', nameConfirmed: true, photos: [{ id: 'p', connectionId: door.id, takenAt: 'now' }] };
    expect(setupIssues({ ...input, rooms: [done], connections: [door] })).toEqual([]);
  });
});

describe('placing storage from a door photo', () => {
  // A 4 m × 3 m room photographed from the middle of its bottom wall, landscape.
  const room = makeRoom(H, U, 'L0', 0, 'Room');
  room.walls = room.walls.map((w, i) => ({ ...w, length: entered(i % 2 === 0 ? 4000 : 3000, U) }));
  const shot = shotFromDoor(room, { x: 2000, y: 3000 }, 1600, 1200);
  const tanH = Math.tan((shot.hfov * Math.PI) / 360);
  const tanV = Math.tan((shot.vfov * Math.PI) / 360);
  /** Where a point on the far wall at plan x and a given height appears in the photo. */
  const project = (x: number, y: number, height: number) => {
    const forward = shot.camera.y - y;
    return { u: 0.5 + (x - shot.camera.x) / forward / (2 * tanH), v: 0.5 + (shot.cameraHeightMm - height) / forward / (2 * tanV) };
  };
  const boxOf = (x0: number, x1: number, height: number) => ({ x0: project(x0, 0, 0).u, x1: project(x1, 0, 0).u, y0: project(x0, 0, height).v, y1: 0.99 });

  it('puts pieces against the far wall in the right place and roughly the right size', () => {
    const placed = placeFromPhoto(room, shot, [
      { id: 'a', kind: 'cabinet', box: boxOf(500, 1500, 900), onTopOf: null },
      { id: 'b', kind: 'cupboard', box: boxOf(2600, 3800, 2000), onTopOf: null },
    ]);
    const a = placed.get('a')!;
    const b = placed.get('b')!;
    expect(a.wall).toBe(0);
    expect(Math.abs(a.x - 1000)).toBeLessThanOrEqual(100);
    expect(a.y).toBeLessThan(400);
    expect(Math.abs(a.w - 1000)).toBeLessThanOrEqual(100);
    expect(Math.abs(a.h - 900)).toBeLessThanOrEqual(150);
    expect(Math.abs(b.x - 3200)).toBeLessThanOrEqual(100);
    expect(Math.abs(b.w - 1200)).toBeLessThanOrEqual(100);
    expect(Math.abs(b.h - 2000)).toBeLessThanOrEqual(200);
  });

  it('a row of cupboards along one wall never overlaps and keeps its order', () => {
    const row = [0, 1, 2, 3].map((i) => ({ id: `c${i}`, kind: 'cupboard' as const, box: boxOf(400 + i * 750, 400 + i * 750 + 900, 2000), onTopOf: null }));
    const placed = [...placeFromPhoto(room, shot, row).values()].sort((p, q) => p.x - q.x);
    for (let i = 1; i < placed.length; i++) expect(placed[i].x - placed[i].w / 2).toBeGreaterThanOrEqual(placed[i - 1].x + placed[i - 1].w / 2 - 51);
    expect(placed.every((p) => p.wall === 0 && p.x - p.w / 2 >= -51 && p.x + p.w / 2 <= 4051)).toBe(true);
  });

  it('a piece standing on another shares its spot and gets its own height', () => {
    const base = boxOf(1500, 2500, 800);
    const top = { ...boxOf(1500, 2500, 1500), y1: base.y0 };
    const placed = placeFromPhoto(room, shot, [
      { id: 'base', kind: 'drawers', box: base, onTopOf: null },
      { id: 'top', kind: 'shelf', box: top, onTopOf: 'base' },
    ]);
    expect([placed.get('top')!.x, placed.get('top')!.y]).toEqual([placed.get('base')!.x, placed.get('base')!.y]);
    expect(Math.abs(placed.get('top')!.h - 700)).toBeLessThanOrEqual(200);
  });

  it('a table whose feet are in front of the far wall is left free-standing', () => {
    // Portrait photo, phone tilted 15° down. The table's feet are about 1.5 m into the room.
    const tilted = shotFromDoor(room, { x: 2000, y: 3000 }, 1200, 1600, 15);
    const tv = Math.tan((tilted.vfov * Math.PI) / 360);
    const footRow = 0.5 + Math.tan(Math.atan(tilted.cameraHeightMm / 1500) - (15 * Math.PI) / 180) / (2 * tv);
    const placed = placeFromPhoto(room, tilted, [{ id: 'table', kind: 'table', box: { x0: 0.3, x1: 0.7, y0: 0.6, y1: footRow }, onTopOf: null }]);
    expect(placed.get('table')!.wall).toBeNull();
    expect(Math.abs(placed.get('table')!.y - 1000)).toBeLessThanOrEqual(150);
  });

  it('works from a door at the side of the room, looking diagonally across it', () => {
    // Door in the bottom-left corner (typical HDB bedroom). The camera aims at the middle of the room.
    const corner = shotFromDoor(room, { x: 450, y: 3000 }, 1600, 1200);
    expect(corner.facing.x).toBeGreaterThan(0.3); // looking across, not straight ahead
    const th = Math.tan((corner.hfov * Math.PI) / 360);
    const right = { x: -corner.facing.y, y: corner.facing.x };
    /** Horizontal image position of a point on the floor plan, seen from the corner door. */
    const u = (x: number, y: number) => {
      const dx = x - corner.camera.x;
      const dy = y - corner.camera.y;
      return 0.5 + (dx * right.x + dy * right.y) / (dx * corner.facing.x + dy * corner.facing.y) / (2 * th);
    };
    // A wardrobe on the far (top) wall towards the right, and a cabinet half-way down the right-hand wall.
    const placed = placeFromPhoto(room, corner, [
      { id: 'wardrobe', kind: 'cupboard', box: { x0: u(2400, 0), x1: u(3600, 0), y0: 0.1, y1: 0.99 }, onTopOf: null },
      { id: 'side', kind: 'cabinet', box: { x0: u(4000, 900), x1: u(4000, 1900), y0: 0.3, y1: 0.99 }, onTopOf: null },
    ]);
    const w = placed.get('wardrobe')!;
    const s = placed.get('side')!;
    expect(w.wall).toBe(0);
    expect(Math.abs(w.x - 3000)).toBeLessThanOrEqual(150);
    expect(Math.abs(w.w - 1200)).toBeLessThanOrEqual(150);
    expect(s.wall).toBe(1);
    expect(s.rot).toBe(90);
    expect(Math.abs(s.y - 1400)).toBeLessThanOrEqual(150);
    expect(s.x).toBeGreaterThan(3600);
  });

  it('without a door photo, pieces are lined up side by side', () => {
    const placed = [...placeInRow(room, [0, 1, 2].map((i) => ({ id: `r${i}`, kind: 'cupboard' as const, box: { x0: i * 0.3, y0: 0.2, x1: i * 0.3 + 0.25, y1: 0.9 }, onTopOf: null }))).values()];
    expect(placed.map((p) => p.x)).toEqual([...placed.map((p) => p.x)].sort((a, b) => a - b));
    for (let i = 1; i < placed.length; i++) expect(placed[i].x - placed[i].w / 2).toBeGreaterThanOrEqual(placed[i - 1].x + placed[i - 1].w / 2);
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
