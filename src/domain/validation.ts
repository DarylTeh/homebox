import type {
  Connection, House, ID, Location, Measurement, Room, ScanSession, Segment, StorageObject, UnitSystem,
} from './types';
import { closureError, layoutHouse, wallLetter, wallStart, type HouseLayout } from './geometry';
import { formatLength } from './units';

export type SetupStep = 'layout' | 'photos' | 'capture' | 'rooms' | 'measure' | 'connections' | 'storage';

export const STEP_LABEL: Record<SetupStep, string> = {
  layout: 'Floor plan',
  photos: 'Room photos',
  capture: 'Walk-through',
  rooms: 'Rooms',
  measure: 'Measurements',
  connections: 'Doorways',
  storage: 'Storage',
};

/** Something that must be resolved before setup can be completed. */
export interface Issue {
  id: string;
  step: SetupStep;
  roomId?: ID;
  connectionId?: ID;
  objectId?: ID;
  message: string;
  /** How the user resolves it. */
  fix: string;
}

export interface Range {
  hardMin: number;
  hardMax: number;
  usualMin: number;
  usualMax: number;
}

export const RANGES: Record<'wall' | 'ceiling' | 'doorWidth' | 'doorHeight' | 'object', Range> = {
  wall: { hardMin: 100, hardMax: 100_000, usualMin: 500, usualMax: 20_000 },
  ceiling: { hardMin: 1000, hardMax: 15_000, usualMin: 2000, usualMax: 4500 },
  doorWidth: { hardMin: 200, hardMax: 20_000, usualMin: 550, usualMax: 3500 },
  doorHeight: { hardMin: 500, hardMax: 10_000, usualMin: 1700, usualMax: 3000 },
  object: { hardMin: 20, hardMax: 20_000, usualMin: 20, usualMax: 20_000 },
};

export type MeasureState = 'missing' | 'estimate' | 'invalid' | 'unusual' | 'ok';

export function measureState(m: Measurement, range: Range): MeasureState {
  if (m.mm === null) return 'missing';
  if (m.mm < range.hardMin || m.mm > range.hardMax) return 'invalid';
  if (!m.verified) return 'estimate';
  if ((m.mm < range.usualMin || m.mm > range.usualMax) && !m.unusualAck) return 'unusual';
  return 'ok';
}

const MIN_SEGMENT_MS = 3000;
/** Opposite walls of a real room rarely match to the millimetre. */
export const closureTolerance = (room: Room): number => {
  const longest = Math.max(...room.walls.map((w) => w.length.mm ?? 0));
  return Math.max(60, longest * 0.02);
};

export interface SetupInput {
  house: House;
  session: ScanSession | null;
  rooms: Room[];
  connections: Connection[];
  segments: Segment[];
  objects: StorageObject[];
  locations: Location[];
}

function measureIssue(
  issues: Issue[], m: Measurement, range: Range, what: string, units: UnitSystem,
  ctx: Pick<Issue, 'step' | 'roomId' | 'connectionId'>, key: string, howTo: string,
) {
  const s = measureState(m, range);
  if (s === 'ok') return;
  const messages: Record<Exclude<MeasureState, 'ok'>, [string, string]> = {
    missing: [`${what} has not been measured.`, howTo],
    estimate: [`${what} is only an estimate (${formatLength(m.mm, units)}).`, `Measure it and enter the value, or confirm the estimate matches your measurement. ${howTo}`],
    invalid: [`${what} of ${formatLength(m.mm, units)} is not possible.`, 'Check the unit and re-enter the value.'],
    unusual: [`${what} of ${formatLength(m.mm, units)} is unusual.`, 'Re-measure it. If it really is correct, confirm the unusual value.'],
  };
  issues.push({ id: `${key}:${s}`, ...ctx, message: messages[s][0], fix: messages[s][1] });
}

/**
 * Everything that still blocks "setup complete". An empty list is the only
 * condition under which a house may be marked complete.
 */
