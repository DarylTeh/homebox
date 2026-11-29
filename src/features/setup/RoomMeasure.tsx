import { useMemo, useState } from 'react';
import type { Connection, ID, MeasureMethod, Measurement, Room } from '../../domain/types';
import { layoutHouse, shapeOf, wallLetter, type RoomShape } from '../../domain/geometry';
import { makeWalls } from '../../domain/factory';
import { RANGES, editImpact, type Issue, type SetupInput } from '../../domain/validation';
import { commit, getData, type Change } from '../../data/store';
import type { Model } from '../../data/hooks';
import { Floorplan } from '../../ui/Floorplan';
import { MeasureInput } from '../../ui/MeasureInput';
import { Confirm, UnitToggle } from '../../ui/common';

/** Builds the changes for new walls / ceiling on one room, detaching doorways from walls that no longer exist. */
export function roomGeometryChanges(room: Room, patch: Partial<Pick<Room, 'walls' | 'ceiling' | 'method'>>): Change[] {
  const changes: Change[] = [{ type: 'room', id: room.id, patch: { ...patch, geometryVersion: room.geometryVersion + 1 } }];
  if (patch.walls) {
    const ids = new Set(patch.walls.map((w) => w.id));
    for (const c of Object.values(getData().connection)) {
      if (c.deletedAt) continue;
      const fix = (e: Connection['a'] | null) => (e && e.roomId === room.id && e.wallId && !ids.has(e.wallId) ? { ...e, wallId: null } : e);
      const a = fix(c.a)!;
      const b = fix(c.b);
      if (a !== c.a || b !== c.b) changes.push({ type: 'connection', id: c.id, patch: { a, b, confirmed: false } });
    }
  }
  return changes;
}

/**
 * Works out what a geometry edit to one room does to the rest of the plan.
 * `impact` is set only when doorways break or neighbouring rooms move.
 */
export function planRoomEdit(
  model: Model, room: Room, patch: Partial<Pick<Room, 'walls' | 'ceiling' | 'method'>>, extra: Change[] = [],
): { changes: Change[]; impact: ReturnType<typeof editImpact> | null } {
  const changes = [...roomGeometryChanges(room, patch), ...extra];
  if (!model.input || !patch.walls) return { changes, impact: null };
  const after: SetupInput = {
    ...model.input,
    rooms: model.rooms.map((r) => (r.id === room.id ? { ...r, ...patch } : r)),
    connections: model.connections.map((c) => {
      const ch = changes.find((x) => 'patch' in x && x.type === 'connection' && x.id === c.id);
      return ch && 'patch' in ch ? ({ ...c, ...ch.patch } as Connection) : c;
    }),
  };
  const full = editImpact(model.input, after, room.id);
  const impact = { ...full, newIssues: full.newIssues.filter((i) => i.step === 'connections') };
  return { changes, impact: impact.newIssues.length || impact.movedRooms.length ? impact : null };
}

/**
 * The measuring form for one room: a sketch with lettered walls next to one
 * numeric field per wall. Used by the setup gate and by room repair.
 * With `guard`, a change that would break doorways or move neighbouring rooms
 * is previewed and must be confirmed first.
 */
