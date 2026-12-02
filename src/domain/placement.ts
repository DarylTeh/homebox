import type { Room, StorageKind } from './types';
import type { Box } from './storageDetect';
import { templateFor } from './factory';
import { wallLen, type Pt } from './geometry';

/**
 * Where does each piece found in a door photo stand in the room?
 *
 * The photo is taken from a known place (a doorway) looking into a room whose
 * rectangle is known. That is enough for a rough but useful answer:
 *
 *  - how far left or right a piece is in the picture gives the direction to it;
 *  - storage furniture almost always stands against a wall, so the piece is
 *    where that direction meets a wall;
 *  - where its bottom edge meets the floor gives a second estimate of how far
 *    away it is, which catches free-standing pieces such as a table.
 *
 * The result is an estimate: pieces land on the correct wall, in the correct
 * order, roughly the right size. They are flagged as estimated and can be
 * dragged or measured afterwards.
 */
export interface Shot {
  /** Camera position in room-local mm. */
  camera: Pt;
  /** Unit vector the camera looks along, room-local (y down). */
  facing: Pt;
  /** Field of view across the photo's width and height, degrees. */
  hfov: number;
  vfov: number;
  cameraHeightMm: number;
  /** How far the phone was tilted down from level when the photo was taken, degrees (0 if unknown). */
  pitchDown?: number;
}

export interface PlacedPiece {
  x: number;
  y: number;
  rot: 0 | 90;
  w: number;
  d: number;
  h: number;
  /** Wall the piece stands against (0 top, 1 right, 2 bottom, 3 left), or null when free-standing. */
  wall: number | null;
}

export interface PieceInput {
  id: string;
  kind: StorageKind;
  box: Box;
  onTopOf: string | null;
}

/** A phone's main camera sees about 67° along the long side of the picture. */
const LONG_SIDE_FOV = 67;
const rad = (deg: number) => (deg * Math.PI) / 180;

export function fovFor(imageWidth: number, imageHeight: number): { hfov: number; vfov: number } {
  const long = Math.max(imageWidth, imageHeight);
  const short = Math.min(imageWidth, imageHeight);
  const shortFov = (2 * Math.atan(Math.tan(rad(LONG_SIDE_FOV / 2)) * (short / long)) * 180) / Math.PI;
  return imageWidth >= imageHeight ? { hfov: LONG_SIDE_FOV, vfov: shortFov } : { hfov: shortFov, vfov: LONG_SIDE_FOV };
}

/**
 * The shot taken standing in a doorway: camera at the door, at chest height,
 * aimed at the middle of the room (which is what "get the whole room in" does).
 */
export function shotFromDoor(room: Room, doorCentreLocal: Pt, imageWidth: number, imageHeight: number, pitchDown = 0): Shot {
  const w = wallLen(room.walls[0]);
  const d = wallLen(room.walls[1]);
  // Step just inside the doorway so rays do not start on the wall line.
  const c = { x: Math.min(w - 150, Math.max(150, doorCentreLocal.x)), y: Math.min(d - 150, Math.max(150, doorCentreLocal.y)) };
  const to = { x: w / 2 - c.x, y: d / 2 - c.y };
  const len = Math.hypot(to.x, to.y) || 1;
  return { camera: c, facing: { x: to.x / len, y: to.y / len }, ...fovFor(imageWidth, imageHeight), cameraHeightMm: 1450, pitchDown };
}

/** Direction of the ray through horizontal image position u (0 left … 1 right). */
function rayDir(shot: Shot, u: number): Pt {
  const phi = Math.atan((u - 0.5) * 2 * Math.tan(rad(shot.hfov / 2)));
  const f = shot.facing;
  const right = { x: -f.y, y: f.x }; // clockwise from facing, in y-down plan coordinates
  return { x: f.x * Math.cos(phi) + right.x * Math.sin(phi), y: f.y * Math.cos(phi) + right.y * Math.sin(phi) };
}

