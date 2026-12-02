import { useMemo, useState } from 'react';
import type { ID, Room, StorageKind } from '../../domain/types';
import { layoutHouse } from '../../domain/geometry';
import { displayName, STORAGE_TEMPLATES } from '../../domain/factory';
import { commit, currentIds } from '../../data/store';
import type { Model } from '../../data/hooks';
import { Floorplan } from '../../ui/Floorplan';
import { Icon, UnitToggle } from '../../ui/common';
import { addFloorZone, addStorage, LocationRow, moveStackChanges, ObjectEditor } from '../storage/ObjectEditor';
import { FindStorage } from '../storage/FindStorage';

/** Add / place / measure storage in one room. Shared by setup and the planner. */
export function RoomStorage({ model, room, planned }: { model: Model; room: Room; planned?: boolean }) {
  const { house, objects, locations, items } = model;
  const [open, setOpen] = useState<ID | null>(null);
  const [finding, setFinding] = useState(false);
  const single = useMemo(() => layoutHouse([room], []), [room]);
  const mine = objects.filter((o) => o.roomId === room.id);
  const zones = locations.filter((l) => l.roomId === room.id && !l.objectId);

  return (
    <div className="stack">
      <div className="card" style={{ height: 280, padding: 0, overflow: 'hidden' }}>
        <Floorplan
          rooms={[room]} connections={model.connections} layout={single} system={house!.units} objects={mine} locations={zones}
          selectedObjectId={open} editable onSelectObject={setOpen}
          onMoveObject={(id, x, y) => commit(moveStackChanges(id, x, y), { undo: 'Move storage' })}
          label={`${room.name} from above. Drag storage to where it stands.`}
        />
      </div>
      <p className="small muted" style={{ margin: 0 }}>Drag a piece to roughly where it stands (arrow keys also work). Position is for finding things, so it does not need to be exact.</p>

      <div className="row">
        <button className="btn primary" onClick={() => setFinding(true)}><Icon name="search" /> Find storage in a photo</button>
        <span className="small muted">{planned ? "or add a planned piece:" : "or add a piece by hand:"}</span>
      </div>
      {finding && <FindStorage room={room} onClose={() => setFinding(false)} onAdded={setOpen} />}
      <div className="row" role="group" aria-label={planned ? 'Add planned storage' : 'Add storage'}>
        {STORAGE_TEMPLATES.map((t) => (
          <button key={t.kind} className="btn sm" onClick={() => setOpen(addStorage(room, t.kind as StorageKind, planned ? 'planned' : 'manual'))}>
            <Icon name="plus" size={14} /> {t.label}
          </button>
        ))}
        <button className="btn sm" onClick={() => addFloorZone(room)}><Icon name="plus" size={14} /> Floor zone</button>
      </div>

      {mine.map((o) => {
        const missing = o.provenance !== 'planned' && (o.size.w === null || o.size.d === null || o.size.h === null);
        const isOpen = open === o.id;
        return (
          <div key={o.id} className={`card tight${isOpen ? ' raised selected' : ''}`}>
            <button className="row between" style={{ width: '100%', background: 'none', border: 0, padding: 0, cursor: 'pointer', textAlign: 'left', minHeight: 36 }} aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : o.id)}>
              <strong>{displayName(o)}</strong>
              {o.onTopOf && <span className="small muted" style={{ marginLeft: 'auto', marginRight: 8 }}>on {displayName(mine.find((x) => x.id === o.onTopOf) ?? o)}</span>}
              {o.provenance === 'planned' ? <span className="badge plan">Planned</span> : missing ? <span className="badge warn">Needs measurements</span> : !o.sizeVerified ? <span className="badge">Size estimated</span> : <span className="badge ok"><Icon name="check" size={14} /> Measured</span>}
            </button>
            {isOpen && <div style={{ marginTop: '0.8rem' }}><ObjectEditor object={o} system={house!.units} onDeleted={() => setOpen(null)} /></div>}
          </div>
        );
      })}
      {zones.length > 0 && (
        <div className="card tight stack">
          <span className="label">Floor zones and other places in {room.name}</span>
          {zones.map((z) => <LocationRow key={z.id} loc={z} count={items.filter((i) => i.locationId === z.id).length} canDelete />)}
        </div>
      )}
    </div>
  );
}

export function StorageStep({ model }: { model: Model }) {
  const { house, rooms, objects, issues } = model;
  const { houseId } = currentIds();
  const [roomId, setRoomId] = useState<ID | null>(rooms[0]?.id ?? null);
  const room = rooms.find((r) => r.id === roomId) ?? rooms[0];
  if (!room) return <div className="callout">Record the walk-through first.</div>;
  const todo = (id: ID) => issues.filter((i) => i.step === 'storage' && i.roomId === id).length;

  return (
    <div className="stack lg">
      <div className="row between">
        <p className="muted grow" style={{ margin: 0 }}>
          Add only the furniture that holds things — desks, drawers, cupboards, shelves — and measure each piece. Leave out what sits in or on them: laptops, pens, boxes and the rest are items you add afterwards.
        </p>
        <UnitToggle system={house!.units} />
      </div>
      <div className="row" role="tablist" aria-label="Rooms">
        {rooms.map((r) => (
          <button key={r.id} role="tab" aria-selected={r.id === room.id} className="btn sm" aria-pressed={r.id === room.id} onClick={() => setRoomId(r.id)}>
            {r.name} <span className="small muted">{objects.filter((o) => o.roomId === r.id).length}</span>
            {todo(r.id) > 0 && <span className="badge warn">{todo(r.id)}</span>}
          </button>
        ))}
      </div>
      <RoomStorage key={room.id} model={model} room={room} />
      <section className="card stack">
        <h3>Ready to start with this storage?</h3>
        <label className="row nowrap">
          <input
            type="checkbox" style={{ width: 22, height: 22 }} checked={house!.setup.storageConfirmed}
            onChange={(e) => commit([{ type: 'house', id: houseId, patch: { setup: { ...house!.setup, storageConfirmed: e.target.checked } } }])}
          />
          <span>
            Yes — {objects.length ? `these ${objects.length} pieces are what I want to track first` : 'I will add storage later; start with none'}.
          </span>
        </label>
      </section>
    </div>
  );
}
