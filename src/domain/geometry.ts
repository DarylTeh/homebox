import type { Connection, ConnectionEnd, Dir, ID, Room, Wall } from './types';

export interface Pt {
  x: number;
  y: number;
}

/** Unit vectors for E, S, W, N in screen-style coordinates (y down). */
export const DIRS: Pt[] = [
  { x: 1, y: 0 },
  { x: 0, y: 1 },
  { x: -1, y: 0 },
  { x: 0, y: -1 },
];

/** Length used to sketch a wall that has not been measured yet. Display only. */
export const PLACEHOLDER_WALL_MM = 3000;
export const DEFAULT_CEILING_MM = 2400;
export const DEFAULT_DOOR_WIDTH_MM = 800;
export const DEFAULT_DOOR_HEIGHT_MM = 2000;

export const wallLen = (w: Wall): number => w.length.mm ?? PLACEHOLDER_WALL_MM;

/** Corner points walking the walls clockwise from the local origin (n + 1 points). */
export function roomPoints(room: Room): Pt[] {
  const pts: Pt[] = [{ x: 0, y: 0 }];
  let x = 0;
  let y = 0;
  for (const w of room.walls) {
    const d = DIRS[w.dir];
    const len = wallLen(w);
    x += d.x * len;
    y += d.y * len;
    pts.push({ x, y });
  }
  return pts;
}

/** How far the wall loop is from closing. {0,0} for a consistent room. */
export function closureError(room: Room): Pt {
  const pts = roomPoints(room);
  return pts[pts.length - 1];
}

export function roomBounds(room: Room): { minX: number; minY: number; maxX: number; maxY: number } {
  const pts = roomPoints(room);
  return {
    minX: Math.min(...pts.map((p) => p.x)),
    minY: Math.min(...pts.map((p) => p.y)),
    maxX: Math.max(...pts.map((p) => p.x)),
    maxY: Math.max(...pts.map((p) => p.y)),
  };
}

export function polygonArea(pts: Pt[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p.x * q.y - q.x * p.y;
  }
  return Math.abs(a) / 2;
}

export function roomArea(room: Room): number {
  return polygonArea(roomPoints(room).slice(0, -1));
}

