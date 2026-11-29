import { useEffect, useState } from 'react';
import type { ID, Room } from '../../domain/types';
import { uid } from '../../domain/factory';
import { deleteMedia, framesOfRoom } from '../../data/db';
import { commit, currentIds, getData, type Change } from '../../data/store';
import type { Model } from '../../data/hooks';
import { COVERAGE_LABEL, coverageOf } from '../../capture/reconstruction';
import { Confirm, Icon } from '../../ui/common';

/** Reference frames sampled from the walk-through, shown while confirming and measuring. */
export function RoomFrames({ roomId, version }: { roomId: ID; version?: number }) {
  const [urls, setUrls] = useState<string[]>([]);
  useEffect(() => {
    let made: string[] = [];
    let alive = true;
    void framesOfRoom(roomId).then((frames) => {
      if (!alive) return;
      made = frames.slice(-12).map((f) => URL.createObjectURL(f.blob));
      setUrls(made);
    });
    return () => {
      alive = false;
      made.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [roomId, version]);
  if (!urls.length) return <p className="small muted">No reference frames on this device for this room.</p>;
  return (
    <div className="frames" aria-label="Reference frames from the walk-through">
      {urls.map((u, i) => <img key={u} src={u} alt={`Walk-through frame ${i + 1}`} loading="lazy" />)}
    </div>
  );
}

/** Deletes a room and what only makes sense with it. Storage and items are kept unplaced. */
export function removeRoomChanges(roomId: ID): Change[] {
  const d = getData();
  const changes: Change[] = [{ type: 'room', id: roomId, remove: true }];
  for (const c of Object.values(d.connection)) if (!c.deletedAt && (c.a.roomId === roomId || c.b?.roomId === roomId)) changes.push({ type: 'connection', id: c.id, remove: true });
  for (const s of Object.values(d.segment)) if (!s.deletedAt && s.roomId === roomId) changes.push({ type: 'segment', id: s.id, remove: true });
  const locs = Object.values(d.location).filter((l) => !l.deletedAt && l.roomId === roomId);
  for (const o of Object.values(d.storageObject)) if (!o.deletedAt && o.roomId === roomId) changes.push({ type: 'storageObject', id: o.id, remove: true });
  for (const l of locs) changes.push({ type: 'location', id: l.id, remove: true });
  const gone = new Set(locs.map((l) => l.id));
  for (const i of Object.values(d.item)) if (!i.deletedAt && i.locationId && gone.has(i.locationId)) changes.push({ type: 'item', id: i.id, patch: { locationId: null } });
  return changes;
}

/** Merges `fromId` into `intoId`: footage and doorways move over, then the duplicate is removed. */
function mergeRooms(fromId: ID, intoId: ID): void {
  const d = getData();
  const changes: Change[] = [];
  for (const s of Object.values(d.segment)) if (!s.deletedAt && s.roomId === fromId) changes.push({ type: 'segment', id: s.id, patch: { roomId: intoId } });
  for (const c of Object.values(d.connection)) {
    if (c.deletedAt) continue;
    const aHit = c.a.roomId === fromId;
    const bHit = c.b?.roomId === fromId;
    if (!aHit && !bHit) continue;
    const a = aHit ? { ...c.a, roomId: intoId, wallId: null } : c.a;
    const b = bHit && c.b ? { ...c.b, roomId: intoId, wallId: null } : c.b;
    // A doorway between the two merged rooms no longer exists.
    if (b && a.roomId === b.roomId) changes.push({ type: 'connection', id: c.id, remove: true });
    else changes.push({ type: 'connection', id: c.id, patch: { a, b, confirmed: false } });
  }
  for (const t of ['storageObject', 'location'] as const) {
    for (const e of Object.values(d[t])) if (!e.deletedAt && e.roomId === fromId) changes.push({ type: t, id: e.id, patch: { roomId: intoId } });
  }
  changes.push({ type: 'room', id: fromId, remove: true });
  commit(changes, { undo: 'Merge rooms' });
}

export function RoomsStep({ model }: { model: Model }) {
  const { house, rooms, segments } = model;
  const { houseId } = currentIds();
  const [removing, setRemoving] = useState<Room | null>(null);
  const [merging, setMerging] = useState<Room | null>(null);

  const addLevel = () => {
    const name = `Floor ${house!.levels.length + 1}`;
    commit([{ type: 'house', id: houseId, patch: { levels: [...house!.levels, { id: uid(), name, index: house!.levels.length }] } }], { undo: 'Add floor' });
  };

  if (!rooms.length) {
    return <div className="callout">No rooms yet. Record the walk-through first — rooms are created as you mark them.</div>;
  }

  return (
    <div className="stack lg">
      <p className="muted">
        Check each room from the walk-through. Give it the name you actually use, confirm it, and merge or remove anything that was marked by mistake. A missed room can be recorded from the Walk-through step.
      </p>
      {rooms.map((r) => (
        <RoomCard
          key={r.id} room={r} levels={house!.levels}
          coverage={coverageOf(segments.filter((s) => s.roomId === r.id))}
          onRemove={() => setRemoving(r)} onMerge={rooms.length > 1 ? () => setMerging(r) : undefined}
        />
      ))}
      <div className="row">
        <button className="btn sm" onClick={addLevel}><Icon name="layers" size={16} /> Add another floor</button>
        {house!.levels.length > 1 && <span className="small muted">Choose each room’s floor on its card. Rooms on different floors are joined by “Stairs” in the Doorways step.</span>}
      </div>

      {removing && (
        <Confirm
          title={`Remove ${removing.name}?`} confirmLabel="Remove room" danger onClose={() => setRemoving(null)}
          onConfirm={() => {
            const mediaIds = segments.filter((s) => s.roomId === removing.id && s.source === 'live').map((s) => s.mediaId);
            commit(removeRoomChanges(removing.id), { undo: `Remove ${removing.name}` });
            mediaIds.forEach((m) => void deleteMedia(m));
          }}
        >
          <p>The room, its video and its doorways will be removed. Other rooms are not affected. You can undo this, but the video for this room is deleted from this device.</p>
        </Confirm>
      )}
      {merging && (
        <MergeDialog room={merging} others={rooms.filter((r) => r.id !== merging.id)} onClose={() => setMerging(null)} />
      )}
    </div>
  );
}

function RoomCard({
  room, levels, coverage, onRemove, onMerge,
}: {
  room: Room;
  levels: { id: ID; name: string }[];
  coverage: ReturnType<typeof coverageOf>;
  onRemove: () => void;
  onMerge?: () => void;
}) {
  const [name, setName] = useState(room.name);
  useEffect(() => setName(room.name), [room.name]);
  const saveName = () => {
    const n = name.trim();
    if (n && (n !== room.name || !room.nameConfirmed)) commit([{ type: 'room', id: room.id, patch: { name: n, nameConfirmed: true } }], { undo: 'Rename room' });
    else setName(room.name);
  };
  const ok = room.confirmed && room.nameConfirmed;
  return (
    <section className={`card stack${ok ? '' : ' raised'}`} aria-label={room.name}>
      <div className="row between">
        <div className="row grow">
          <label className="sr-only" htmlFor={`name-${room.id}`}>Room name</label>
          <input
            id={`name-${room.id}`} className="input grow" value={name} style={{ fontFamily: 'var(--serif)', fontSize: '1.15rem', fontWeight: 600, maxWidth: 320 }}
            onChange={(e) => setName(e.target.value)} onBlur={saveName} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          />
          {!room.nameConfirmed && (
            <button className="btn sm" onClick={() => commit([{ type: 'room', id: room.id, patch: { nameConfirmed: true } }])}>Keep “{room.name}”</button>
          )}
        </div>
        {ok ? <span className="badge ok"><Icon name="check" size={14} /> Confirmed</span> : <span className="badge warn">{room.nameConfirmed ? 'Not confirmed' : 'Temporary name'}</span>}
      </div>
      <RoomFrames roomId={room.id} version={room.scanVersion} />
      <p className="small muted" style={{ margin: 0 }}>
        {COVERAGE_LABEL[coverage.coverage]} · {Math.round(coverage.seconds)} s of video. {coverage.warnings.join(' ')}
      </p>
      <div className="row">
        {levels.length > 1 && (
          <select className="input" style={{ width: 'auto' }} value={room.levelId} aria-label="Floor" onChange={(e) => commit([{ type: 'room', id: room.id, patch: { levelId: e.target.value } }], { undo: 'Change floor' })}>
            {levels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        )}
        <button
          className={`btn ${room.confirmed ? '' : 'primary'}`} aria-pressed={room.confirmed}
          onClick={() => commit([{ type: 'room', id: room.id, patch: { confirmed: !room.confirmed } }])}
        >
          <Icon name="check" size={18} /> {room.confirmed ? 'Confirmed' : 'Yes, this is one room'}
        </button>
        {onMerge && <button className="btn sm ghost" onClick={onMerge}>Same as another room…</button>}
        <button className="btn sm ghost danger" onClick={onRemove}><Icon name="trash" size={16} /> Remove</button>
      </div>
    </section>
  );
}

function MergeDialog({ room, others, onClose }: { room: Room; others: Room[]; onClose: () => void }) {
  const [into, setInto] = useState(others[0]?.id ?? '');
  return (
    <Confirm title={`Merge ${room.name} into another room`} confirmLabel="Merge" onClose={onClose} onConfirm={() => into && mergeRooms(room.id, into)}>
      <p>Use this when the same room was marked twice. Its video and doorways move to the room you choose, and “{room.name}” is removed. Doorways that moved will need their wall chosen again.</p>
      <div className="field">
        <label htmlFor="merge-into">Merge into</label>
        <select id="merge-into" className="input" value={into} onChange={(e) => setInto(e.target.value)}>
          {others.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
      </div>
    </Confirm>
  );
}
