import type { Connection, ConnectionEnd, ID, Room } from './types';
import { DIRS, wallLen, type Pt } from './geometry';
import { entered } from './factory';

/**
 * Draw-the-house plan: rooms are rectangles placed by hand on a grid (like
 * arranging displays), and doors are dropped onto walls. A door on a wall
 * shared by two rooms connects them; otherwise it leads outside.
 */
export const GRID_MM = 100;
export const DEFAULT_CEILING_PLAN_MM = 2500;
export const DEFAULT_DOOR_MM = 800;
export const MIN_ROOM_MM = 800;
/** Rooms closer than this across a wall count as sharing it (wall thickness, sloppy dragging). */
const ADJACENT_MM = 300;
const SNAP_EDGE_MM = 200;

export const snap = (v: number): number => Math.round(v / GRID_MM) * GRID_MM;

export interface Rect {
  x: number;
  y: number;
  w: number;
  d: number;
}

export const roomRect = (r: Room): Rect => ({ x: r.pos?.x ?? 0, y: r.pos?.y ?? 0, w: wallLen(r.walls[0]), d: wallLen(r.walls[1]) });

/** Start point of wall `i` (0 top, 1 right, 2 bottom, 3 left; walked clockwise) in plan coordinates. */
export function wallStartPt(rect: Rect, i: number): Pt {
  return [
    { x: rect.x, y: rect.y },
    { x: rect.x + rect.w, y: rect.y },
    { x: rect.x + rect.w, y: rect.y + rect.d },
    { x: rect.x, y: rect.y + rect.d },
  ][i];
}

export const wallLength = (rect: Rect, i: number): number => (i % 2 === 0 ? rect.w : rect.d);

/** Where a new room goes: to the right of everything on that floor. */
export function nextRoomPos(rooms: Room[]): Pt {
  if (!rooms.length) return { x: 0, y: 0 };
  const rects = rooms.map(roomRect);
  return { x: Math.max(...rects.map((r) => r.x + r.w)), y: Math.min(...rects.map((r) => r.y)) };
}

/** Grid snapping plus edge snapping, so dragged rooms click together and share walls. */
export function snapRect(rect: Rect, others: Rect[]): Rect {
  let x = snap(rect.x);
  let y = snap(rect.y);
  let bestX = SNAP_EDGE_MM;
  let bestY = SNAP_EDGE_MM;
  for (const o of others) {
    const nearY = rect.y < o.y + o.d + SNAP_EDGE_MM && rect.y + rect.d > o.y - SNAP_EDGE_MM;
    const nearX = rect.x < o.x + o.w + SNAP_EDGE_MM && rect.x + rect.w > o.x - SNAP_EDGE_MM;
    if (nearY) {
      for (const cand of [o.x + o.w, o.x - rect.w, o.x, o.x + o.w - rect.w]) {
        const dist = Math.abs(rect.x - cand);
        if (dist < bestX) { bestX = dist; x = cand; }
      }
    }
    if (nearX) {
      for (const cand of [o.y + o.d, o.y - rect.d, o.y, o.y + o.d - rect.d]) {
        const dist = Math.abs(rect.y - cand);
        if (dist < bestY) { bestY = dist; y = cand; }
      }
    }
  }
  return { ...rect, x, y };
}

export interface WallHit {
  room: Room;
  wallIndex: number;
  /** Distance along the wall from its start corner to the point. */
  along: number;
  dist: number;
}

/** The wall nearest to a point in the plan, for dropping or sliding a door. */
export function nearestWall(rooms: Room[], p: Pt, maxDist = 600): WallHit | null {
  let best: WallHit | null = null;
  for (const room of rooms) {
    const rect = roomRect(room);
    for (let i = 0; i < 4; i++) {
      const s = wallStartPt(rect, i);
      const d = DIRS[i];
      const len = wallLength(rect, i);
      const along = Math.min(len, Math.max(0, (p.x - s.x) * d.x + (p.y - s.y) * d.y));
      const q = { x: s.x + d.x * along, y: s.y + d.y * along };
      const dist = Math.hypot(p.x - q.x, p.y - q.y);
      if (dist <= maxDist && (!best || dist < best.dist - 1)) best = { room, wallIndex: i, along, dist };
    }
  }
  return best;
}

