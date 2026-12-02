import { useEffect, useState } from 'react';
import type { ID, Location, Provenance, Relation, Room, StorageKind, StorageObject, UnitSystem } from '../../domain/types';
import { displayName, makeLocation, makeStorage, STORAGE_TEMPLATES } from '../../domain/factory';
import { roomBounds } from '../../domain/geometry';
import { formatInput, parseLength } from '../../domain/units';
import { commit, currentIds, getData, type Change } from '../../data/store';
import { Icon, useUnit } from '../../ui/common';

export const PROVENANCE_LABEL: Record<Provenance, string> = { captured: 'Found in a photo', manual: 'Added by hand', planned: 'Planned' };

/** Small length field for object sizes. */
export function LengthField({ label, mm, system, onChange }: { label: string; mm: number | null; system: UnitSystem; onChange: (mm: number | null) => void }) {
  const unit = useUnit(system);
  const [text, setText] = useState(formatInput(mm, unit));
  useEffect(() => setText(formatInput(mm, unit)), [mm, unit]);
  const save = () => {
    const v = text.trim() ? parseLength(text, unit) : null;
    if (text.trim() && (v === null || v <= 0)) setText(formatInput(mm, unit));
    else if (v !== mm) onChange(v);
  };
  return (
    <label className="field" style={{ margin: 0 }}>
      <span className="label">{label} ({unit})</span>
      <input className="input" inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} onBlur={save} onFocus={(e) => e.target.select()} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} aria-invalid={mm === null} />
    </label>
  );
}

export function addStorage(room: Room, kind: StorageKind, provenance: Provenance): ID {
  const { houseId, userId } = currentIds();
  const same = Object.values(getData().storageObject).filter((o) => !o.deletedAt && o.roomId === room.id);
  const b = roomBounds(room);
  const n = same.length;
  const pos = { x: Math.min(b.maxX - 300, b.minX + 500 + (n % 4) * 700), y: Math.min(b.maxY - 300, b.minY + 500 + Math.floor(n / 4) * 700) };
  const { object, locations } = makeStorage(houseId, userId, room.id, kind, provenance, same.filter((o) => o.kind === kind).length + 1, pos);
  commit([{ put: object }, ...locations.map((l) => ({ put: l }))], { undo: `Add ${object.defaultName}` });
  return object.id;
}

export function addFloorZone(room: Room): ID {
  const { houseId, userId } = currentIds();
  const b = roomBounds(room);
  const n = Object.values(getData().location).filter((l) => !l.deletedAt && l.roomId === room.id && l.kind === 'floor_zone').length;
  const zone = makeLocation(houseId, userId, room.id, null, 'floor_zone', 'at', n ? `Floor zone ${n + 1}` : 'Floor zone', n, 'manual', {
    x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2, w: 900, d: 900,
  });
  commit([{ put: zone }], { undo: 'Add floor zone' });
  return zone.id;
}

/** Removing a place never deletes inventory: its items become "No location". */
export function removeLocationChanges(ids: ID[]): Change[] {
  const gone = new Set(ids);
  const changes: Change[] = ids.map((id) => ({ type: 'location' as const, id, remove: true as const }));
  for (const i of Object.values(getData().item)) if (!i.deletedAt && i.locationId && gone.has(i.locationId)) changes.push({ type: 'item', id: i.id, patch: { locationId: null } });
  return changes;
}

export function removeObjectChanges(objectId: ID): Change[] {
  const locs = Object.values(getData().location).filter((l) => !l.deletedAt && l.objectId === objectId).map((l) => l.id);
  // Whatever stood on it now stands on the floor.
  const orphans = Object.values(getData().storageObject).filter((o) => !o.deletedAt && o.onTopOf === objectId);
  return [
    { type: 'storageObject', id: objectId, remove: true },
    ...orphans.map((o) => ({ type: 'storageObject' as const, id: o.id, patch: { onTopOf: null } })),
    ...removeLocationChanges(locs),
  ];
}