export function setupIssues(input: SetupInput, layout: HouseLayout = layoutHouse(input.rooms, input.connections)): Issue[] {
  const { house, session, rooms, connections, segments, objects } = input;
  const units = house.units;
  const issues: Issue[] = [];
  const roomName = (id: ID) => rooms.find((r) => r.id === id)?.name ?? 'a removed room';
  /** Plan mode: rooms and doors are drawn by hand and each room is photographed from a doorway. */
  const plan = house.setup.mode === 'plan';

  /* --- capture --- */
  if (plan) {
    for (const r of rooms) {
      if (!r.photos?.length && !r.noPhoto) {
        issues.push({ id: `photos:${r.id}`, step: 'photos', roomId: r.id, message: `${r.name} has no photo yet.`, fix: 'Stand in a doorway of the room and take one photo of the whole room, or mark it as having nothing to store.' });
      }
    }
  } else if (!house.isSample) {
    if (!session) {
      issues.push({ id: 'capture:none', step: 'capture', message: 'The house walk-through video has not been recorded.', fix: 'Start the guided walk-through, or upload a video of the house.' });
    } else if (session.status !== 'finished') {
      issues.push({ id: 'capture:active', step: 'capture', message: 'The walk-through is still in progress.', fix: 'Resume the walk-through and finish it.' });
    }
    for (const r of rooms) {
      const ms = segments.filter((s) => s.roomId === r.id && !s.replaced).reduce((t, s) => t + (s.endMs - s.startMs), 0);
      if (ms < MIN_SEGMENT_MS) {
        issues.push({ id: `capture:room:${r.id}`, step: 'capture', roomId: r.id, message: `${r.name} has no usable video.`, fix: 'Re-record this room (at least a few seconds showing its walls and doorways).' });
      }
    }
  }
  if (rooms.length === 0) {
    issues.push({ id: 'rooms:none', step: 'rooms', message: 'No rooms yet.', fix: plan ? 'Add a room and drag it into place.' : 'Record the walk-through and mark each room.' });
  }

  /* --- rooms --- */
  const seen = new Map<string, Room>();
  for (const r of rooms) {
    if (!r.nameConfirmed) issues.push({ id: `rooms:name:${r.id}`, step: 'rooms', roomId: r.id, message: `"${r.name}" is a temporary name.`, fix: plan ? 'Tap the room and type what you call it.' : 'Rename the room or confirm the name.' });
    if (!r.confirmed) issues.push({ id: `rooms:confirm:${r.id}`, step: 'rooms', roomId: r.id, message: `${r.name} has not been confirmed.`, fix: 'Check the reference frames and confirm the room, merge it into another room, or remove it.' });
    const key = r.name.trim().toLowerCase();
    const dup = seen.get(key);
    if (dup && r.nameConfirmed && dup.nameConfirmed) {
      issues.push({ id: `rooms:dup:${r.id}`, step: 'rooms', roomId: r.id, message: `Two rooms are called "${r.name}".`, fix: 'If they are the same room, merge them. Otherwise give them different names.' });
    }
    seen.set(key, r);
  }

  /* --- measurements --- */
  for (const r of rooms) {
    r.walls.forEach((w, i) => {
      measureIssue(issues, w.length, RANGES.wall, `${r.name}: wall ${wallLetter(i)}`, units, { step: 'measure', roomId: r.id }, `measure:${r.id}:${w.id}`,
        'Measure along the floor from corner to corner.');
    });
    measureIssue(issues, r.ceiling, RANGES.ceiling, `${r.name}: ceiling height`, units, { step: 'measure', roomId: r.id }, `measure:${r.id}:ceiling`,
      'Measure floor to ceiling in a corner.');
    if (r.walls.every((w) => w.length.mm !== null)) {
      const e = closureError(r);
      const tol = closureTolerance(r);
      if (Math.abs(e.x) > tol || Math.abs(e.y) > tol) {
        const parts: string[] = [];
        const sum = (dir: number) => r.walls.filter((w) => w.dir === dir).reduce((t, w) => t + (w.length.mm ?? 0), 0);
        const names = (dir: number) => r.walls.map((w, i) => (w.dir === dir ? wallLetter(i) : '')).filter(Boolean).join(' + ');
        if (Math.abs(e.x) > tol) parts.push(`${names(0)} = ${formatLength(sum(0), units)} but ${names(2)} = ${formatLength(sum(2), units)}`);
        if (Math.abs(e.y) > tol) parts.push(`${names(1)} = ${formatLength(sum(1), units)} but ${names(3)} = ${formatLength(sum(3), units)}`);
        issues.push({
          id: `measure:${r.id}:closure`, step: 'measure', roomId: r.id,
          message: `${r.name}: the walls do not close into a room (${parts.join('; ')}).`,
          fix: 'Opposite sides must add up to the same length. Re-measure the walls named here, or change the room shape if it is not a rectangle.',
        });
      }
    }
  }

  /* --- connections --- */
  const linked = new Set<ID>();
  for (const c of connections) {
    const ends = c.b ? [c.a, c.b] : [c.a];
    ends.forEach((e) => linked.add(e.roomId));
    const label = c.b ? `${roomName(c.a.roomId)} ↔ ${roomName(c.b.roomId)}` : `${roomName(c.a.roomId)} ↔ outside`;
    const ctx = { step: 'connections' as const, connectionId: c.id, roomId: c.a.roomId };
    if (c.b && c.b.roomId === c.a.roomId) {
      issues.push({ id: `conn:${c.id}:self`, ...ctx, message: `${label}: a doorway cannot connect a room to itself.`, fix: 'Choose the room on the other side, or delete this doorway.' });
      continue;
    }
    if (c.kind === 'stairs') {
      if (!c.confirmed) issues.push({ id: `conn:${c.id}:confirm`, ...ctx, message: `${label}: stairs not confirmed.`, fix: 'Confirm the two rooms the stairs connect.' });
      continue;
    }
    measureIssue(issues, c.width, RANGES.doorWidth, `${label}: opening width`, units, ctx, `conn:${c.id}:width`, 'Measure the clear opening between the frame edges.');
    measureIssue(issues, c.height, RANGES.doorHeight, `${label}: opening height`, units, ctx, `conn:${c.id}:height`, 'Measure floor to the top of the opening.');
    for (const e of ends) {
      const room = rooms.find((r) => r.id === e.roomId);
      if (!room) continue;
      const side = `${label} (in ${room.name})`;
      const w = e.wallId ? wallStart(room, e.wallId) : null;
      if (!w) {
        issues.push({ id: `conn:${c.id}:${e.roomId}:wall`, ...ctx, message: `${side}: the wall is not chosen.`, fix: 'Tap the wall this doorway is on in the room sketch.' });
        continue;
      }
      const s = e.offset;
      if (s.mm === null || !s.verified) {
        issues.push({ id: `conn:${c.id}:${e.roomId}:offset`, ...ctx, message: `${side}: position along wall ${wallLetter(w.index)} is not measured.`, fix: 'Standing inside the room facing the wall, measure from the left corner to the near edge of the opening.' });
      } else if (c.width.mm !== null && room.walls[w.index].length.mm !== null && (s.mm < 0 || s.mm + c.width.mm > w.length + 20)) {
        issues.push({
          id: `conn:${c.id}:${e.roomId}:fit`, ...ctx,
          message: `${side}: the opening does not fit on wall ${wallLetter(w.index)} (${formatLength(s.mm, units)} + ${formatLength(c.width.mm, units)} is longer than the ${formatLength(w.length, units)} wall).`,
          fix: 'Re-measure the opening position and width, or the wall length.',
        });
      }
    }
    if (!c.confirmed) issues.push({ id: `conn:${c.id}:confirm`, ...ctx, message: `${label}: not confirmed.`, fix: 'Check the two rooms and walls, then confirm this doorway.' });
  }
  for (const r of rooms) {
    if (!linked.has(r.id)) {
      issues.push({ id: `conn:room:${r.id}`, step: 'connections', roomId: r.id, message: `${r.name} has no door.`, fix: plan ? 'Drag a door onto one of its walls.' : 'Add the doorway or opening that leads into this room.' });
    }
  }
  // Whole-house connectivity (stairs count).
  if (rooms.length > 1 && !plan) {
    const parent = new Map<ID, ID>(rooms.map((r) => [r.id, r.id]));
    const find = (x: ID): ID => (parent.get(x) === x ? x : find(parent.get(x)!));
    for (const c of connections) if (c.b && parent.has(c.a.roomId) && parent.has(c.b.roomId)) parent.set(find(c.a.roomId), find(c.b.roomId));
    const groups = new Map<ID, Room[]>();
    for (const r of rooms) {
      const g = find(r.id);
      groups.set(g, [...(groups.get(g) ?? []), r]);
    }
    if (groups.size > 1) {
      const list = [...groups.values()].map((g) => g.map((r) => r.name).join(', ')).join(' | ');
      issues.push({ id: 'conn:disconnected', step: 'connections', message: `The house is in ${groups.size} separate parts: ${list}.`, fix: 'Add the missing doorway (or stairs) that joins these parts.' });
    }
  }
  for (const m of layout.mismatches) {
    const c = connections.find((x) => x.id === m.connectionId);
    if (!c || !c.b) continue;
    issues.push({
      id: `conn:${c.id}:mismatch`, step: 'connections', connectionId: c.id, roomId: c.a.roomId,
      message: m.rotated
        ? `${roomName(c.a.roomId)} ↔ ${roomName(c.b.roomId)}: this doorway is on walls that cannot face each other given the other doorways.`
        : `${roomName(c.a.roomId)} ↔ ${roomName(c.b.roomId)}: the rooms miss each other by ${formatLength(m.gapMm, units)} when following the other doorways.`,
      fix: 'Check which wall the doorway is on in both rooms, then re-measure its position and the wall lengths around this loop of rooms.',
    });
  }
  for (const [a, b] of layout.overlaps) {
    issues.push({
      id: `conn:overlap:${a}:${b}`, step: 'connections', roomId: a,
      message: `${roomName(a)} and ${roomName(b)} overlap in the floor plan.`,
      fix: 'One of the doorways between or around them is on the wrong wall or at the wrong position, or a wall length is wrong. Check the highlighted rooms.',
    });
  }
  if (!house.setup.connectionsConfirmed && !plan) {
    issues.push({ id: 'conn:all', step: 'connections', message: 'The list of doorways has not been confirmed as complete.', fix: 'Review the floor plan and confirm that every doorway between rooms is listed.' });
  }

  /* --- storage --- */
  for (const o of objects) {
    if (o.provenance === 'planned') continue;
    const s = o.size;
    const name = o.name || o.defaultName;
    if (s.w === null || s.d === null || s.h === null) {
      issues.push({ id: `storage:${o.id}:size`, step: 'storage', objectId: o.id, roomId: o.roomId, message: `${name} in ${roomName(o.roomId)} has no measurements.`, fix: 'Enter its width, depth and height, or remove it.' });
    } else if ([s.w, s.d, s.h].some((v) => v < RANGES.object.hardMin || v > RANGES.object.hardMax)) {
      issues.push({ id: `storage:${o.id}:invalid`, step: 'storage', objectId: o.id, roomId: o.roomId, message: `${name} in ${roomName(o.roomId)} has an impossible size.`, fix: 'Check the unit and re-enter its measurements.' });
    }
  }
  if (!house.setup.storageConfirmed) {
    issues.push({ id: 'storage:all', step: 'storage', message: 'Storage for the first inventory has not been confirmed.', fix: 'Add the furniture and places you want to track now, then confirm the list. You can add more after setup.' });
  }
  // In plan mode rooms, sizes and doors are all edited on one screen.
  if (plan) for (const i of issues) if (i.step === 'rooms' || i.step === 'measure' || i.step === 'connections') i.step = 'layout';
  return issues;
}

