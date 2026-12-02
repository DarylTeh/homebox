import { useEffect, useState } from 'react';
import type { Connection, ID, Room } from '../../domain/types';
import { now, uid } from '../../domain/factory';
import { framesOfRoom, putFrame } from '../../data/db';
import { commit, currentIds } from '../../data/store';
import type { Model } from '../../data/hooks';
import { Icon } from '../../ui/common';
import { FindStorage } from '../storage/FindStorage';
import { DoorPhoto, photoFromFile, requestTiltPermission, type RoomPhoto } from './DoorPhoto';

function Thumbs({ roomId, version }: { roomId: ID; version: number }) {
  const [urls, setUrls] = useState<string[]>([]);
  useEffect(() => {
    let made: string[] = [];
    let alive = true;
    void framesOfRoom(roomId).then((fs) => {
      if (!alive) return;
      made = fs.filter((f) => f.segmentId === 'photo').slice(-4).map((f) => URL.createObjectURL(f.blob));
      setUrls(made);
    });
    return () => {
      alive = false;
      made.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [roomId, version]);
  if (!urls.length) return null;
  return <div className="frames">{urls.map((u) => <img key={u} src={u} alt="Photo of the room" />)}</div>;
}

/**
 * One photo per room, taken from a doorway. Each photo goes straight to the
 * storage finder, which places what it finds along the walls of that room.
 */
export function PhotoStep({ model }: { model: Model }) {
  const { rooms, connections, objects } = model;
  const { houseId } = currentIds();
  const [door, setDoor] = useState<Record<ID, ID>>({});
  const [shooting, setShooting] = useState<Room | null>(null);
  const [finding, setFinding] = useState<{ room: Room; photo: RoomPhoto; doorId: ID | null } | null>(null);

  const doorsOf = (r: Room): Connection[] => connections.filter((c) => c.kind !== 'stairs' && (c.a.roomId === r.id || c.b?.roomId === r.id));
  const otherSide = (r: Room, c: Connection): string => {
    const id = c.a.roomId === r.id ? c.b?.roomId : c.a.roomId;
    return id ? rooms.find((x) => x.id === id)?.name ?? 'the next room' : 'outside';
  };
  const chosenDoor = (r: Room): Connection | null => doorsOf(r).find((c) => c.id === door[r.id]) ?? doorsOf(r)[0] ?? null;

  const savePhoto = async (room: Room, photo: RoomPhoto) => {
    const id = uid();
    const d = chosenDoor(room);
    await putFrame({ id, houseId, sessionId: 'photo', segmentId: 'photo', roomId: room.id, tMs: Date.now(), blob: photo.blob, brightness: 0, sharpness: 0 });
    commit([{ type: 'room', id: room.id, patch: { photos: [...(room.photos ?? []), { id, connectionId: d?.id ?? null, takenAt: now(), pitchDown: photo.pitchDown }], noPhoto: false } }]);
    setShooting(null);
    setFinding({ room, photo, doorId: d?.id ?? null });
  };

  if (!rooms.length) return <div className="callout">Draw the rooms first, in the Floor plan step.</div>;
  const todo = rooms.filter((r) => !r.photos?.length && !r.noPhoto).length;

  return (
    <div className="stack lg">
      <p className="muted" style={{ margin: 0 }}>
        Go to each room, stand in its doorway and take one photo of the whole room. HomeBox finds the furniture that holds things — cupboards, shelves, drawers, tables — and puts it along the right walls. Everything else in the picture is ignored.
      </p>
      {rooms.map((r) => {
        const ds = doorsOf(r);
        const d = chosenDoor(r);
        const count = objects.filter((o) => o.roomId === r.id).length;
        const done = !!r.photos?.length;
        return (
          <section key={r.id} className={`card stack${done || r.noPhoto ? '' : ' raised'}`} aria-label={r.name}>
            <div className="row between">
              <h3 style={{ margin: 0 }}>{r.name}</h3>
              {done ? <span className="badge ok"><Icon name="check" size={14} /> {count} storage piece{count === 1 ? '' : 's'}</span> : r.noPhoto ? <span className="badge">Nothing to store</span> : <span className="badge warn">Photo needed</span>}
            </div>
            <Thumbs roomId={r.id} version={r.photos?.length ?? 0} />
            {ds.length > 1 && (
              <label className="row small nowrap">
                Stand at
                <select className="input" style={{ width: 'auto', minHeight: 36 }} value={d?.id ?? ''} onChange={(e) => setDoor({ ...door, [r.id]: e.target.value })}>
                  {ds.map((c) => <option key={c.id} value={c.id}>the door from {otherSide(r, c)}</option>)}
                </select>
              </label>
            )}
            {ds.length === 0 && <p className="small muted" style={{ margin: 0 }}>This room has no door on the plan yet, so storage will be lined up along one wall instead of placed. Add its door in the Floor plan step for better placement.</p>}
            <div className="row">
              <button className={`btn ${done ? '' : 'primary'}`} onClick={() => { void requestTiltPermission(); setShooting(r); }}>
                <Icon name="video" /> {done ? 'Take another photo' : 'Take the photo'}
              </button>
              <label className="btn" style={{ cursor: 'pointer' }}>
                <Icon name="upload" /> Choose a photo
                <input type="file" accept="image/*" hidden onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) await savePhoto(r, await photoFromFile(f)); }} />
              </label>
              {!done && (
                <button className="btn ghost sm" aria-pressed={!!r.noPhoto} onClick={() => commit([{ type: 'room', id: r.id, patch: { noPhoto: !r.noPhoto } }])}>
                  {r.noPhoto ? 'I will photograph it after all' : 'Nothing to store in this room'}
                </button>
              )}
            </div>
          </section>
        );
      })}
      {todo === 0 && <div className="callout ok">Every room is covered. Next, check the storage that was found.</div>}

      {shooting && (
        <DoorPhoto
          roomName={shooting.name}
          standAt={chosenDoor(shooting) ? `Stand in the doorway from ${otherSide(shooting, chosenDoor(shooting)!)}, facing into the room.` : 'Stand in the doorway, facing into the room.'}
          onPhoto={(p) => void savePhoto(shooting, p)} onClose={() => setShooting(null)}
        />
      )}
      {finding && <FindStorage room={finding.room} initial={finding.photo} doorId={finding.doorId} pitchDown={finding.photo.pitchDown} onClose={() => setFinding(null)} />}
    </div>
  );
}