/** Moving a piece carries everything standing on it. */
export function moveStackChanges(id: ID, x: number, y: number): Change[] {
  const all = Object.values(getData().storageObject).filter((o) => !o.deletedAt);
  const out: Change[] = [{ type: 'storageObject', id, patch: { x, y } }];
  const seen = new Set<ID>([id]);
  const carry = (baseId: ID) => {
    for (const o of all) {
      if (o.onTopOf !== baseId || seen.has(o.id)) continue;
      seen.add(o.id);
      out.push({ type: 'storageObject', id: o.id, patch: { x, y } });
      carry(o.id);
    }
  };
  carry(id);
  return out;
}

/** Ids of a piece and everything stacked on it, directly or indirectly. */
function stackAbove(id: ID): Set<ID> {
  const all = Object.values(getData().storageObject).filter((o) => !o.deletedAt);
  const out = new Set<ID>([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const o of all) if (o.onTopOf && out.has(o.onTopOf) && !out.has(o.id)) { out.add(o.id); grew = true; }
  }
  return out;
}

function NameInput({ value, placeholder, label, onSave }: { value: string | null; placeholder: string; label: string; onSave: (v: string | null) => void }) {
  const [text, setText] = useState(value ?? '');
  useEffect(() => setText(value ?? ''), [value]);
  return (
    <input
      className="input" aria-label={label} value={text} placeholder={placeholder} onChange={(e) => setText(e.target.value)}
      onBlur={() => (text.trim() || null) !== value && onSave(text.trim() || null)} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    />
  );
}

export function LocationRow({ loc, count, canDelete }: { loc: Location; count: number; canDelete: boolean }) {
  return (
    <div className="row nowrap">
      {loc.objectId ? (
        <select
          className="input" style={{ width: 'auto', minHeight: 40 }} aria-label="Items are kept inside or on it" value={loc.relation}
          onChange={(e) => commit([{ type: 'location', id: loc.id, patch: { relation: e.target.value as Relation, kind: e.target.value === 'inside' ? 'compartment' : 'surface' } }], { undo: 'Edit place' })}
        >
          <option value="inside">Inside</option>
          <option value="on">On</option>
        </select>
      ) : <span className="rel">AT</span>}
      <div className="grow">
        <NameInput value={loc.name} placeholder={loc.defaultName} label={`Name for ${loc.defaultName}`} onSave={(name) => commit([{ type: 'location', id: loc.id, patch: { name } }], { undo: 'Rename place' })} />
      </div>
      <span className="small muted" style={{ whiteSpace: 'nowrap' }}>{count} item{count === 1 ? '' : 's'}</span>
      {canDelete && (
        <button className="btn ghost icon sm danger" aria-label={`Remove ${displayName(loc)}`} onClick={() => commit(removeLocationChanges([loc.id]), { undo: 'Remove place' })}>
          <Icon name="trash" size={16} />
        </button>
      )}
    </div>
  );
}