export function issuesByStep(issues: Issue[]): Record<SetupStep, Issue[]> {
  const out: Record<SetupStep, Issue[]> = { layout: [], photos: [], capture: [], rooms: [], measure: [], connections: [], storage: [] };
  for (const i of issues) out[i.step].push(i);
  return out;
}

/** What an edit to one room would newly break, for the confirmation preview. */
export function editImpact(before: SetupInput, after: SetupInput, roomId: ID): { newIssues: Issue[]; movedRooms: ID[]; touchedConnections: ID[] } {
  const lb = layoutHouse(before.rooms, before.connections);
  const la = layoutHouse(after.rooms, after.connections);
  const old = new Set(setupIssues(before, lb).map((i) => i.id));
  const newIssues = setupIssues(after, la).filter((i) => !old.has(i.id) && i.step !== 'capture');
  const movedRooms: ID[] = [];
  const anchor = (l: HouseLayout) => l.placements[roomId] ?? { x: 0, y: 0, rot: 0 };
  for (const r of after.rooms) {
    if (r.id === roomId) continue;
    const p = lb.placements[r.id];
    const q = la.placements[r.id];
    if (!p || !q) continue;
    // Compare relative to the edited room so a whole-plan shift is not reported.
    const dx = p.x - anchor(lb).x - (q.x - anchor(la).x);
    const dy = p.y - anchor(lb).y - (q.y - anchor(la).y);
    if (Math.hypot(dx, dy) > 30 || p.rot !== q.rot) movedRooms.push(r.id);
  }
  const touchedConnections = after.connections.filter((c) => c.a.roomId === roomId || c.b?.roomId === roomId).map((c) => c.id);
  return { newIssues, movedRooms, touchedConnections };
}
