import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { Checkpoint, ID, Item, Room } from '../../domain/types';
import { dragWall, roomArea, wallLen, wallLetter } from '../../domain/geometry';
import { base, displayName, estimate } from '../../domain/factory';
import { formatArea, formatLength } from '../../domain/units';
import { RANGES, type editImpact } from '../../domain/validation';
import { placeOf, placePhrase, searchItems, searchPlaces, type PlaceResult } from '../../domain/search';
import { formatQty } from '../../domain/quickAdd';
import { commit, currentIds, notify, useStore, type Change } from '../../data/store';
import { useList, useModel, type Model } from '../../data/hooks';
import { Floorplan, type Highlight } from '../../ui/Floorplan';
import { MeasureInput } from '../../ui/MeasureInput';
import { Confirm, Empty, Icon, Sheet, UnitToggle } from '../../ui/common';
import { planRoomEdit, RoomMeasure } from '../setup/RoomMeasure';
import { ConnectionEditor, connectionLabel } from '../setup/ConnectionsStep';
import { RoomStorage } from '../setup/StorageStep';
import { QuickAdd } from '../inventory/InventoryPage';
import { moveStackChanges } from '../storage/ObjectEditor';

const House3D = lazy(() => import('../../ui/House3D'));

type Pending = { changes: Change[]; impact: NonNullable<ReturnType<typeof planRoomEdit>['impact']>; label: string };

function ItemsAt({ model, locationIds, title, excludeId }: { model: Model; locationIds: ID[]; title: string; excludeId?: ID }) {
  const set = new Set(locationIds);
  const items = model.items.filter((i) => i.locationId && set.has(i.locationId) && i.id !== excludeId);
  if (excludeId && items.length === 0) return null;
  const multi = locationIds.length > 1;
  return (
    <section className="stack" aria-label={title}>
      <h3 style={{ margin: 0 }}>{title}</h3>
      {items.length === 0 ? (
        <p className="muted small">Nothing is stored here yet.</p>
      ) : (
        <ul className="list">
          {items.map((i) => {
            const l = model.index.locations.get(i.locationId!);
            return (
              <li key={i.id} className="row between">
                <span>
                  <strong>{i.name}</strong>
                  {multi && l && <span className="small muted"> · {l.relation === 'inside' ? 'in' : l.relation} {displayName(l)}</span>}
                </span>
                <span className={`badge${i.qty <= 0 ? ' bad' : ''}`}>{i.qty <= 0 ? 'None left' : formatQty(i.qty, i.unit)}</span>
              </li>
            );
          })}
        </ul>
      )}
      <Link className="btn sm" to="../inventory" relative="path" state={{ locationId: locationIds[0] }}><Icon name="box" size={16} /> Open in inventory</Link>
    </section>
  );
}