/** First wall of the room rectangle a ray meets: distance along the ray, point and wall index. */
function hitWall(room: Room, from: Pt, dir: Pt): { t: number; p: Pt; wall: number } {
  const w = wallLen(room.walls[0]);
  const d = wallLen(room.walls[1]);
  let best = { t: Infinity, p: from, wall: 0 };
  const consider = (t: number, wall: number) => {
    if (t > 1 && t < best.t) {
      const p = { x: from.x + dir.x * t, y: from.y + dir.y * t };
      if (p.x >= -1 && p.x <= w + 1 && p.y >= -1 && p.y <= d + 1) best = { t, p, wall };
    }
  };
  if (dir.y < 0) consider((0 - from.y) / dir.y, 0);
  if (dir.x > 0) consider((w - from.x) / dir.x, 1);
  if (dir.y > 0) consider((d - from.y) / dir.y, 2);
  if (dir.x < 0) consider((0 - from.x) / dir.x, 3);
  return best;
}

const round50 = (v: number) => Math.round(v / 50) * 50;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const INWARD: Pt[] = [{ x: 0, y: 1 }, { x: -1, y: 0 }, { x: 0, y: -1 }, { x: 1, y: 0 }];

/**
 * Positions and rough sizes for the pieces found in one door photo.
 * Pieces standing on another take that piece's position.
 */
export function placeFromPhoto(room: Room, shot: Shot, pieces: PieceInput[]): Map<string, PlacedPiece> {
  const roomW = wallLen(room.walls[0]);
  const roomD = wallLen(room.walls[1]);
  const out = new Map<string, PlacedPiece>();
  const tanV = Math.tan(rad(shot.vfov / 2));
  const pitch = rad(shot.pitchDown ?? 0);
  /** Angle below the horizon of image row v (0 top … 1 bottom), allowing for the tilt. */
  const below = (v: number) => pitch + Math.atan((v - 0.5) * 2 * tanV);

  for (const piece of pieces.filter((p) => !p.onTopOf)) {
    const t = templateFor(piece.kind).size;
    const cx = (piece.box.x0 + piece.box.x1) / 2;
    const dir = rayDir(shot, cx);
    const hit = hitWall(room, shot.camera, dir);
    const cosPhi = dir.x * shot.facing.x + dir.y * shot.facing.y;

    // Distance from where the piece meets the floor, when its foot is in the picture.
    let floorT = Infinity;
    if (piece.box.y1 < 0.96 && below(piece.box.y1) > rad(8)) {
      floorT = shot.cameraHeightMm / Math.tan(below(piece.box.y1)) / Math.max(0.3, cosPhi);
    }
    const againstWall = floorT === Infinity || floorT > hit.t - t.d - 400;

    let centre: Pt;
    let wall: number | null;
    let w = t.w;
    if (againstWall) {
      wall = hit.wall;
      const along = wall % 2 === 0 ? 'x' : 'y';
      // Width: where the left and right edges of the box meet the same wall.
      const h0 = hitWall(room, shot.camera, rayDir(shot, piece.box.x0));
      const h1 = hitWall(room, shot.camera, rayDir(shot, piece.box.x1));
      if (h0.wall === wall && h1.wall === wall) w = Math.abs(h1.p[along] - h0.p[along]);
      else w = hit.t * (Math.tan(Math.atan((piece.box.x1 - 0.5) * 2 * Math.tan(rad(shot.hfov / 2)))) - Math.tan(Math.atan((piece.box.x0 - 0.5) * 2 * Math.tan(rad(shot.hfov / 2))))) * Math.max(0.3, cosPhi);
      w = clamp(round50(w), 300, Math.min(4000, wall % 2 === 0 ? roomW : roomD));
      const n = INWARD[wall];
      centre = { x: hit.p.x + n.x * (t.d / 2), y: hit.p.y + n.y * (t.d / 2) };
    } else {
      wall = null;
      const dist = floorT + t.d / 2;
      centre = { x: shot.camera.x + dir.x * dist, y: shot.camera.y + dir.y * dist };
      w = clamp(round50(floorT * (piece.box.x1 - piece.box.x0) * 2 * Math.tan(rad(shot.hfov / 2))), 300, 3000);
    }

    // Height from the top edge of the box, at the piece's distance.
    const depthAhead = Math.hypot(centre.x - shot.camera.x, centre.y - shot.camera.y) * Math.max(0.3, cosPhi);
    const top = shot.cameraHeightMm - depthAhead * Math.tan(below(piece.box.y0));
    // A table top is hidden under whatever stands on it, so its box says nothing about its height.
    const flat = piece.kind === 'table' || piece.kind === 'counter';
    const h = flat || piece.box.y0 < 0.03 ? t.h : clamp(round50(top), 300, 2400);

    const rot: 0 | 90 = (wall ?? (Math.abs(dir.x) > Math.abs(dir.y) ? 1 : 0)) % 2 === 0 ? 0 : 90;
    const halfX = (rot === 0 ? w : t.d) / 2;
    const halfY = (rot === 0 ? t.d : w) / 2;
    out.set(piece.id, {
      x: round50(clamp(centre.x, halfX, Math.max(halfX, roomW - halfX))),
      y: round50(clamp(centre.y, halfY, Math.max(halfY, roomD - halfY))),
      rot, w, d: t.d, h, wall,
    });
  }

  separate(out, roomW, roomD);

  // Pieces standing on another: same spot, their own share of the height.
  for (const piece of pieces.filter((p) => p.onTopOf)) {
    const base = out.get(piece.onTopOf!);
    const t = templateFor(piece.kind).size;
    if (!base) continue;
    // Its top edge, seen at the base's distance, minus the height of what it stands on.
    const cx = (piece.box.x0 + piece.box.x1) / 2;
    const dir = rayDir(shot, cx);
    const cosPhi = Math.max(0.3, dir.x * shot.facing.x + dir.y * shot.facing.y);
    const depthAhead = Math.hypot(base.x - shot.camera.x, base.y - shot.camera.y) * cosPhi;
    const top = shot.cameraHeightMm - depthAhead * Math.tan(below(piece.box.y0));
    const h = piece.box.y0 < 0.03 ? Math.min(t.h, 900) : clamp(round50(top - base.h), 200, 1800);
    out.set(piece.id, { ...base, d: Math.min(base.d, t.d), h });
  }
  return out;
}