export function ObjectEditor({ object, system, onDeleted }: { object: StorageObject; system: UnitSystem; onDeleted?: () => void }) {
  const { houseId, userId } = currentIds();
  const all = getData();
  const locations = Object.values(all.location).filter((l) => !l.deletedAt && l.objectId === object.id).sort((a, b) => a.index - b.index);
  const items = Object.values(all.item).filter((i) => !i.deletedAt);
  const patch = (p: Partial<StorageObject>, label = 'Edit storage') => commit([{ type: 'storageObject', id: object.id, patch: p }], { undo: label });
  const setSize = (k: 'w' | 'd' | 'h', v: number | null) => {
    const size = { ...object.size, [k]: v };
    patch({ size, sizeVerified: object.provenance !== 'planned' && size.w !== null && size.d !== null && size.h !== null });
  };
  const addLoc = (relation: Relation) => {
    const n = locations.filter((l) => l.relation === relation).length + 1;
    const l = makeLocation(houseId, userId, object.roomId, object.id, relation === 'inside' ? 'compartment' : 'surface', relation, relation === 'inside' ? `Compartment ${n}` : `Surface ${n}`, locations.length, object.provenance);
    commit([{ put: l }], { undo: 'Add place' });
  };
  const label = STORAGE_TEMPLATES.find((t) => t.kind === object.kind)?.label ?? 'Storage';
  return (
    <div className="stack">
      <div className="row">
        <div className="grow"><NameInput value={object.name} placeholder={`${object.defaultName} — optional name`} label="Name" onSave={(name) => patch({ name }, 'Rename storage')} /></div>
        <span className={`badge ${object.provenance === 'planned' ? 'plan' : 'ok'}`}>{PROVENANCE_LABEL[object.provenance]}</span>
      </div>
      <div className="grid-2" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
        <LengthField label="Width" mm={object.size.w} system={system} onChange={(v) => setSize('w', v)} />
        <LengthField label="Depth" mm={object.size.d} system={system} onChange={(v) => setSize('d', v)} />
        <LengthField label="Height" mm={object.size.h} system={system} onChange={(v) => setSize('h', v)} />
      </div>
      {object.provenance === 'planned' ? (
        <div className="row">
          <span className="small muted grow">Planned: a placeholder with typical {label.toLowerCase()} dimensions, shown dashed. It is not a real, measured object.</span>
          <button className="btn sm" onClick={() => patch({ provenance: 'manual', size: { w: null, d: null, h: null }, sizeVerified: false }, 'Mark as real')}>It exists now — measure it</button>
        </div>
      ) : (
        <p className="small muted" style={{ margin: 0 }}>
          {object.sizeVerified
            ? `Measured: width along the front, depth front to back, height from the floor.`
            : `These sizes were estimated from the photo. Measure the ${label.toLowerCase()} and type the real numbers when you want it exact.`}
        </p>
      )}
      <div className="row">
        <button className="btn sm" onClick={() => patch({ rot: ((object.rot + 90) % 360) as StorageObject['rot'] }, 'Rotate')}>Rotate 90°</button>
        <label className="row small nowrap">
          Stands on
          <select
            className="input" style={{ width: 'auto', minHeight: 36 }} value={object.onTopOf ?? ''}
            onChange={(e) => {
              const below = Object.values(all.storageObject).find((o) => o.id === e.target.value);
              commit(
                below ? [{ type: 'storageObject', id: object.id, patch: { onTopOf: below.id } }, ...moveStackChanges(object.id, below.x, below.y)] : [{ type: 'storageObject', id: object.id, patch: { onTopOf: null } }],
                { undo: 'Change what it stands on' },
              );
            }}
          >
            <option value="">the floor</option>
            {Object.values(all.storageObject)
              .filter((o) => !o.deletedAt && o.roomId === object.roomId && !stackAbove(object.id).has(o.id))
              .map((o) => <option key={o.id} value={o.id}>{displayName(o)}</option>)}
          </select>
        </label>
      </div>
      <div className="stack">
        <span className="label">Places in or on it</span>
        {locations.map((l) => <LocationRow key={l.id} loc={l} count={items.filter((i) => i.locationId === l.id).length} canDelete={locations.length > 1} />)}
        <div className="row">
          <button className="btn sm" onClick={() => addLoc('inside')}><Icon name="plus" size={16} /> Compartment (inside)</button>
          <button className="btn sm" onClick={() => addLoc('on')}><Icon name="plus" size={16} /> Surface (on)</button>
        </div>
      </div>
      <label className="field" style={{ margin: 0 }}>
        <span className="label">Notes</span>
        <NameInput value={object.notes || null} placeholder="Optional" label="Notes" onSave={(v) => patch({ notes: v ?? '' })} />
      </label>
      <div>
        <button className="btn sm ghost danger" onClick={() => { commit(removeObjectChanges(object.id), { undo: `Remove ${displayName(object)}` }); onDeleted?.(); }}>
          <Icon name="trash" size={16} /> Remove {displayName(object)}
        </button>
      </div>
    </div>
  );
}