/**
 * Both ends of a door placed on room A's wall: A's own end, and the end in
 * the room on the other side of that wall if there is one (null = outside).
 */
export function doorEnds(rooms: Room[], a: Room, wallIndex: number, offset: number, width: number, userId: ID): { a: ConnectionEnd; b: ConnectionEnd | null } {
  const rect = roomRect(a);
  const len = wallLength(rect, wallIndex);
  const w = Math.min(width, len);
  const off = Math.min(len - w, Math.max(0, offset));
  const s = wallStartPt(rect, wallIndex);
  const d = DIRS[wallIndex];
  const p0 = { x: s.x + d.x * off, y: s.y + d.y * off };
  const p1 = { x: p0.x + d.x * w, y: p0.y + d.y * w };
  const aEnd: ConnectionEnd = { roomId: a.id, wallId: a.walls[wallIndex].id, offset: entered(Math.round(off), userId) };

  const opposite = (wallIndex + 2) % 4;
  const horizontal = wallIndex % 2 === 0;
  for (const other of rooms) {
    if (other.id === a.id || other.levelId !== a.levelId) continue;
    const r = roomRect(other);
    const sb = wallStartPt(r, opposite);
    // The two walls must face each other across (at most) a wall's thickness…
    const gap = horizontal ? (wallIndex === 0 ? s.y - sb.y : sb.y - s.y) : wallIndex === 1 ? sb.x - s.x : s.x - sb.x;
    if (gap < -ADJACENT_MM / 3 || gap > ADJACENT_MM) continue;
    // …and the whole opening must lie on the other room's wall.
    const db = DIRS[opposite];
    const t0 = (p1.x - sb.x) * db.x + (p1.y - sb.y) * db.y;
    const t1 = (p0.x - sb.x) * db.x + (p0.y - sb.y) * db.y;
    if (t0 < -20 || t1 > wallLength(r, opposite) + 20) continue;
    return { a: aEnd, b: { roomId: other.id, wallId: other.walls[opposite].id, offset: entered(Math.round(Math.max(0, t0)), userId) } };
  }
  return { a: aEnd, b: null };
}

/**
 * After rooms move or resize, doors stay on their own room's wall and are
 * re-attached to whatever is now on the other side. Returns the connections
 * that need saving.
 */
export function rewireDoors(rooms: Room[], connections: Connection[], userId: ID): { id: ID; patch: Partial<Connection> }[] {
  const out: { id: ID; patch: Partial<Connection> }[] = [];
  for (const c of connections) {
    if (c.kind === 'stairs' || !c.a.wallId) continue;
    const a = rooms.find((r) => r.id === c.a.roomId);
    if (!a || !a.pos) continue;
    const wallIndex = a.walls.findIndex((w) => w.id === c.a.wallId);
    if (wallIndex < 0) continue;
    const len = wallLength(roomRect(a), wallIndex);
    const width = Math.min(c.width.mm ?? DEFAULT_DOOR_MM, len);
    const ends = doorEnds(rooms, a, wallIndex, c.a.offset.mm ?? 0, width, userId);
    const same =
      ends.a.offset.mm === c.a.offset.mm && width === c.width.mm &&
      (ends.b?.roomId ?? null) === (c.b?.roomId ?? null) && (ends.b?.wallId ?? null) === (c.b?.wallId ?? null) && (ends.b?.offset.mm ?? null) === (c.b?.offset.mm ?? null);
    if (!same) out.push({ id: c.id, patch: { a: ends.a, b: ends.b, ...(width !== c.width.mm ? { width: entered(width, userId) } : {}) } });
  }
  return out;
}

/** Centre of a door opening in plan coordinates, and the wall it is on. */
export function doorCentre(room: Room, end: ConnectionEnd, widthMm: number): { p: Pt; wallIndex: number } | null {
  const wallIndex = room.walls.findIndex((w) => w.id === end.wallId);
  if (wallIndex < 0) return null;
  const rect = roomRect(room);
  const s = wallStartPt(rect, wallIndex);
  const d = DIRS[wallIndex];
  const along = (end.offset.mm ?? 0) + widthMm / 2;
  return { p: { x: s.x + d.x * along, y: s.y + d.y * along }, wallIndex };
}