export function RoomMeasure({ model, room, issues, guard }: { model: Model; room: Room; issues: Issue[]; guard?: boolean }) {
  const system = model.house!.units;
  const [focusWall, setFocusWall] = useState<ID | null>(null);
  const [pending, setPending] = useState<{ changes: Change[]; impact: ReturnType<typeof editImpact>; label: string } | null>(null);
  const single = useMemo(() => layoutHouse([room], []), [room]);
  const shape = shapeOf(room);

  const apply = (patch: Partial<Pick<Room, 'walls' | 'ceiling' | 'method'>>, label: string) => {
    const plan = planRoomEdit(model, room, patch);
    if (guard && plan.impact) setPending({ changes: plan.changes, impact: plan.impact, label });
    else commit(plan.changes, { undo: label });
  };

  const setWall = (wallId: ID, m: Measurement) =>
    apply({ walls: room.walls.map((w) => (w.id === wallId ? { ...w, length: m } : w)) }, `Measure ${room.name}`);

  const setShape = (s: RoomShape) => apply({ walls: makeWalls(s, room.walls) }, 'Change room shape');

  const opposite = (i: number) => {
    if (shape !== 'rect') return null;
    const o = room.walls[(i + 2) % 4];
    return o.length.verified && o.length.mm ? { label: `wall ${wallLetter((i + 2) % 4)}`, mm: o.length.mm } : null;
  };

  return (
    <div className="stack">
      <div className="row between">
        <div className="row">
          <div className="seg" role="group" aria-label="Room shape">
            <button aria-pressed={shape === 'rect'} onClick={() => shape !== 'rect' && setShape('rect')}>Rectangle</button>
            <button aria-pressed={shape === 'L'} onClick={() => shape !== 'L' && setShape('L')}>L-shape</button>
          </div>
          <label className="row small nowrap">
            Measured with
            <select className="input" style={{ width: 'auto', minHeight: 36 }} value={room.method} onChange={(e) => commit([{ type: 'room', id: room.id, patch: { method: e.target.value as MeasureMethod } }])}>
              <option value="tape">Tape measure</option>
              <option value="laser">Laser measure</option>
              <option value="other">Other</option>
            </select>
          </label>
        </div>
        <UnitToggle system={system} />
      </div>

      <div className="grid-2" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', alignItems: 'start' }}>
        <div className="card tight" style={{ height: 300, padding: 0, overflow: 'hidden' }}>
          <Floorplan
            rooms={[room]} connections={[]} layout={single} system={system} showLetters showDims focusWallId={focusWall}
            onSelectWall={(_r, w) => {
              setFocusWall(w);
              document.getElementById(`wall-${w}`)?.querySelector('input')?.focus();
            }}
            label={`Sketch of ${room.name} seen from above. Wall A is the top wall; letters go clockwise.`}
          />
        </div>
        <div>
          {room.walls.map((w, i) => (
            <div key={w.id} id={`wall-${w.id}`}>
              <MeasureInput
                label={`Wall ${wallLetter(i)}`} letter={wallLetter(i)} value={w.length} system={system} range={RANGES.wall}
                focused={focusWall === w.id} onFocus={() => setFocusWall(w.id)} onChange={(m) => setWall(w.id, m)} copyFrom={opposite(i)}
                hint="Measure along the floor, corner to corner."
              />
            </div>
          ))}
          <MeasureInput
            label="Ceiling height" letter="↕" value={room.ceiling} system={system} range={RANGES.ceiling}
            onFocus={() => setFocusWall(null)} onChange={(m) => apply({ ceiling: m }, `Measure ${room.name}`)}
            hint="Measure floor to ceiling in a corner. For a sloped ceiling use the highest point."
          />
        </div>
      </div>
      <p className="small muted">
        The sketch is seen from above. Pick any wall as A — the letters then run clockwise. Tap a wall in the sketch to jump to its field; press Enter to move to the next one.
      </p>
      {issues.filter((i) => /closure/.test(i.id)).map((i) => (
        <div className="issue" key={i.id} role="alert"><span>{i.message}</span><span className="fix">{i.fix}</span></div>
      ))}

      {pending && (
        <Confirm title="This change affects other parts of the plan" confirmLabel="Apply change" onClose={() => setPending(null)} onConfirm={() => commit(pending.changes, { undo: pending.label })}>
          {pending.impact.movedRooms.length > 0 && (
            <p>
              <strong>Rooms that will shift:</strong> {pending.impact.movedRooms.map((id) => model.rooms.find((r) => r.id === id)?.name).join(', ')}. Their own measurements, names and contents do not change.
            </p>
          )}
          {pending.impact.newIssues.length > 0 && (
            <>
              <p><strong>New problems this would create:</strong></p>
              <div className="stack">
                {pending.impact.newIssues.slice(0, 6).map((i) => <div className="issue" key={i.id}><span>{i.message}</span><span className="fix">{i.fix}</span></div>)}
              </div>
            </>
          )}
          <p className="small muted" style={{ marginTop: '0.8rem' }}>You can undo this afterwards, or restore the room from a checkpoint.</p>
        </Confirm>
      )}
    </div>
  );
}
