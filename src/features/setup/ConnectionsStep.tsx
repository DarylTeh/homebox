import { useMemo, useState } from 'react';
import type { Connection, ConnectionEnd, ConnectionKind, ID, Room } from '../../domain/types';
import { emptyMeasurement } from '../../domain/types';
import { layoutHouse, wallLetter } from '../../domain/geometry';
import { makeConnection } from '../../domain/factory';
import { RANGES, type Issue } from '../../domain/validation';
import { commit, currentIds } from '../../data/store';
import type { Model } from '../../data/hooks';
import { Floorplan } from '../../ui/Floorplan';
import { MeasureInput } from '../../ui/MeasureInput';
import { Icon, UnitToggle } from '../../ui/common';

const KIND_LABEL: Record<ConnectionKind, string> = { door: 'Door', opening: 'Open archway', stairs: 'Stairs' };

function EndEditor({
  model, conn, end, side, issues,
}: { model: Model; conn: Connection; end: ConnectionEnd; side: 'a' | 'b'; issues: Issue[] }) {
  const room = model.rooms.find((r) => r.id === end.roomId);
  const system = model.house!.units;
  const single = useMemo(() => (room ? layoutHouse([room], []) : null), [room]);
  if (!room || !single) return <div className="callout bad">This side points at a room that was removed. Choose another room above.</div>;
  const set = (patch: Partial<ConnectionEnd>) => commit([{ type: 'connection', id: conn.id, patch: { [side]: { ...end, ...patch }, confirmed: patch.wallId !== undefined ? false : conn.confirmed } }], { undo: 'Edit doorway' });
  const wallIndex = room.walls.findIndex((w) => w.id === end.wallId);
  const preview: Connection = { ...conn, a: { ...end }, b: null };
  return (
    <div className="card tight stack">
      <strong>In {room.name}</strong>
      <div className="row" style={{ alignItems: 'flex-start' }}>
        <div style={{ width: 170, height: 150, flex: 'none', borderRadius: 8, overflow: 'hidden', border: '1px solid var(--line)' }}>
          <Floorplan
            rooms={[room]} connections={end.wallId ? [preview] : []} layout={single} system={system} showLetters focusWallId={end.wallId}
            onSelectWall={(_r, w) => set({ wallId: w })} label={`Tap the wall of ${room.name} this doorway is on`}
          />
        </div>
        <div className="grow stack" style={{ minWidth: 200 }}>
          <div className="field" style={{ margin: 0 }}>
            <span className="label" id={`wall-${conn.id}-${side}`}>Which wall is it on?</span>
            <div className="seg" role="group" aria-labelledby={`wall-${conn.id}-${side}`}>
              {room.walls.map((w, i) => (
                <button key={w.id} aria-pressed={end.wallId === w.id} onClick={() => set({ wallId: w.id })}>{wallLetter(i)}</button>
              ))}
            </div>
          </div>
          {wallIndex >= 0 && (
            <MeasureInput
              label={`From the left corner of wall ${wallLetter(wallIndex)} to the opening`} value={end.offset} system={system}
              range={{ hardMin: 0, hardMax: 100_000, usualMin: 0, usualMax: 100_000 }} onChange={(m) => set({ offset: m })}
              hint={`Stand inside ${room.name} facing wall ${wallLetter(wallIndex)}. Measure from the corner on your left to the nearest edge of the opening.`}
            />
          )}
        </div>
      </div>
      {issues.filter((i) => i.id.includes(`:${end.roomId}:`)).map((i) => (
        <div className="issue" key={i.id}><span>{i.message}</span><span className="fix">{i.fix}</span></div>
      ))}
    </div>
  );
}

