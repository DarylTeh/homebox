import { useEffect, useMemo, useRef, useState } from 'react';
import type { Connection, ID, Room } from '../../domain/types';
import { DIRS, type Pt } from '../../domain/geometry';
import { entered, makeConnection, makeRoom, uid } from '../../domain/factory';
import {
  DEFAULT_CEILING_PLAN_MM, DEFAULT_DOOR_MM, MIN_ROOM_MM, doorEnds, nearestWall, nextRoomPos, rewireDoors, roomRect, snap, snapRect,
  wallLength, wallStartPt, type Rect,
} from '../../domain/plan';
import { formatLength } from '../../domain/units';
import { commit, currentIds, getData, notify, type Change } from '../../data/store';
import type { Model } from '../../data/hooks';
import { Icon, UnitToggle } from '../../ui/common';
import { LengthField } from '../storage/ObjectEditor';
import { removeRoomChanges } from './RoomsStep';

type Sel = { kind: 'room' | 'door'; id: ID } | null;
type Drag =
  | { kind: 'move' | 'resize'; roomId: ID; rect: Rect }
  | { kind: 'door'; id: ID | 'new'; roomId: ID | null; wallIndex: number; offset: number; at: Pt };

const DOOR_GRAB_MM = 1500;

/**
 * Draw the house: add room rectangles, drag them together, drop doors on the
 * walls, name each room. Sizes come from the grid (10 cm steps) or can be
 * typed exactly.
 */