export function pointInPolygon(p: Pt, poly: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

/** Start point and direction of a wall in room-local coordinates. */
export function wallStart(room: Room, wallId: ID): { start: Pt; dir: Dir; length: number; index: number } | null {
  const pts = roomPoints(room);
  const index = room.walls.findIndex((w) => w.id === wallId);
  if (index < 0) return null;
  return { start: pts[index], dir: room.walls[index].dir, length: wallLen(room.walls[index]), index };
}

/** Wall letters A, B, C… used in sketches and field labels. */
export const wallLetter = (index: number): string => String.fromCharCode(65 + (index % 26));

/* ---------- placement ---------- */

export interface Placement {
  x: number;
  y: number;
  /** Quarter turns clockwise. */
  rot: number;
}

export function rotate(p: Pt, rot: number): Pt {
  switch (((rot % 4) + 4) % 4) {
    case 1:
      return { x: -p.y, y: p.x };
    case 2:
      return { x: -p.x, y: -p.y };
    case 3:
      return { x: p.y, y: -p.x };
    default:
      return { x: p.x, y: p.y };
  }
}

export function toWorld(pl: Placement, p: Pt): Pt {
  const r = rotate(p, pl.rot);
  return { x: r.x + pl.x, y: r.y + pl.y };
}

export function toLocal(pl: Placement, p: Pt): Pt {
  return rotate({ x: p.x - pl.x, y: p.y - pl.y }, 4 - (pl.rot % 4));
}

export function worldPolygon(room: Room, pl: Placement): Pt[] {
  return roomPoints(room)
    .slice(0, -1)
    .map((p) => toWorld(pl, p));
}

export interface LayoutMismatch {
  connectionId: ID;
  /** Distance between where the two rooms put the same doorway. */
  gapMm: number;
  rotated: boolean;
}

export interface HouseLayout {
  placements: Record<ID, Placement>;
  /** Connections that close a loop inconsistently. */
  mismatches: LayoutMismatch[];
  /** Groups of rooms reachable from each other through placed doorways, per level. */
  components: ID[][];
  /** Pairs of rooms whose floor areas overlap. */
  overlaps: [ID, ID][];
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
}

function openingWidth(c: Connection): number {
  return c.width.mm ?? DEFAULT_DOOR_WIDTH_MM;
}

/** Centre of the opening along the wall, in room-local coordinates. */
export function openingCentreLocal(room: Room, end: ConnectionEnd, c: Connection): { p: Pt; dir: Dir } | null {
  if (!end.wallId) return null;
  const w = wallStart(room, end.wallId);
  if (!w) return null;
  const width = Math.min(openingWidth(c), w.length);
  const off = end.offset.mm ?? Math.max(0, (w.length - width) / 2);
  const d = DIRS[w.dir];
  return { p: { x: w.start.x + d.x * (off + width / 2), y: w.start.y + d.y * (off + width / 2) }, dir: w.dir };
}

/** Outward normal of a wall walked clockwise. */
export const outwardDir = (dir: number): number => (dir + 3) % 4;

const LAYOUT_TOLERANCE_MM = 60;
const UNPLACED_GAP_MM = 1500;

/**
 * Derives every room's position from its doorways. Rooms have no stored
 * position: the plan is whatever the measured walls and openings imply, so
 * repairing one room re-flows only what is attached to it.
 */
export function layoutHouse(rooms: Room[], connections: Connection[]): HouseLayout {
  // Plan mode: every room was placed by hand, so there is nothing to derive.
  if (rooms.length && rooms.every((r) => r.pos)) return placedLayout(rooms, connections);
  const byId = new Map(rooms.map((r) => [r.id, r]));
  const placements: Record<ID, Placement> = {};
  const mismatches: LayoutMismatch[] = [];
  const components: ID[][] = [];

  const links = connections.filter(
    (c) => !c.deletedAt && c.kind !== 'stairs' && c.b && c.a.wallId && c.b.wallId && byId.has(c.a.roomId) && byId.has(c.b.roomId)
      && byId.get(c.a.roomId)!.levelId === byId.get(c.b.roomId)!.levelId,
  );
  const adj = new Map<ID, Connection[]>();
  for (const c of links) {
    for (const id of [c.a.roomId, c.b!.roomId]) {
      if (!adj.has(id)) adj.set(id, []);
      adj.get(id)!.push(c);
    }
  }

  const levels = [...new Set(rooms.map((r) => r.levelId))];
  let levelOffsetY = 0;

  for (const levelId of levels) {
    const levelRooms = rooms.filter((r) => r.levelId === levelId).sort((a, b) => a.order - b.order);
    let cursorX = 0;
    let levelMaxY = levelOffsetY;

    for (const seed of levelRooms) {
      if (placements[seed.id]) continue;
      // Place the component with the seed at the origin, then shift it into a free column.
      const local: Record<ID, Placement> = { [seed.id]: { x: 0, y: 0, rot: 0 } };
      const comp: ID[] = [seed.id];
      const queue: ID[] = [seed.id];
      const used = new Set<ID>();
      while (queue.length) {
        const fromId = queue.shift()!;
        for (const c of adj.get(fromId) ?? []) {
          if (used.has(c.id)) continue;
          used.add(c.id);
          const fromEnd = c.a.roomId === fromId ? c.a : c.b!;
          const toEnd = c.a.roomId === fromId ? c.b! : c.a;
          if (toEnd.roomId === fromId) continue; // a room cannot connect to itself
          const from = byId.get(fromId)!;
          const to = byId.get(toEnd.roomId)!;
          const fromPl = local[fromId];
          const fc = openingCentreLocal(from, fromEnd, c);
          const tc = openingCentreLocal(to, toEnd, c);
          if (!fc || !tc) continue;
          const fromWorldDir = (fc.dir + fromPl.rot) % 4;
          const rot = (((fromWorldDir + 2 - tc.dir) % 4) + 4) % 4;
          const n = DIRS[outwardDir(fromWorldDir)];
          const centre = toWorld(fromPl, fc.p);
          const target = { x: centre.x + n.x * c.thicknessMm, y: centre.y + n.y * c.thicknessMm };
          const r = rotate(tc.p, rot);
          const want: Placement = { x: target.x - r.x, y: target.y - r.y, rot };
          const have = local[to.id];
          if (!have) {
            local[to.id] = want;
            comp.push(to.id);
            queue.push(to.id);
          } else {
            const gap = Math.hypot(have.x - want.x, have.y - want.y);
            const rotated = have.rot !== want.rot;
            if (rotated || gap > LAYOUT_TOLERANCE_MM) mismatches.push({ connectionId: c.id, gapMm: Math.round(gap), rotated });
          }
        }
      }
      // Shift the component so it sits to the right of what is already placed.
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const id of comp) {
        for (const p of worldPolygon(byId.get(id)!, local[id])) {
          minX = Math.min(minX, p.x);
          minY = Math.min(minY, p.y);
          maxX = Math.max(maxX, p.x);
          maxY = Math.max(maxY, p.y);
        }
      }
      for (const id of comp) {
        placements[id] = { x: local[id].x - minX + cursorX, y: local[id].y - minY + levelOffsetY, rot: local[id].rot };
      }
      cursorX += maxX - minX + UNPLACED_GAP_MM;
      levelMaxY = Math.max(levelMaxY, levelOffsetY + (maxY - minY));
      components.push(comp);
    }
    levelOffsetY = levelMaxY + UNPLACED_GAP_MM * 2;
  }

  // Overlaps between rooms on the same level.
  const overlaps: [ID, ID][] = [];
  const cells = new Map<ID, Rect[]>();
  for (const r of rooms) cells.set(r.id, rectCells(worldPolygon(r, placements[r.id])));
  for (let i = 0; i < rooms.length; i++) {
    for (let j = i + 1; j < rooms.length; j++) {
      if (rooms[i].levelId !== rooms[j].levelId) continue;
      if (rectsOverlap(cells.get(rooms[i].id)!, cells.get(rooms[j].id)!, 40)) overlaps.push([rooms[i].id, rooms[j].id]);
    }
  }

  const bounds = { minX: 0, minY: 0, maxX: 1000, maxY: 1000 };
  if (rooms.length) {
    bounds.minX = bounds.minY = Infinity;
    bounds.maxX = bounds.maxY = -Infinity;
    for (const r of rooms) {
      for (const p of worldPolygon(r, placements[r.id])) {
        bounds.minX = Math.min(bounds.minX, p.x);
        bounds.minY = Math.min(bounds.minY, p.y);
        bounds.maxX = Math.max(bounds.maxX, p.x);
        bounds.maxY = Math.max(bounds.maxY, p.y);
      }
    }
  }
  return { placements, mismatches, components, overlaps, bounds };
}