export function ConnectionEditor({ model, conn, issues, onDone }: { model: Model; conn: Connection; issues: Issue[]; onDone?: () => void }) {
  const system = model.house!.units;
  const patch = (p: Partial<Connection>, keepConfirmed = false) =>
    commit([{ type: 'connection', id: conn.id, patch: keepConfirmed ? p : { ...p, confirmed: false } }], { undo: 'Edit doorway' });
  const setRoom = (side: 'a' | 'b', roomId: string) => {
    if (side === 'b' && roomId === '') patch({ b: null });
    else patch({ [side]: { roomId, wallId: null, offset: emptyMeasurement() } });
  };
  const own = issues.filter((i) => i.connectionId === conn.id);
  const blocking = own.filter((i) => !i.id.endsWith(':confirm'));
  return (
    <div className="stack">
      <div className="row">
        <div className="seg" role="group" aria-label="Type">
          {(Object.keys(KIND_LABEL) as ConnectionKind[]).map((k) => (
            <button key={k} aria-pressed={conn.kind === k} onClick={() => conn.kind !== k && patch({ kind: k })}>{KIND_LABEL[k]}</button>
          ))}
        </div>
      </div>
      <div className="grid-2">
        <div className="field">
          <label htmlFor={`a-${conn.id}`}>From</label>
          <select id={`a-${conn.id}`} className="input" value={conn.a.roomId} onChange={(e) => setRoom('a', e.target.value)}>
            {model.rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`b-${conn.id}`}>To</label>
          <select id={`b-${conn.id}`} className="input" value={conn.b?.roomId ?? ''} onChange={(e) => setRoom('b', e.target.value)}>
            {conn.kind !== 'stairs' && <option value="">Outside (exterior door)</option>}
            {model.rooms.filter((r) => r.id !== conn.a.roomId).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        </div>
      </div>
      {conn.kind !== 'stairs' && (
        <>
          <div className="grid-2">
            <MeasureInput label="Opening width" value={conn.width} system={system} range={RANGES.doorWidth} onChange={(m) => patch({ width: m }, true)} hint="Clear width between the frame edges." />
            <MeasureInput label="Opening height" value={conn.height} system={system} range={RANGES.doorHeight} onChange={(m) => patch({ height: m }, true)} hint="Floor to the top of the opening." />
          </div>
          <EndEditor model={model} conn={conn} end={conn.a} side="a" issues={own} />
          {conn.b && <EndEditor model={model} conn={conn} end={conn.b} side="b" issues={own} />}
        </>
      )}
      {own.filter((i) => /:(mismatch|self)$/.test(i.id)).map((i) => (
        <div className="issue" key={i.id} role="alert"><span>{i.message}</span><span className="fix">{i.fix}</span></div>
      ))}
      <div className="row between">
        <button className="btn sm ghost danger" onClick={() => { commit([{ type: 'connection', id: conn.id, remove: true }], { undo: 'Delete doorway' }); onDone?.(); }}>
          <Icon name="trash" size={16} /> Delete doorway
        </button>
        <button
          className={`btn ${conn.confirmed ? '' : 'primary'}`} aria-pressed={conn.confirmed} disabled={!conn.confirmed && blocking.length > 0}
          title={blocking.length ? 'Finish the measurements above first' : undefined}
          onClick={() => { commit([{ type: 'connection', id: conn.id, patch: { confirmed: !conn.confirmed } }]); if (!conn.confirmed) onDone?.(); }}
        >
          <Icon name="check" size={18} /> {conn.confirmed ? 'Confirmed' : 'Confirm this doorway'}
        </button>
      </div>
    </div>
  );
}

export const connectionLabel = (c: Connection, rooms: Room[]): string => {
  const n = (id: ID) => rooms.find((r) => r.id === id)?.name ?? 'removed room';
  return `${n(c.a.roomId)} ↔ ${c.b ? n(c.b.roomId) : 'Outside'}`;
};

export function ConnectionsStep({ model }: { model: Model }) {
  const { house, rooms, connections, layout, issues } = model;
  const { houseId, userId } = currentIds();
  const [open, setOpen] = useState<ID | null>(null);
  const stepIssues = issues.filter((i) => i.step === 'connections');
  const general = stepIssues.filter((i) => !i.connectionId && i.id !== 'conn:all');
  const bad = new Set(stepIssues.filter((i) => /overlap|room:/.test(i.id)).flatMap((i) => (i.roomId ? [i.roomId] : [])));
  for (const [a, b] of layout.overlaps) { bad.add(a); bad.add(b); }
  const sorted = [...connections].sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  const add = (roomId?: ID) => {
    if (!rooms.length) return;
    const a = roomId ?? rooms[0].id;
    const other = rooms.find((r) => r.id !== a);
    const c = makeConnection(houseId, userId, 'door', a, roomId ? null : other?.id ?? null, false);
    commit([{ put: c }], { undo: 'Add doorway' });
    setOpen(c.id);
  };

  if (!rooms.length) return <div className="callout">Record the walk-through first.</div>;

  return (
    <div className="stack lg">
      <div className="row between">
        <p className="muted grow" style={{ margin: 0 }}>
          Each doorway joins two rooms. Say which wall it is on in each room and measure its position — that is what lines the rooms up into a floor plan.
        </p>
        <UnitToggle system={house!.units} />
      </div>

      <div className="card" style={{ height: 320, padding: 0, overflow: 'hidden' }}>
        <Floorplan rooms={rooms} connections={connections} layout={layout} system={house!.units} showDims badRoomIds={bad} label="Floor plan preview built from the doorways" />
      </div>
      <p className="small muted">Preview. Rooms that are not joined yet are shown apart. Dashed amber walls are not measured yet.</p>

      {general.map((i) => (
        <div className="issue" key={i.id} role="alert">
          <span>{i.message}</span><span className="fix">{i.fix}</span>
          {i.roomId && /room:/.test(i.id) && <div><button className="btn sm" onClick={() => add(i.roomId)}><Icon name="plus" size={16} /> Add a doorway for this room</button></div>}
        </div>
      ))}

      <section className="stack" aria-label="Doorways">
        {sorted.map((c) => {
          const own = stepIssues.filter((i) => i.connectionId === c.id);
          const isOpen = open === c.id;
          return (
            <div key={c.id} className={`card${isOpen ? ' raised' : ''}`}>
              <button className="row between" style={{ width: '100%', background: 'none', border: 0, padding: 0, cursor: 'pointer', textAlign: 'left' }} aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : c.id)}>
                <span>
                  <Icon name="door" size={18} /> <strong>{connectionLabel(c, rooms)}</strong> <span className="small muted">{KIND_LABEL[c.kind]}{c.fromScan ? ' · from the walk-through' : ''}</span>
                </span>
                {own.length === 0 ? <span className="badge ok"><Icon name="check" size={14} /> Confirmed</span> : <span className="badge warn">{own.length} to do</span>}
              </button>
              {isOpen && <div style={{ marginTop: '0.9rem' }}><ConnectionEditor model={model} conn={c} issues={stepIssues} onDone={() => setOpen(null)} /></div>}
            </div>
          );
        })}
        <div><button className="btn" onClick={() => add()}><Icon name="plus" /> Add a doorway, opening or stairs</button></div>
      </section>

      <section className="card stack">
        <h3>Is every doorway listed?</h3>
        <p className="small muted">Include doors you did not walk through and at least one door to the outside if you want it on the plan. Missed one? Add it above.</p>
        <label className="row nowrap">
          <input
            type="checkbox" style={{ width: 22, height: 22 }} checked={house!.setup.connectionsConfirmed}
            onChange={(e) => commit([{ type: 'house', id: houseId, patch: { setup: { ...house!.setup, connectionsConfirmed: e.target.checked } } }])}
          />
          <span>Yes — these are all the doorways between the rooms.</span>
        </label>
      </section>
    </div>
  );
}