export function PlanBuilder({ model }: { model: Model }) {
  const { house, connections } = model;
  const { houseId, userId } = currentIds();
  const system = house!.units;
  const [levelId, setLevelId] = useState<ID>(house!.levels[0].id);
  const [sel, setSel] = useState<Sel>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  const rooms = useMemo(() => model.rooms.filter((r) => r.levelId === levelId && r.pos), [model.rooms, levelId]);
  const doors = connections.filter((c) => c.kind !== 'stairs' && rooms.some((r) => r.id === c.a.roomId));
  const selRoom = sel?.kind === 'room' ? rooms.find((r) => r.id === sel.id) ?? null : null;
  const selDoor = sel?.kind === 'door' ? doors.find((d) => d.id === sel.id) ?? null : null;
  const rectOf = (r: Room): Rect => (drag && drag.kind !== 'door' && drag.roomId === r.id ? drag.rect : roomRect(r));

  /* ----- view: fitted to the rooms, frozen while dragging ----- */
  const [view, setView] = useState({ x: -1500, y: -1500, w: 9000, h: 7000 });
  useEffect(() => {
    if (drag) return;
    const rs = rooms.map(roomRect);
    if (!rs.length) return setView({ x: -1500, y: -1500, w: 9000, h: 7000 });
    const pad = 1600;
    const x0 = Math.min(...rs.map((r) => r.x)) - pad;
    const y0 = Math.min(...rs.map((r) => r.y)) - pad;
    const x1 = Math.max(...rs.map((r) => r.x + r.w)) + pad;
    const y1 = Math.max(...rs.map((r) => r.y + r.d)) + pad;
    setView({ x: x0, y: y0, w: Math.max(7000, x1 - x0), h: Math.max(5000, y1 - y0) });
  }, [rooms, drag]);

  const toPlan = (e: { clientX: number; clientY: number }): Pt => {
    const svg = svgRef.current!;
    const m = svg.getScreenCTM()!.inverse();
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m);
    return { x: p.x, y: p.y };
  };
  /** mm per screen pixel, for sizing handles and labels. */
  const [px, setPx] = useState(10);
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const update = () => setPx(Math.max(view.w / (el.clientWidth || 1), view.h / (el.clientHeight || 1)));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [view]);

  /* ----- saving ----- */
  const roomChanges = (room: Room, rect: Rect): Change[] => {
    const old = roomRect(room);
    const walls = room.walls.map((w, i) => ({ ...w, length: entered(i % 2 === 0 ? rect.w : rect.d, userId) }));
    const changes: Change[] = [{ type: 'room', id: room.id, patch: { pos: { x: rect.x, y: rect.y }, walls, geometryVersion: room.geometryVersion + 1 } }];
    // Keep storage where it stands when the top or left wall moves.
    const dx = old.x - rect.x;
    const dy = old.y - rect.y;
    if ((dx || dy) && (rect.w !== old.w || rect.d !== old.d)) {
      for (const o of Object.values(getData().storageObject)) if (!o.deletedAt && o.roomId === room.id) changes.push({ type: 'storageObject', id: o.id, patch: { x: o.x + dx, y: o.y + dy } });
    }
    const next = model.rooms.map((r) => (r.id === room.id ? { ...r, pos: { x: rect.x, y: rect.y }, walls } : r));
    for (const d of rewireDoors(next, connections, userId)) changes.push({ type: 'connection', id: d.id, patch: d.patch as Record<string, unknown> });
    return changes;
  };

  const addRoom = () => {
    const r = makeRoom(houseId, userId, levelId, model.rooms.length);
    const p = nextRoomPos(rooms);
    r.pos = { x: snap(p.x), y: snap(p.y) };
    r.walls = r.walls.map((w, i) => ({ ...w, length: entered(i % 2 === 0 ? 3500 : 3000, userId) }));
    r.ceiling = entered(DEFAULT_CEILING_PLAN_MM, userId);
    r.confirmed = true;
    commit([{ put: r }], { undo: 'Add room' });
    setSel({ kind: 'room', id: r.id });
    setTimeout(() => nameRef.current?.focus(), 50);
  };

  const putDoor = (roomId: ID, wallIndex: number, offset: number, existing?: Connection) => {
    const room = model.rooms.find((r) => r.id === roomId);
    if (!room) return;
    const width = existing?.width.mm ?? DEFAULT_DOOR_MM;
    const ends = doorEnds(model.rooms, room, wallIndex, offset, width, userId);
    if (existing) {
      commit([{ type: 'connection', id: existing.id, patch: { a: ends.a, b: ends.b } }], { undo: 'Move door' });
      setSel({ kind: 'door', id: existing.id });
    } else {
      const c = makeConnection(houseId, userId, 'door', roomId, ends.b?.roomId ?? null, false);
      c.a = ends.a;
      c.b = ends.b;
      c.width = entered(Math.min(width, wallLength(roomRect(room), wallIndex)), userId);
      c.height = entered(2000, userId);
      c.confirmed = true;
      commit([{ put: c }], { undo: 'Add door' });
      setSel({ kind: 'door', id: c.id });
    }
  };

  /* ----- pointer interactions ----- */
  const track = (e: React.PointerEvent, onMove: (p: Pt, moved: boolean) => void, onEnd: (moved: boolean) => void) => {
    e.stopPropagation();
    e.preventDefault();
    const start = { x: e.clientX, y: e.clientY };
    let moved = false;
    const move = (ev: PointerEvent) => {
      if (Math.hypot(ev.clientX - start.x, ev.clientY - start.y) > 5) moved = true;
      onMove(toPlan(ev), moved);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      onEnd(moved);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  const startMove = (e: React.PointerEvent, room: Room) => {
    const from = toPlan(e);
    const base = roomRect(room);
    const others = rooms.filter((r) => r.id !== room.id).map(roomRect);
    let last = base;
    setSel({ kind: 'room', id: room.id });
    track(
      e,
      (p, moved) => {
        if (!moved) return;
        last = snapRect({ ...base, x: base.x + p.x - from.x, y: base.y + p.y - from.y }, others);
        setDrag({ kind: 'move', roomId: room.id, rect: last });
      },
      (moved) => {
        setDrag(null);
        if (moved && (last.x !== base.x || last.y !== base.y)) commit(roomChanges(room, last), { undo: 'Move room' });
      },
    );
  };

  const startResize = (e: React.PointerEvent, room: Room, corner: number) => {
    const base = roomRect(room);
    let last = base;
    track(
      e,
      (p) => {
        // corner: 0 top-left, 1 top-right, 2 bottom-right, 3 bottom-left
        let x0 = base.x, y0 = base.y, x1 = base.x + base.w, y1 = base.y + base.d;
        if (corner === 0 || corner === 3) x0 = Math.min(snap(p.x), x1 - MIN_ROOM_MM);
        else x1 = Math.max(snap(p.x), x0 + MIN_ROOM_MM);
        if (corner === 0 || corner === 1) y0 = Math.min(snap(p.y), y1 - MIN_ROOM_MM);
        else y1 = Math.max(snap(p.y), y0 + MIN_ROOM_MM);
        last = { x: x0, y: y0, w: x1 - x0, d: y1 - y0 };
        setDrag({ kind: 'resize', roomId: room.id, rect: last });
      },
      () => {
        setDrag(null);
        if (last !== base) commit(roomChanges(room, last), { undo: 'Resize room' });
      },
    );
  };

  const doorDragAt = (id: ID | 'new', p: Pt, width: number): Drag => {
    const hit = nearestWall(rooms, p, DOOR_GRAB_MM);
    if (!hit) return { kind: 'door', id, roomId: null, wallIndex: 0, offset: 0, at: p };
    const len = wallLength(roomRect(hit.room), hit.wallIndex);
    const w = Math.min(width, len);
    return { kind: 'door', id, roomId: hit.room.id, wallIndex: hit.wallIndex, offset: Math.min(len - w, Math.max(0, snap(hit.along - w / 2))), at: p };
  };

  const startDoor = (e: React.PointerEvent, existing: Connection | null) => {
    const width = existing?.width.mm ?? DEFAULT_DOOR_MM;
    const id = existing?.id ?? 'new';
    let last: Drag | null = null;
    if (existing) setSel({ kind: 'door', id: existing.id });
    track(
      e,
      (p, moved) => {
        if (!moved) return;
        last = doorDragAt(id, p, width);
        setDrag(last);
      },
      (moved) => {
        setDrag(null);
        if (!moved) {
          // A tap on the palette door: put it on the selected (or first) room's bottom wall.
          if (!existing) {
            const room = selRoom ?? rooms[0];
            if (!room) return notify('Add a room first, then put doors on its walls.', 'info');
            const len = wallLength(roomRect(room), 2);
            putDoor(room.id, 2, snap((len - Math.min(width, len)) / 2));
          }
          return;
        }
        if (last?.kind === 'door' && last.roomId) putDoor(last.roomId, last.wallIndex, last.offset, existing ?? undefined);
        else if (!existing) notify('Drop the door on a wall of a room.', 'info');
      },
    );
  };

  /* ----- drawing helpers ----- */
  const doorLine = (roomId: ID, wallIndex: number, offset: number, width: number): { a: Pt; b: Pt } | null => {
    const room = rooms.find((r) => r.id === roomId);
    if (!room) return null;
    const rect = rectOf(room);
    const s = wallStartPt(rect, wallIndex);
    const d = DIRS[wallIndex];
    const len = wallLength(rect, wallIndex);
    const w = Math.min(width, len);
    const off = Math.min(len - w, Math.max(0, offset));
    return { a: { x: s.x + d.x * off, y: s.y + d.y * off }, b: { x: s.x + d.x * (off + w), y: s.y + d.y * (off + w) } };
  };
  const roomName = (id: ID | undefined) => model.rooms.find((r) => r.id === id)?.name ?? 'outside';
  const issues = model.issues.filter((i) => i.step === 'layout');
  const font = 13 * px;

  return (
    <div className="stack">
      <div className="row between">
        <p className="muted grow" style={{ margin: 0 }}>
          Add a rectangle for each room and drag them together like a floor plan. Then drag a door onto every wall that has one, and name each room.
        </p>
        <UnitToggle system={system} />
      </div>

      <div className="row">
        <button className="btn primary" onClick={addRoom}><Icon name="plus" /> Add room</button>
        <button
          className="btn door-chip" onPointerDown={(e) => startDoor(e, null)} style={{ touchAction: 'none' }}
          aria-label="Add a door. Drag it onto a wall, or tap to put it on the selected room."
        >
          <Icon name="door" /> Drag a door onto a wall
        </button>
        {house!.levels.length > 1 && (
          <div className="seg" role="group" aria-label="Floor">
            {house!.levels.map((l) => <button key={l.id} aria-pressed={l.id === levelId} onClick={() => { setLevelId(l.id); setSel(null); }}>{l.name}</button>)}
          </div>
        )}
        <button
          className="btn sm ghost"
          onClick={() => {
            const id = uid();
            commit([{ type: 'house', id: houseId, patch: { levels: [...house!.levels, { id, name: `Floor ${house!.levels.length + 1}`, index: house!.levels.length }] } }], { undo: 'Add floor' });
            setLevelId(id);
          }}
        >
          <Icon name="layers" size={16} /> Add a floor
        </button>
      </div>

      <div className="card builder" style={{ padding: 0, overflow: 'hidden' }}>
        <svg
          ref={svgRef} className="plan" viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`} role="group" aria-label="Floor plan editor"
          onPointerDown={() => setSel(null)}
        >
          <defs>
            <pattern id="grid" width={1000} height={1000} patternUnits="userSpaceOnUse">
              <path d="M1000 0H0V1000" fill="none" stroke="var(--line)" strokeWidth={1.2 * px} />
            </pattern>
          </defs>
          <rect x={view.x} y={view.y} width={view.w} height={view.h} fill="url(#grid)" />
          {rooms.length === 0 && (
            <text x={view.x + view.w / 2} y={view.y + view.h / 2} textAnchor="middle" fontSize={font * 1.2} className="dim">Tap “Add room” to start. Each square is 1 m.</text>
          )}

          {rooms.map((room) => {
            const r = rectOf(room);
            const selected = selRoom?.id === room.id;
            return (
              <g key={room.id} className={`room${selected ? ' sel' : ''}${model.layout.overlaps.some((o) => o.includes(room.id)) ? ' bad' : ''}`}>
                <rect
                  className="room-fill builder-room" x={r.x} y={r.y} width={r.w} height={r.d} style={{ touchAction: 'none' }}
                  tabIndex={0} role="button" aria-pressed={selected}
                  aria-label={`${room.name}, ${formatLength(r.w, system)} by ${formatLength(r.d, system)}. Drag to move; arrow keys also move it.`}
                  onPointerDown={(e) => startMove(e, room)}
                  onKeyDown={(e) => {
                    const step = { ArrowLeft: [-100, 0], ArrowRight: [100, 0], ArrowUp: [0, -100], ArrowDown: [0, 100] }[e.key];
                    if (step) {
                      e.preventDefault();
                      commit(roomChanges(room, { ...r, x: r.x + step[0], y: r.y + step[1] }), { undo: 'Move room' });
                    } else if (e.key === 'Enter' || e.key === ' ') setSel({ kind: 'room', id: room.id });
                  }}
                />
                <rect x={r.x} y={r.y} width={r.w} height={r.d} fill="none" className="wall" pointerEvents="none" />
                <text className="room-name" x={r.x + r.w / 2} y={r.y + r.d / 2 - font * 0.3} fontSize={font * 1.2} textAnchor="middle">
                  {room.name}{room.nameConfirmed ? '' : ' ✎'}
                </text>
                <text className="dim" x={r.x + r.w / 2} y={r.y + r.d / 2 + font * 1.1} fontSize={font * 0.95} textAnchor="middle">
                  {formatLength(r.w, system)} × {formatLength(r.d, system)}
                </text>
                {selected && [0, 1, 2, 3].map((k) => {
                  const cx = k === 0 || k === 3 ? r.x : r.x + r.w;
                  const cy = k < 2 ? r.y : r.y + r.d;
                  return (
                    <circle
                      key={k} className="handle" cx={cx} cy={cy} r={11 * px} style={{ touchAction: 'none', cursor: k % 2 === 0 ? 'nwse-resize' : 'nesw-resize' }}
                      onPointerDown={(e) => startResize(e, room, k)} aria-label="Resize handle"
                    />
                  );
                })}
              </g>
            );
          })}

          {doors.map((c) => {
            const dragging = drag?.kind === 'door' && drag.id === c.id;
            if (dragging && !drag.roomId) return null;
            const wallIndex = dragging ? drag.wallIndex : rooms.find((r) => r.id === c.a.roomId)?.walls.findIndex((w) => w.id === c.a.wallId) ?? -1;
            if (wallIndex < 0) return null;
            const line = doorLine(dragging ? drag.roomId! : c.a.roomId, wallIndex, dragging ? drag.offset : c.a.offset.mm ?? 0, c.width.mm ?? DEFAULT_DOOR_MM);
            if (!line) return null;
            const selected = selDoor?.id === c.id;
            return (
              <g key={c.id}>
                <line className={`door${selected ? ' sel' : ''}${c.kind === 'opening' ? ' opening-kind' : ''}`} x1={line.a.x} y1={line.a.y} x2={line.b.x} y2={line.b.y} strokeWidth={9 * px} />
                <line
                  x1={line.a.x} y1={line.a.y} x2={line.b.x} y2={line.b.y} stroke="transparent" strokeWidth={34 * px} style={{ touchAction: 'none', cursor: 'grab' }}
                  tabIndex={0} role="button" aria-label={`Door between ${roomName(c.a.roomId)} and ${roomName(c.b?.roomId)}. Drag to move it along or onto another wall.`}
                  onPointerDown={(e) => startDoor(e, c)} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && setSel({ kind: 'door', id: c.id })}
                />
              </g>
            );
          })}
          {drag?.kind === 'door' && drag.id === 'new' && (() => {
            const line = drag.roomId ? doorLine(drag.roomId, drag.wallIndex, drag.offset, DEFAULT_DOOR_MM) : null;
            return line
              ? <line className="door sel" x1={line.a.x} y1={line.a.y} x2={line.b.x} y2={line.b.y} strokeWidth={9 * px} />
              : <circle cx={drag.at.x} cy={drag.at.y} r={14 * px} className="door-ghost" />;
          })()}
        </svg>
      </div>

      {selRoom && (
        <section className="card raised stack" aria-label="Selected room">
          <div className="row">
            <label className="field grow" style={{ margin: 0, minWidth: 160 }}>
              <span className="label">Room name</span>
              <RoomName key={selRoom.id} room={selRoom} inputRef={nameRef} />
            </label>
            <div style={{ width: 110 }}><LengthField label="Width" mm={roomRect(selRoom).w} system={system} onChange={(v) => v && v >= MIN_ROOM_MM && commit(roomChanges(selRoom, { ...roomRect(selRoom), w: v }), { undo: 'Resize room' })} /></div>
            <div style={{ width: 110 }}><LengthField label="Depth" mm={roomRect(selRoom).d} system={system} onChange={(v) => v && v >= MIN_ROOM_MM && commit(roomChanges(selRoom, { ...roomRect(selRoom), d: v }), { undo: 'Resize room' })} /></div>
            <div style={{ width: 110 }}><LengthField label="Ceiling" mm={selRoom.ceiling.mm} system={system} onChange={(v) => v && commit([{ type: 'room', id: selRoom.id, patch: { ceiling: entered(v, userId) } }], { undo: 'Change ceiling height' })} /></div>
          </div>
          <div className="row between">
            <span className="small muted">Drag the room to move it, or a corner dot to resize. Type exact sizes above if you know them. Ceilings start at 2.5 m.</span>
            <button
              className="btn sm ghost danger"
              onClick={() => {
                const rest = model.rooms.filter((r) => r.id !== selRoom.id);
                const removed = removeRoomChanges(selRoom.id);
                // Doors that led into the removed room from a neighbour now lead outside.
                const gone = new Set(removed.filter((c) => 'remove' in c && c.type === 'connection').map((c) => ('id' in c ? c.id : '')));
                const keep = connections.filter((c) => !gone.has(c.id));
                commit([...removed, ...rewireDoors(rest, keep, userId).map((d) => ({ type: 'connection' as const, id: d.id, patch: d.patch as Record<string, unknown> }))], { undo: `Remove ${selRoom.name}` });
                setSel(null);
              }}
            >
              <Icon name="trash" size={16} /> Remove room
            </button>
          </div>
        </section>
      )}

      {selDoor && (
        <section className="card raised stack" aria-label="Selected door">
          <strong>Door: {roomName(selDoor.a.roomId)} ↔ {roomName(selDoor.b?.roomId)}</strong>
          <div className="row">
            <div className="seg" role="group" aria-label="Type">
              <button aria-pressed={selDoor.kind === 'door'} onClick={() => commit([{ type: 'connection', id: selDoor.id, patch: { kind: 'door' } }])}>Door</button>
              <button aria-pressed={selDoor.kind === 'opening'} onClick={() => commit([{ type: 'connection', id: selDoor.id, patch: { kind: 'opening' } }])}>Open archway</button>
            </div>
            <div style={{ width: 110 }}>
              <LengthField
                label="Width" mm={selDoor.width.mm} system={system}
                onChange={(v) => {
                  if (!v || v < 300) return;
                  const room = model.rooms.find((r) => r.id === selDoor.a.roomId);
                  const wi = room?.walls.findIndex((w) => w.id === selDoor.a.wallId) ?? -1;
                  if (!room || wi < 0) return;
                  const width = Math.min(v, wallLength(roomRect(room), wi));
                  const ends = doorEnds(model.rooms, room, wi, selDoor.a.offset.mm ?? 0, width, userId);
                  commit([{ type: 'connection', id: selDoor.id, patch: { width: entered(width, userId), a: ends.a, b: ends.b } }], { undo: 'Change door width' });
                }}
              />
            </div>
            <button className="btn sm ghost danger" onClick={() => { commit([{ type: 'connection', id: selDoor.id, remove: true }], { undo: 'Remove door' }); setSel(null); }}>
              <Icon name="trash" size={16} /> Remove door
            </button>
          </div>
          <span className="small muted">Drag the door along its wall or onto another wall. A door on a wall shared by two rooms joins them.</span>
        </section>
      )}

      {issues.length > 0 && rooms.length > 0 && (
        <div className="stack">
          {issues.slice(0, 6).map((i) => (
            <button key={i.id} className="issue" style={{ textAlign: 'left', border: 0, cursor: i.roomId ? 'pointer' : 'default', font: 'inherit' }} onClick={() => i.roomId && setSel({ kind: 'room', id: i.roomId })}>
              <span>{i.message}</span><span className="fix">{i.fix}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function RoomName({ room, inputRef }: { room: Room; inputRef: React.RefObject<HTMLInputElement | null> }) {
  const [name, setName] = useState(room.nameConfirmed ? room.name : '');
  const save = () => {
    const n = name.trim();
    if (n && (n !== room.name || !room.nameConfirmed)) commit([{ type: 'room', id: room.id, patch: { name: n, nameConfirmed: true } }], { undo: 'Name room' });
  };
  return (
    <input
      ref={inputRef} className="input" value={name} placeholder={`${room.name} — e.g. Kitchen, Master bedroom`} autoComplete="off" enterKeyHint="done"
      onChange={(e) => setName(e.target.value)} onBlur={save} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    />
  );
}
