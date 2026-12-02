import { useEffect, useMemo, useRef, useState } from 'react';
import type { ID, Room, StorageKind } from '../../domain/types';
import { STORAGE_TEMPLATES, makeStorage, templateFor } from '../../domain/factory';
import { DIRS, wallStart } from '../../domain/geometry';
import { placeFromPhoto, placeInRow, shotFromDoor } from '../../domain/placement';
import { UNSURE_BELOW, leftToRight, type Box, type StorageCandidate } from '../../domain/storageDetect';
import { framesOfRoom } from '../../data/db';
import { commit, currentIds, getData, notify, type Change } from '../../data/store';
import { detectorSupported, onDeviceStorageDetector, type DetectProgress } from '../../capture/storageDetector';
import { Icon, Sheet } from '../../ui/common';

const COLORS = ['#b9502b', '#2f6f8f', '#4d7355', '#8a5a9e', '#a8690a', '#3f6f6a', '#9a3f5a', '#55606e'];

/**
 * "Find storage in a photo": the detector proposes the furniture that holds
 * things; the user corrects the proposal on the photo and confirms. Laptops,
 * monitors, bags and the rest of the room's contents are never turned into
 * model objects — they are items, added to a piece afterwards.
 */
export function FindStorage({
  room, onClose, onAdded, initial, doorId, pitchDown,
}: {
  /** How far the phone was tilted down when the photo was taken, if known. */
  pitchDown?: number;
  room: Room;
  onClose: () => void;
  onAdded?: (firstId: ID) => void;
  /** A photo already taken (the door photo): detection starts straight away. */
  initial?: { url: string; blob: Blob };
  /** The doorway the photo was taken from, which lets pieces be placed along the right walls. */
  doorId?: ID | null;
}) {
  const detector = onDeviceStorageDetector;
  const [frames, setFrames] = useState<{ url: string; blob: Blob }[]>([]);
  const [photo, setPhoto] = useState<{ url: string; blob: Blob } | null>(null);
  const [progress, setProgress] = useState<DetectProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [found, setFound] = useState<StorageCandidate[] | null>(null);
  const [drawing, setDrawing] = useState(false);
  const [draft, setDraft] = useState<Box | null>(null);
  const imgWrap = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const supported = useMemo(detectorSupported, []);
  const started = useRef(false);
  useEffect(() => {
    if (initial && !started.current) {
      started.current = true;
      void run(initial);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let made: string[] = [];
    void framesOfRoom(room.id).then((fs) => {
      const list = fs.slice(-8).map((f) => ({ url: URL.createObjectURL(f.blob), blob: f.blob }));
      made = list.map((l) => l.url);
      setFrames(list);
    });
    return () => made.forEach((u) => URL.revokeObjectURL(u));
  }, [room.id]);

  const run = async (p: { url: string; blob: Blob }) => {
    setPhoto(p);
    setFound(null);
    setError(null);
    if (!supported) {
      // No detector here: go straight to marking pieces by hand.
      setFound([]);
      setDrawing(true);
      return;
    }
    setProgress({ stage: 'load' });
    try {
      setFound(leftToRight(await detector.detect(p.blob, setProgress)));
    } catch (e) {
      console.warn('storage detection failed', e);
      setError('The storage finder could not run on this device (it may be out of memory or offline). You can still mark each piece on the photo yourself.');
      setFound([]);
      setDrawing(true);
    } finally {
      setProgress(null);
    }
  };

  const update = (id: string, patch: Partial<StorageCandidate>) => setFound((l) => l!.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  const remove = (id: string) => setFound((l) => l!.filter((c) => c.id !== id).map((c) => (c.onTopOf === id ? { ...c, onTopOf: null } : c)));

  /* ----- drawing a missed piece on the photo ----- */
  const at = (e: React.PointerEvent): { x: number; y: number } => {
    const r = imgWrap.current!.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  };
  const start = useRef<{ x: number; y: number } | null>(null);
  const onDown = (e: React.PointerEvent) => {
    if (!drawing) return;
    e.preventDefault();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    start.current = at(e);
    setDraft({ x0: start.current.x, y0: start.current.y, x1: start.current.x, y1: start.current.y });
  };
  const onMove = (e: React.PointerEvent) => {
    if (!start.current) return;
    const p = at(e);
    setDraft({ x0: Math.min(start.current.x, p.x), y0: Math.min(start.current.y, p.y), x1: Math.max(start.current.x, p.x), y1: Math.max(start.current.y, p.y) });
  };
  const onUp = () => {
    if (!start.current || !draft) return;
    start.current = null;
    if (draft.x1 - draft.x0 > 0.04 && draft.y1 - draft.y0 > 0.04) {
      setFound((l) => [...(l ?? []), { id: `m${Date.now()}`, kind: 'cabinet', label: 'marked by you', score: 1, box: draft, onTopOf: null, manual: true }]);
      setDrawing(false);
    }
    setDraft(null);
  };

  const add = async () => {
    if (!found?.length) return;
    const { houseId, userId } = currentIds();
    const existing = Object.values(getData().storageObject).filter((o) => !o.deletedAt && o.roomId === room.id);
    const pieces = found.map((c) => ({ id: c.id, kind: c.kind, box: c.box, onTopOf: c.onTopOf }));

    // With a door photo, work out where each piece stands. Otherwise line them up along a wall.
    const conn = doorId ? getData().connection[doorId] : null;
    const end = conn ? (conn.a.roomId === room.id ? conn.a : conn.b?.roomId === room.id ? conn.b : null) : null;
    const ws = end?.wallId ? wallStart(room, end.wallId) : null;
    let placed;
    if (conn && end && ws && photo) {
      const bitmap = await createImageBitmap(photo.blob);
      const along = (end.offset.mm ?? 0) + (conn.width.mm ?? 800) / 2;
      const centre = { x: ws.start.x + DIRS[ws.dir].x * along, y: ws.start.y + DIRS[ws.dir].y * along };
      placed = placeFromPhoto(room, shotFromDoor(room, centre, bitmap.width, bitmap.height, pitchDown ?? 0), pieces);
      bitmap.close?.();
    } else {
      placed = placeInRow(room, pieces);
    }

    const idOf = new Map<string, ID>();
    const changes: Change[] = [];
    // Bases first, so a stacked piece can refer to its base.
    const ordered = [...found].sort((a, c) => Number(!!a.onTopOf) - Number(!!c.onTopOf));
    const counts = new Map<StorageKind, number>();
    for (const c of ordered) {
      const n = (counts.get(c.kind) ?? existing.filter((o) => o.kind === c.kind).length) + 1;
      counts.set(c.kind, n);
      const p = placed.get(c.id);
      const t = templateFor(c.kind).size;
      const { object, locations } = makeStorage(houseId, userId, room.id, c.kind, 'captured', n, { x: p?.x ?? t.w / 2, y: p?.y ?? t.d / 2 });
      object.rot = p?.rot ?? 0;
      // Sizes read off a photo are estimates: shown as such until the piece is measured.
      object.size = { w: p?.w ?? t.w, d: p?.d ?? t.d, h: p?.h ?? t.h };
      object.sizeVerified = false;
      object.onTopOf = c.onTopOf ? idOf.get(c.onTopOf) ?? null : null;
      idOf.set(c.id, object.id);
      changes.push({ put: object }, ...locations.map((l) => ({ put: l })));
    }
    commit(changes, { undo: `Add ${found.length} storage piece${found.length === 1 ? '' : 's'}` });
    notify(`Added ${found.length} storage piece${found.length === 1 ? '' : 's'} to ${room.name}. Positions and sizes are estimates — drag or measure them if they look off.`, 'success');
    onAdded?.(idOf.get(ordered[0].id)!);
    onClose();
  };

  const number = (c: StorageCandidate) => (found ?? []).indexOf(c) + 1;
  /** The detector was guessing: shown dashed with a "?" so the user checks it first. */
  const unsure = (c: StorageCandidate) => !c.manual && c.score < UNSURE_BELOW;

  return (
    <Sheet
      title={`Find storage in ${room.name}`} wide onClose={onClose}
      footer={
        found ? (
          <>
            <button className="btn" onClick={() => (initial ? onClose() : (setFound(null), setPhoto(null), setDrawing(false)))}>{initial ? 'Skip' : 'Use another photo'}</button>
            <button className="btn primary" disabled={!found.length} onClick={() => void add()}>Add {found.length} piece{found.length === 1 ? '' : 's'}</button>
          </>
        ) : undefined
      }
    >
      <input ref={fileRef} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void run({ url: URL.createObjectURL(f), blob: f }); e.target.value = ''; }} />

      {!photo && (
        <div className="stack">
          <p style={{ margin: 0 }}>
            Take a photo of the room. HomeBox picks out only the furniture that holds things — desks, tables, drawers, cabinets, shelves. Everything else in the picture is ignored; you add those as items afterwards.
          </p>
          <div><button className="btn primary" onClick={() => fileRef.current?.click()}><Icon name="video" /> Take or choose a photo</button></div>
          {frames.length > 0 && (
            <>
              <span className="label">Or use a frame from the walk-through</span>
              <div className="frames">
                {frames.map((f, i) => (
                  <button key={f.url} style={{ border: 0, padding: 0, background: 'none', cursor: 'pointer', flex: 'none' }} onClick={() => void run(f)} aria-label={`Use walk-through frame ${i + 1}`}>
                    <img src={f.url} alt="" />
                  </button>
                ))}
              </div>
            </>
          )}
          <p className="small muted" style={{ margin: 0 }}>
            {supported
              ? `Runs on this device — the photo is not uploaded. The first use downloads a ${detector.downloadMb} MB model, so use Wi-Fi; after that it is kept by the browser.`
              : 'This browser cannot run the storage finder, so you will mark each piece on the photo yourself.'}
          </p>
        </div>
      )}

      {photo && (
        <div className="stack">
          <div
            ref={imgWrap} className={`photo${drawing ? ' drawing' : ''}`}
            onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
          >
            <img src={photo.url} alt={`Photo of ${room.name}`} draggable={false} />
            {(found ?? []).map((c) => (
              <div key={c.id} className={`pbox${unsure(c) ? ' unsure' : ''}`} style={{ left: `${c.box.x0 * 100}%`, top: `${c.box.y0 * 100}%`, width: `${(c.box.x1 - c.box.x0) * 100}%`, height: `${(c.box.y1 - c.box.y0) * 100}%`, borderColor: COLORS[(number(c) - 1) % COLORS.length] }}>
                <span style={{ background: COLORS[(number(c) - 1) % COLORS.length] }}>{number(c)}{unsure(c) ? '?' : ''}</span>
              </div>
            ))}
            {draft && <div className="pbox draft" style={{ left: `${draft.x0 * 100}%`, top: `${draft.y0 * 100}%`, width: `${(draft.x1 - draft.x0) * 100}%`, height: `${(draft.y1 - draft.y0) * 100}%` }} />}
            {progress && (
              <div className="photo-busy" role="status">
                <div className="spin" style={{ margin: 0 }} />
                <span>
                  {progress.stage === 'download'
                    ? `Downloading the storage finder… ${Math.round((progress.fraction ?? 0) * 100)}%`
                    : progress.stage === 'load' ? 'Getting ready…' : 'Looking for storage furniture…'}
                </span>
              </div>
            )}
          </div>

          {error && <div className="callout small" role="alert">{error}</div>}
          {drawing && <div className="callout info small" role="status">Drag a box around one piece of storage furniture in the photo.</div>}

          {found && (
            <>
              <p className="small muted" style={{ margin: 0 }}>
                {found.length
                  ? `These are suggestions. Fix the type, remove anything that is not storage, and mark any piece that was missed.${found.some(unsure) ? ' Dashed boxes marked “?” are guesses — check those first.' : ''} Nothing else in the photo is added.`
                  : !drawing ? 'No storage furniture was recognised. Mark each piece yourself.' : ''}
              </p>
              <div className="stack" role="list" aria-label="Storage found in the photo">
                {found.map((c) => (
                  <div key={c.id} className="found-row" role="listitem">
                    <span className="num" style={{ background: COLORS[(number(c) - 1) % COLORS.length] }} title={unsure(c) ? 'Not sure this is storage — check it' : undefined}>{number(c)}{unsure(c) ? '?' : ''}</span>
                    <select className="input" aria-label={`Type of piece ${number(c)}`} value={c.kind} onChange={(e) => update(c.id, { kind: e.target.value as StorageKind })}>
                      {STORAGE_TEMPLATES.map((t) => <option key={t.kind} value={t.kind}>{t.label}</option>)}
                    </select>
                    <select className="input" aria-label={`Piece ${number(c)} stands on`} value={c.onTopOf ?? ''} onChange={(e) => update(c.id, { onTopOf: e.target.value || null })}>
                      <option value="">On the floor</option>
                      {found.filter((o) => o.id !== c.id && o.onTopOf !== c.id).map((o) => <option key={o.id} value={o.id}>On top of {number(o)} ({templateFor(o.kind).label})</option>)}
                    </select>
                    <button className="btn ghost icon sm" aria-label={`Remove piece ${number(c)}`} onClick={() => remove(c.id)}><Icon name="x" size={16} /></button>
                  </div>
                ))}
              </div>
              <div>
                <button className="btn sm" aria-pressed={drawing} onClick={() => setDrawing((d) => !d)}><Icon name="plus" size={16} /> {drawing ? 'Cancel marking' : 'Mark a missed piece'}</button>
              </div>
            </>
          )}
        </div>
      )}
    </Sheet>
  );
}