/** Layout for rooms that carry their own position. Floors are stacked down the page. */
function placedLayout(rooms: Room[], connections: Connection[]): HouseLayout {
  const placements: Record<ID, Placement> = {};
  let offsetY = 0;
  for (const levelId of [...new Set(rooms.map((r) => r.levelId))]) {
    const level = rooms.filter((r) => r.levelId === levelId);
    const minX = Math.min(...level.map((r) => r.pos!.x));
    const minY = Math.min(...level.map((r) => r.pos!.y));
    let maxY = 0;
    for (const r of level) {
      placements[r.id] = { x: r.pos!.x - minX, y: r.pos!.y - minY + offsetY, rot: 0 };
      maxY = Math.max(maxY, r.pos!.y - minY + wallLen(r.walls[1]));
    }
    offsetY += maxY + 3000;
  }
  // Rooms joined by doors (or stairs).
  const parent = new Map<ID, ID>(rooms.map((r) => [r.id, r.id]));
  const find = (x: ID): ID => (parent.get(x) === x ? x : find(parent.get(x)!));
  for (const c of connections) if (c.b && parent.has(c.a.roomId) && parent.has(c.b.roomId)) parent.set(find(c.a.roomId), find(c.b.roomId));
  const groups = new Map<ID, ID[]>();
  for (const r of rooms) groups.set(find(r.id), [...(groups.get(find(r.id)) ?? []), r.id]);

  const overlaps: [ID, ID][] = [];
  const cells = new Map<ID, Rect[]>();
  for (const r of rooms) cells.set(r.id, rectCells(worldPolygon(r, placements[r.id])));
  for (let i = 0; i < rooms.length; i++) {
    for (let j = i + 1; j < rooms.length; j++) {
      if (rooms[i].levelId === rooms[j].levelId && rectsOverlap(cells.get(rooms[i].id)!, cells.get(rooms[j].id)!, 40)) overlaps.push([rooms[i].id, rooms[j].id]);
    }
  }
  const bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const r of rooms) {
    for (const p of worldPolygon(r, placements[r.id])) {
      bounds.minX = Math.min(bounds.minX, p.x);
      bounds.minY = Math.min(bounds.minY, p.y);
      bounds.maxX = Math.max(bounds.maxX, p.x);
      bounds.maxY = Math.max(bounds.maxY, p.y);
    }
  }
  return { placements, mismatches: [], components: [...groups.values()], overlaps, bounds };
}

interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Decomposes a rectilinear polygon into axis-aligned cells. */
function rectCells(poly: Pt[]): Rect[] {
  const xs = [...new Set(poly.map((p) => Math.round(p.x)))].sort((a, b) => a - b);
  const ys = [...new Set(poly.map((p) => Math.round(p.y)))].sort((a, b) => a - b);
  const out: Rect[] = [];
  for (let i = 0; i < xs.length - 1; i++) {
    for (let j = 0; j < ys.length - 1; j++) {
      const c = { x: (xs[i] + xs[i + 1]) / 2, y: (ys[j] + ys[j + 1]) / 2 };
      if (pointInPolygon(c, poly)) out.push({ x0: xs[i], y0: ys[j], x1: xs[i + 1], y1: ys[j + 1] });
    }
  }
  return out;
}

function rectsOverlap(a: Rect[], b: Rect[], tol: number): boolean {
  for (const p of a) {
    for (const q of b) {
      const ox = Math.min(p.x1, q.x1) - Math.max(p.x0, q.x0);
      const oy = Math.min(p.y1, q.y1) - Math.max(p.y0, q.y0);
      if (ox > tol && oy > tol) return true;
    }
  }
  return false;
}

/* ---------- editing helpers ---------- */

/**
 * Rough adjustment: push wall `index` outward by `delta` mm. The two
 * neighbouring walls stretch or shrink to follow. Returns new wall lengths
 * (mm) and how much the room's local origin moved, so contents can be kept
 * in place. The caller marks the changed lengths as unverified estimates.
 */
export function dragWall(room: Room, index: number, delta: number): { lengths: number[]; originShift: Pt } {
  const n = room.walls.length;
  const lengths = room.walls.map(wallLen);
  const d = room.walls[index].dir;
  const out = outwardDir(d);
  const inward = (d + 1) % 4;
  const prev = (index + n - 1) % n;
  const next = (index + 1) % n;
  const min = 300;
  const apply = (i: number, sign: number) => {
    lengths[i] = Math.max(min, lengths[i] + sign * delta);
  };
  apply(prev, room.walls[prev].dir === out ? 1 : -1);
  apply(next, room.walls[next].dir === inward ? 1 : -1);
  // The local origin is the start of wall 0 / end of the last wall.
  const originShift = { x: 0, y: 0 };
  if (index === 0 || index === n - 1) {
    const o = DIRS[out];
    originShift.x = -o.x * delta || 0;
    originShift.y = -o.y * delta || 0;
  }
  return { lengths, originShift };
}

export type RoomShape = 'rect' | 'L';

/** Wall directions for the built-in room shapes. */
export const SHAPE_DIRS: Record<RoomShape, Dir[]> = {
  rect: [0, 1, 2, 3],
  // An L: full-width top wall, notch cut from the bottom-right corner.
  L: [0, 1, 2, 1, 2, 3],
};

export function shapeOf(room: Room): RoomShape | 'custom' {
  const dirs = room.walls.map((w) => w.dir).join('');
  if (dirs === '0123') return 'rect';
  if (dirs === '012123') return 'L';
  return 'custom';
}