function Checkpoints({ model, room }: { model: Model; room: Room }) {
  const { houseId, userId } = currentIds();
  const all = useList('checkpoint').filter((c) => c.roomId === room.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const save = (label: string) => {
    const cp: Checkpoint = {
      ...base('checkpoint', houseId, userId), roomId: room.id, label,
      snapshot: { room, connections: model.connections.filter((c) => c.a.roomId === room.id || c.b?.roomId === room.id) },
    };
    commit([{ put: cp }, ...all.slice(4).map((c) => ({ type: 'checkpoint' as const, id: c.id, remove: true as const }))]);
    notify('Checkpoint saved.', 'success');
  };
  const restore = (cp: Checkpoint) => {
    const r = cp.snapshot.room;
    commit(
      [
        { type: 'room', id: room.id, patch: { name: r.name, walls: r.walls, ceiling: r.ceiling, method: r.method, levelId: r.levelId, geometryVersion: room.geometryVersion + 1 } },
        ...cp.snapshot.connections.map((c) => ({ type: 'connection' as const, id: c.id, patch: { kind: c.kind, a: c.a, b: c.b, width: c.width, height: c.height, confirmed: c.confirmed, deletedAt: null } })),
      ],
      { undo: `Restore ${room.name}` },
    );
    notify(`${room.name} restored to “${cp.label}”. Inventory and other rooms were not changed.`, 'success');
  };
  return (
    <div className="stack">
      <p className="small muted" style={{ margin: 0 }}>A checkpoint remembers this room’s walls, ceiling and doorways. Restoring one does not touch inventory or other rooms.</p>
      <div><button className="btn sm" onClick={() => save(`Saved ${new Date().toLocaleString()}`)}><Icon name="plus" size={16} /> Save a checkpoint now</button></div>
      {all.map((c) => (
        <div key={c.id} className="row between">
          <span className="small">{c.label}</span>
          <button className="btn sm" onClick={() => restore(c)}><Icon name="history" size={16} /> Restore</button>
        </div>
      ))}
    </div>
  );
}

function RepairPanel({ model, room }: { model: Model; room: Room }) {
  const { houseId, userId } = currentIds();
  const conns = model.connections.filter((c) => c.a.roomId === room.id || c.b?.roomId === room.id);
  const issues = model.issues.filter((i) => i.roomId === room.id || (i.connectionId && conns.some((c) => c.id === i.connectionId)));
  const saved = useRef(new Set<ID>());
  const checkpoints = useList('checkpoint');

  // First time a room is opened for editing in this session: keep a way back.
  useEffect(() => {
    if (saved.current.has(room.id)) return;
    saved.current.add(room.id);
    const mine = checkpoints.filter((c) => c.roomId === room.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const cp: Checkpoint = {
      ...base('checkpoint', houseId, userId), roomId: room.id, label: `Before editing, ${new Date().toLocaleString()}`,
      snapshot: { room, connections: conns },
    };
    commit([{ put: cp }, ...mine.slice(4).map((c) => ({ type: 'checkpoint' as const, id: c.id, remove: true as const }))]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room.id]);

  return (
    <div className="stack">
      <div className="row between">
        <h2 style={{ margin: 0 }}>Edit {room.name}</h2>
        <UnitToggle system={model.house!.units} />
      </div>
      <p className="small muted" style={{ margin: 0 }}>
        {room.pos ? 'Drag storage to where it stands, add planned pieces, or open the floor plan to change the room itself.' : 'Only this room changes. Drag a wall in the plan for a rough adjustment, then tap its dimension and type the measured value.'}
      </p>
      {issues.length > 0 && (
        <div className="stack">
          {issues.slice(0, 5).map((i) => <div className="issue" key={i.id}><span>{i.message}</span><span className="fix">{i.fix}</span></div>)}
        </div>
      )}
      {room.pos && (
        <Link className="btn" to="../setup/layout" relative="path"><Icon name="edit" size={18} /> Change rooms, sizes and doors</Link>
      )}
      <details open={!room.pos} hidden={!!room.pos}>
        <summary><strong>Walls and ceiling</strong></summary>
        <div style={{ marginTop: '0.6rem' }}><RoomMeasure model={model} room={room} issues={issues} guard /></div>
      </details>
      <details hidden={!!room.pos}>
        <summary><strong>Doorways ({conns.length})</strong></summary>
        <div className="stack" style={{ marginTop: '0.6rem' }}>
          {conns.map((c) => (
            <details key={c.id} className="card tight">
              <summary>{connectionLabel(c, model.rooms)} {c.confirmed ? '' : <span className="badge warn">check</span>}</summary>
              <div style={{ marginTop: '0.6rem' }}><ConnectionEditor model={model} conn={c} issues={model.issues} /></div>
            </details>
          ))}
          <Link className="btn sm" to="../setup/connections" relative="path"><Icon name="plus" size={16} /> Add or review doorways</Link>
        </div>
      </details>
      <details open={!!room.pos}>
        <summary><strong>Storage and planning</strong></summary>
        <div style={{ marginTop: '0.6rem' }}>
          <p className="small muted">New pieces added here are <strong>planned</strong> placeholders (dashed) for trying out a layout. Mark one as real once it exists and you have measured it.</p>
          <RoomStorage model={model} room={room} planned />
        </div>
      </details>
      <details>
        <summary><strong>Checkpoints and rollback</strong></summary>
        <div style={{ marginTop: '0.6rem' }}><Checkpoints model={model} room={room} /></div>
      </details>
      <Link className="btn sm" to={room.pos ? '../setup/photos' : '../setup/capture'} relative="path"><Icon name="video" size={16} /> {room.pos ? 'Take a new photo of this room' : 'Re-record this room’s video'}</Link>
    </div>
  );
}

export default function HomePage() {
  const model = useModel();
  const { house, rooms, connections, layout, objects, locations, items, index } = model;
  const online = useStore((s) => s.online);
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const [view, setView] = useState<'2d' | '3d'>(() => (localStorage.getItem('hb.view') === '3d' ? '3d' : '2d'));
  const [no3d, setNo3d] = useState(false);
  const [mode, setMode] = useState<'store' | 'edit'>('store');
  const [roomId, setRoomId] = useState<ID | null>(null);
  const [objectId, setObjectId] = useState<ID | null>(null);
  const [locationId, setLocationId] = useState<ID | null>(null);
  /** Index of the result the user picked; -1 while the whole house is shown with every match. */
  const [cur, setCur] = useState(-1);
  const [wallEdit, setWallEdit] = useState<{ roomId: ID; wallId: ID } | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);

  const results = useMemo(() => searchItems(q, items, index), [q, items, index]);
  const places = useMemo(() => searchPlaces(q, index), [q, index]);
  // A new search starts zoomed out so every match is visible at once.
  useEffect(() => {
    setCur(-1);
    if (q) {
      setRoomId(null);
      setObjectId(null);
      setLocationId(null);
    }
  }, [q]);
  const current = cur >= 0 ? results[Math.min(cur, results.length - 1)] ?? null : null;

  const highlights: Highlight[] = useMemo(() => {
    const out = new Map<ID, Highlight>();
    results.forEach((r, i) => {
      const id = r.item.locationId;
      if (!id || !index.locations.has(id)) return;
      const isCur = current?.item.id === r.item.id;
      const have = out.get(id);
      if (!have) out.set(id, { locationId: id, n: i + 1, current: isCur });
      else if (isCur) out.set(id, { locationId: id, n: i + 1, current: true });
    });
    return [...out.values()];
  }, [results, current, index]);

  const selectLocation = (id: ID) => {
    const l = index.locations.get(id);
    if (!l) return;
    setRoomId(l.roomId);
    setObjectId(l.objectId);
    setLocationId(id);
    const i = results.findIndex((r) => r.item.locationId === id);
    if (i >= 0) setCur(i);
  };
  const selectObject = (id: ID) => {
    const o = objects.find((x) => x.id === id);
    if (!o) return;
    setRoomId(o.roomId);
    setObjectId(id);
    // A piece with a single place opens straight to it, ready for adding things.
    const own = locations.filter((l) => l.objectId === id);
    setLocationId(own.length === 1 ? own[0].id : null);
    const i = results.findIndex((r) => r.place.object?.id === id);
    if (i >= 0) setCur(i);
  };
  /** Go to one result: its room, its exact place, and its marker. */
  const pick = (i: number) => {
    const n = ((i % results.length) + results.length) % results.length;
    const r = results[n];
    if (!r) return;
    if (r.item.locationId && index.locations.has(r.item.locationId)) selectLocation(r.item.locationId);
    setCur(n);
  };
  const openPlace = (p: PlaceResult) => {
    if (p.kind === 'room') {
      setRoomId(p.id);
      setObjectId(null);
      setLocationId(null);
    } else if (p.kind === 'object') selectObject(p.id);
    else selectLocation(p.id);
  };
  const selectRoom = (id: ID) => {
    setRoomId(id === roomId && !q ? null : id);
    setObjectId(null);
    setLocationId(null);
  };
  const changeView = (v: '2d' | '3d') => {
    setView(v);
    localStorage.setItem('hb.view', v);
  };

  const room = rooms.find((r) => r.id === roomId) ?? null;
  const editing = mode === 'edit';
  const show3d = view === '3d' && !no3d && !editing;

  const tryEdit = (r: Room, patch: Parameters<typeof planRoomEdit>[2], label: string, extra: Change[] = []) => {
    const plan = planRoomEdit(model, r, patch, extra);
    if (plan.impact) setPending({ changes: plan.changes, impact: plan.impact, label });
    else commit(plan.changes, { undo: label });
  };

  const onDragWall = (id: ID, wallIndex: number, delta: number) => {
    const r = rooms.find((x) => x.id === id);
    if (!r) return;
    const d = dragWall(r, wallIndex, delta);
    const walls = r.walls.map((w, i) => (d.lengths[i] !== wallLen(w) ? { ...w, length: estimate(d.lengths[i]) } : w));
    const extra: Change[] = [];
    if (d.originShift.x || d.originShift.y) {
      for (const o of objects.filter((x) => x.roomId === id)) extra.push({ type: 'storageObject', id: o.id, patch: { x: o.x + d.originShift.x, y: o.y + d.originShift.y } });
      for (const l of locations.filter((x) => x.roomId === id && x.rect)) extra.push({ type: 'location', id: l.id, patch: { rect: { ...l.rect!, x: l.rect!.x + d.originShift.x, y: l.rect!.y + d.originShift.y } } });
    }
    tryEdit(r, { walls }, 'Drag wall', extra);
    const changed = r.walls.map((w, i) => (d.lengths[i] !== wallLen(w) ? wallLetter(i) : '')).filter(Boolean).join(' and ');
    notify(`Rough adjustment: wall${changed.length > 1 ? 's' : ''} ${changed} of ${r.name} ${changed.length > 1 ? 'are' : 'is'} now an estimate. Tap the dimension to enter the measured value.`, 'info');
  };

  const editWallRoom = wallEdit ? rooms.find((r) => r.id === wallEdit.roomId) : null;
  const editWall = editWallRoom?.walls.find((w) => w.id === wallEdit?.wallId);

  if (!house) return null;
  const attention = model.issues.length;
  const hasEstimates = rooms.some((r) => r.walls.some((w) => !w.length.verified));
  const hasPlanned = objects.some((o) => o.provenance === 'planned');

  const side = (() => {
    if (q) {
      const approx = results.length > 0 && !!results[0].approximate;
      const total = results.length;
      return (
        <div className="stack">
          <div className="row between nowrap">
            <h2 style={{ margin: 0 }}>
              {total === 0 ? `Nothing called “${q}”` : approx ? `No exact match for “${q}”` : `${total} item${total === 1 ? '' : 's'} match${total === 1 ? 'es' : ''} “${q}”`}
            </h2>
            {total > 1 && (
              <span className="row nowrap" style={{ gap: 4 }}>
                <button className="btn icon sm" onClick={() => pick(cur < 0 ? total - 1 : cur - 1)} aria-label="Previous match"><Icon name="left" size={16} /></button>
                <button className="btn icon sm" onClick={() => pick(cur + 1)} aria-label="Next match"><Icon name="right" size={16} /></button>
              </span>
            )}
          </div>
          {!online && <p className="small muted" style={{ margin: 0 }}>Offline — searching the copy saved on this device.</p>}
          {approx && <p className="small muted" style={{ margin: 0 }}>Did you mean one of these?</p>}
          {total > 0 && (
            <div className="stack" role="list" aria-label="Matching items">
              {results.map((r, i) => (
                <button key={r.item.id} role="listitem" className={`result${current?.item.id === r.item.id ? ' cur' : ''}`} aria-current={current?.item.id === r.item.id} onClick={() => pick(i)}>
                  <span className="num" aria-hidden="true">{i + 1}</span>
                  <span className="grow">
                    <span className="name">{r.item.name} · {r.item.qty <= 0 ? 'none left' : formatQty(r.item.qty, r.item.unit)}</span>
                    <span className="where" style={{ display: 'block' }}>{r.place.path}</span>
                  </span>
                </button>
              ))}
            </div>
          )}
          {current?.place.location && (
            <ItemsAt model={model} locationIds={[current.place.location.id]} excludeId={current.item.id} title={`Also ${placePhrase(current.place)}`} />
          )}
          {current && !current.place.location && <p className="small muted">{current.item.name} has no place yet, so there is nothing to show on the plan. Give it one in the inventory.</p>}
          {places.length > 0 && (
            <section className="stack" aria-label="Matching rooms and storage">
              <h3 style={{ margin: 0 }}>{total ? 'Rooms and storage' : 'Rooms and storage with that name'}</h3>
              {places.map((p) => (
                <button key={p.kind + p.id} className="result" onClick={() => openPlace(p)}>
                  <Icon name={p.kind === 'room' ? 'home' : 'box'} size={18} />
                  <span className="grow"><span className="name">{p.label}</span></span>
                </button>
              ))}
            </section>
          )}
          {total === 0 && places.length === 0 && (
            <Empty title="No items, rooms or storage match">
              <p className="small">Try one word, or another name for it. Names, other names, categories, details and where things are kept are all searched.</p>
              <Link className="btn sm" to="../inventory" relative="path">Add it to the inventory</Link>
            </Empty>
          )}
        </div>
      );
    }
    if (editing && room) return <RepairPanel key={room.id} model={model} room={room} />;
    if (editing) return <Empty title="Choose a room to edit"><p className="small">Tap a room in the plan. Each room is edited on its own, so nothing else needs redoing.</p></Empty>;
    const obj = objects.find((o) => o.id === objectId);
    const loc = locationId ? index.locations.get(locationId) : null;
    // What a tapped piece stands on, and what stands on it: one tap to move through the stack.
    const stack = (o: typeof obj) => {
      if (!o) return null;
      const below = objects.find((x) => x.id === o.onTopOf);
      const above = objects.filter((x) => x.onTopOf === o.id);
      if (!below && !above.length) return null;
      return (
        <div className="row">
          {above.map((x) => <button key={x.id} className="btn sm" onClick={() => selectObject(x.id)}>On top: {displayName(x)}</button>)}
          {below && <button className="btn sm" onClick={() => selectObject(below.id)}>Stands on: {displayName(below)}</button>}
        </div>
      );
    };
    if (loc) {
      const parent = loc.objectId ? objects.find((o) => o.id === loc.objectId) : undefined;
      const siblings = parent ? locations.filter((l) => l.objectId === parent.id).sort((a, b) => a.index - b.index) : [];
      return (
        <div className="stack">
          <div className="row between">
            <h2 style={{ margin: 0 }}>{parent ? displayName(parent) : displayName(loc)}</h2>
            {parent?.provenance === 'planned' && <span className="badge plan">Planned</span>}
          </div>
          {siblings.length > 1 && (
            <div className="row" role="group" aria-label="Places in this piece">
              {siblings.map((l) => <button key={l.id} className="btn sm" aria-pressed={l.id === loc.id} onClick={() => selectLocation(l.id)}>{displayName(l)}</button>)}
            </div>
          )}
          {stack(parent)}
          <QuickAdd model={model} locationId={loc.id} />
          <ItemsAt model={model} locationIds={[loc.id]} title={`${loc.relation === 'inside' ? 'In' : loc.relation === 'on' ? 'On' : 'At'} ${siblings.length > 1 ? displayName(loc) : parent ? displayName(parent) : displayName(loc)} now`} />
        </div>
      );
    }
    if (obj) {
      const own = locations.filter((l) => l.objectId === obj.id).sort((a, b) => a.index - b.index);
      return (
        <div className="stack">
          <div className="row between">
            <h2 style={{ margin: 0 }}>{displayName(obj)}</h2>
            {obj.provenance === 'planned' && <span className="badge plan">Planned</span>}
          </div>
          {stack(obj)}
          <p className="small muted" style={{ margin: 0 }}>Choose where in it to look or add things:</p>
          <div className="stack">
            {own.map((l) => (
              <button key={l.id} className="result" onClick={() => selectLocation(l.id)}>
                <span className="rel">{l.relation === 'inside' ? 'in' : l.relation}</span>
                <span className="grow"><span className="name">{displayName(l)}</span></span>
                <span className="small muted">{items.filter((i) => i.locationId === l.id).length} items</span>
              </button>
            ))}
          </div>
        </div>
      );
    }
    if (room) {
      const here = objects.filter((o) => o.roomId === room.id);
      const zones = locations.filter((l) => l.roomId === room.id && !l.objectId);
      const count = (ids: ID[]) => items.filter((i: Item) => i.locationId && ids.includes(i.locationId)).length;
      return (
        <div className="stack">
          <div className="row between">
            <h2 style={{ margin: 0 }}>{room.name}</h2>

          </div>
          <p className="small muted" style={{ margin: 0 }}>
            {formatArea(roomArea(room), house.units)} · ceiling {formatLength(room.ceiling.mm, house.units)} · {house.levels.find((l) => l.id === room.levelId)?.name}
          </p>
          {here.length + zones.length === 0 && <p className="small muted">No storage in this room yet. Use “Edit plan” to add some.</p>}
          <div className="stack">
            {here.map((o) => (
              <button key={o.id} className="result" onClick={() => selectObject(o.id)}>
                <span className="grow"><span className="name">{displayName(o)}</span></span>
                {o.provenance === 'planned' && <span className="badge plan">Planned</span>}
                <span className="small muted">{count(locations.filter((l) => l.objectId === o.id).map((l) => l.id))} items</span>
              </button>
            ))}
            {zones.map((z) => (
              <button key={z.id} className="result" onClick={() => selectLocation(z.id)}>
                <span className="grow"><span className="name">{displayName(z)}</span></span>
                <span className="small muted">{count([z.id])} items</span>
              </button>
            ))}
          </div>
        </div>
      );
    }
    return (
      <div className="stack">
        <h2 style={{ margin: 0 }}>{house.name}</h2>
        {house.isSample && <p className="small muted" style={{ margin: 0 }}>Sample data — not created from a real walk-through.</p>}
        {attention > 0 && (
          <div className="callout small">
            {attention} thing{attention === 1 ? '' : 's'} in the plan need{attention === 1 ? 's' : ''} attention after recent edits (for example an estimate that has not been measured). <Link to="../setup/review" relative="path">Review</Link>
          </div>
        )}
        <p className="small muted" style={{ margin: 0 }}>Only rooms and storage are drawn. Tap a piece of storage to see what is in it and add things.</p>
        <div className="stack">
          {rooms.map((r) => (
            <button key={r.id} className="result" onClick={() => selectRoom(r.id)}>
              <span className="grow"><span className="name">{r.name}</span></span>
              <span className="small muted">{items.filter((i) => i.locationId && index.locations.get(i.locationId)?.roomId === r.id).length} items</span>
            </button>
          ))}
        </div>
      </div>
    );
  })();

  return (
    <div className="split">
      <div className="viewer">
        {show3d ? (
          <Suspense fallback={<div className="spin" role="status" aria-label="Loading 3D view" />}>
            <House3D
              rooms={rooms} connections={connections} layout={layout} objects={objects} locations={locations} selectedRoomId={roomId} highlights={highlights}
              onSelectRoom={selectRoom} onSelectObject={selectObject} onSelectLocation={selectLocation}
              onUnavailable={() => { setNo3d(true); notify('3D is not available in this browser, so the floor plan is shown instead. Search works the same.', 'info'); }}
            />
          </Suspense>
        ) : (
          <Floorplan
            rooms={rooms} connections={connections} layout={layout} system={house.units} objects={objects} locations={locations}
            selectedRoomId={roomId} selectedObjectId={objectId} highlights={highlights} showDims={editing} fitRoomId={roomId}
            editable={editing} onSelectRoom={selectRoom} onSelectObject={selectObject} onSelectLocation={selectLocation}
            onSelectWall={editing ? (r, w) => setWallEdit({ roomId: r, wallId: w }) : undefined}
            onDragWall={editing && house.setup.mode !== 'plan' ? onDragWall : undefined}
            onMoveObject={editing ? (id, x, y) => commit(moveStackChanges(id, x, y), { undo: 'Move storage' }) : undefined}
          />
        )}
        <div className="overlay">
          <div className="seg" role="group" aria-label="View">
            <button aria-pressed={!show3d} onClick={() => changeView('2d')}><Icon name="layers" size={16} /> Plan</button>
            <button aria-pressed={show3d} disabled={no3d || editing} title={editing ? '3D is for looking only; switch to View to use it' : undefined} onClick={() => changeView('3d')}><Icon name="cube" size={16} /> 3D</button>
          </div>
          <div className="seg" role="group" aria-label="Mode">
            <button aria-pressed={!editing} onClick={() => setMode('store')} title="Look around and find things. Nothing in the plan can be moved.">View</button>
            <button aria-pressed={editing} onClick={() => { setMode('edit'); if (q) setParams({}); }}><Icon name="edit" size={16} /> Edit plan</button>
          </div>
        </div>
        {roomId && !editing && (
          <button className="btn sm whole" onClick={() => { setRoomId(null); setObjectId(null); setLocationId(null); setCur(-1); }}>Show whole house</button>
        )}
        {(hasEstimates || hasPlanned) && !roomId && (
          <div className="legend" aria-hidden="true">
            {hasEstimates && <span><i className="unv" /> not measured yet</span>}
            {hasPlanned && <span><i className="pl" /> planned, not real yet</span>}
          </div>
        )}
      </div>
      <aside className="side" aria-label="Details">{side}</aside>

      {wallEdit && editWallRoom && editWall && (
        <Sheet title={`${editWallRoom.name} — wall ${wallLetter(editWallRoom.walls.indexOf(editWall))}`} onClose={() => setWallEdit(null)} footer={<button className="btn primary" onClick={() => setWallEdit(null)}>Done</button>}>
          <div className="row between" style={{ marginBottom: '0.5rem' }}>
            <span className="small muted">Type the measured length of this wall.</span>
            <UnitToggle system={house.units} />
          </div>
          <MeasureInput
            label="Wall length" letter={wallLetter(editWallRoom.walls.indexOf(editWall))} value={editWall.length} system={house.units} range={RANGES.wall}
            hint="Measure along the floor, corner to corner."
            onChange={(m) => tryEdit(editWallRoom, { walls: editWallRoom.walls.map((w) => (w.id === editWall.id ? { ...w, length: m } : w)) }, `Measure ${editWallRoom.name}`)}
          />
        </Sheet>
      )}
      {pending && <ImpactDialog model={model} pending={pending} onClose={() => setPending(null)} />}
    </div>
  );
}

function ImpactDialog({ model, pending, onClose }: { model: Model; pending: Pending; onClose: () => void }) {
  const impact: ReturnType<typeof editImpact> = pending.impact;
  return (
    <Confirm title="This change affects other parts of the plan" confirmLabel="Apply change" onClose={onClose} onConfirm={() => commit(pending.changes, { undo: pending.label })}>
      {impact.movedRooms.length > 0 && (
        <p><strong>Rooms that will shift:</strong> {impact.movedRooms.map((id) => model.rooms.find((r) => r.id === id)?.name).join(', ')}. Their own measurements, names and contents stay as they are.</p>
      )}
      {impact.newIssues.length > 0 && (
        <div className="stack">
          <strong>New problems this would create:</strong>
          {impact.newIssues.slice(0, 6).map((i) => <div className="issue" key={i.id}><span>{i.message}</span><span className="fix">{i.fix}</span></div>)}
        </div>
      )}
      <p className="small muted" style={{ marginTop: '0.8rem' }}>You can undo this afterwards, or restore the room from a checkpoint.</p>
    </Confirm>
  );
}