/** Pieces along the same wall must not overlap: slide neighbours apart, keeping their order. */
function separate(placed: Map<string, PlacedPiece>, roomW: number, roomD: number): void {
  for (let wall = 0; wall < 4; wall++) {
    const axis = wall % 2 === 0 ? 'x' : 'y';
    const limit = wall % 2 === 0 ? roomW : roomD;
    const group = [...placed.values()].filter((p) => p.wall === wall).sort((a, b) => a[axis] - b[axis]);
    if (group.length < 2) continue;
    // Too much for the wall: shrink everything in proportion.
    const total = group.reduce((s, p) => s + p.w, 0);
    if (total > limit) for (const p of group) p.w = Math.max(300, round50((p.w * limit) / total) - 50);
    let cursor = 0;
    for (const p of group) {
      const start = Math.max(cursor, p[axis] - p.w / 2);
      p[axis] = start + p.w / 2;
      cursor = start + p.w;
    }
    // Pushed past the far corner: slide the row back.
    let over = cursor - limit;
    for (let i = group.length - 1; i >= 0 && over > 0; i--) {
      const p = group[i];
      const prevEnd = i > 0 ? group[i - 1][axis] + group[i - 1].w / 2 : 0;
      const room = p[axis] - p.w / 2 - prevEnd;
      const shift = i === 0 ? over : Math.min(over, Math.max(0, room));
      for (let j = i; j < group.length; j++) group[j][axis] -= shift;
      over -= shift;
    }
    for (const p of group) p[axis] = round50(p[axis]);
  }
}

/**
 * Without a door photo (a picture from somewhere else): line the pieces up
 * along one wall in left-to-right order without overlapping.
 */
export function placeInRow(room: Room, pieces: PieceInput[]): Map<string, PlacedPiece> {
  const roomW = wallLen(room.walls[0]);
  const out = new Map<string, PlacedPiece>();
  const bases = pieces.filter((p) => !p.onTopOf).sort((a, b) => a.box.x0 + a.box.x1 - (b.box.x0 + b.box.x1));
  const total = bases.reduce((s, p) => s + templateFor(p.kind).size.w, 0);
  const scale = Math.min(1, roomW / Math.max(1, total));
  let cursor = Math.max(0, (roomW - total * scale) / 2);
  for (const p of bases) {
    const t = templateFor(p.kind).size;
    const w = Math.max(300, round50(t.w * scale));
    out.set(p.id, { x: round50(cursor + w / 2), y: round50(t.d / 2), rot: 0, w, d: t.d, h: t.h, wall: 0 });
    cursor += w;
  }
  for (const p of pieces.filter((q) => q.onTopOf)) {
    const base = out.get(p.onTopOf!);
    if (base) out.set(p.id, { ...base, h: Math.min(templateFor(p.kind).size.h, 900) });
  }
  return out;
}
