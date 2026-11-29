import { useEffect, useRef, useState } from 'react';
import type { ID, Item } from '../../domain/types';
import { placeOf, type SearchIndex } from '../../domain/search';
import { displayName } from '../../domain/factory';
import { formatQty } from '../../domain/quickAdd';
import { useList } from '../../data/hooks';
import { detectSupport, explainCameraError } from '../../capture/support';
import { closeStream } from '../../capture/recorder';
import { Icon, Sheet } from '../../ui/common';
import { removeItem, saveItem } from './actions';

/** Pick a place for an item: rooms, then storage, then the place in or on it. */
export function LocationPicker({ index, current, onPick, onClose }: { index: SearchIndex; current: ID | null; onPick: (id: ID | null, label: string) => void; onClose: () => void }) {
  const rooms = [...index.rooms.values()].sort((a, b) => a.order - b.order);
  const locs = [...index.locations.values()];
  return (
    <Sheet title="Move to…" onClose={onClose}>
      <div className="tree">
        {rooms.map((r) => {
          const mine = locs.filter((l) => l.roomId === r.id).sort((a, b) => (a.objectId ?? '').localeCompare(b.objectId ?? '') || a.index - b.index);
          if (!mine.length) return null;
          return (
            <div key={r.id}>
              <h3>{r.name}</h3>
              {mine.map((l) => {
                const o = l.objectId ? index.objects.get(l.objectId) : null;
                const label = placeOf(l.id, index).path;
                return (
                  <button key={l.id} aria-current={current === l.id} onClick={() => { onPick(l.id, label); onClose(); }}>
                    <span className="rel">{l.relation === 'inside' ? 'in' : l.relation}</span>
                    <span>{o ? `${displayName(o)} · ${displayName(l)}` : displayName(l)}</span>
                  </button>
                );
              })}
            </div>
          );
        })}
        <h3>Elsewhere</h3>
        <button aria-current={current === null} onClick={() => { onPick(null, 'No location'); onClose(); }}><span className="rel">—</span> No location yet</button>
      </div>
      {locs.length === 0 && <p className="muted small">There are no storage places yet. Add some from House › Edit plan.</p>}
    </Sheet>
  );
}

/** Barcode scanning where the browser supports it; the caller always offers typing the code instead. */
export function BarcodeScanner({ onCode, onClose }: { onCode: (code: string) => void; onClose: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [manual, setManual] = useState('');
  const supported = detectSupport().barcode;

  useEffect(() => {
    if (!supported) return;
    let stream: MediaStream | null = null;
    let stop = false;
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
        if (stop) return closeStream(stream);
        const v = videoRef.current!;
        v.srcObject = stream;
        await v.play();
        const Detector = (window as unknown as { BarcodeDetector: new (o?: object) => { detect: (s: CanvasImageSource) => Promise<{ rawValue: string }[]> } }).BarcodeDetector;
        const det = new Detector();
        const loop = async () => {
          if (stop) return;
          try {
            const codes = await det.detect(v);
            if (codes[0]?.rawValue) {
              onCode(codes[0].rawValue);
              onClose();
              return;
            }
          } catch { /* frame not ready */ }
          setTimeout(loop, 250);
        };
        void loop();
      } catch (e) {
        setError(explainCameraError(e).replace(/ or record.*$| You can upload.*$|, or upload.*$/, '.') + ' Type the code below instead.');
      }
    })();
    return () => {
      stop = true;
      closeStream(stream);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <Sheet title="Scan a barcode" onClose={onClose}>
      {supported ? (
        <video ref={videoRef} playsInline muted style={{ width: '100%', borderRadius: 10, background: '#000', aspectRatio: '4 / 3', objectFit: 'cover' }} />
      ) : (
        <p className="callout info small">This browser cannot scan barcodes in a web page. Type the number printed under the barcode instead.</p>
      )}
      {error && <p className="callout bad small" role="alert">{error}</p>}
      <form className="row nowrap" style={{ marginTop: '0.75rem' }} onSubmit={(e) => { e.preventDefault(); if (manual.trim()) { onCode(manual.trim()); onClose(); } }}>
        <input className="input" inputMode="numeric" placeholder="Or type the barcode number" aria-label="Barcode number" value={manual} onChange={(e) => setManual(e.target.value)} />
        <button className="btn primary">Use</button>
      </form>
    </Sheet>
  );
}

type OptField = 'expiry' | 'lowStockAt' | 'size' | 'specs' | 'barcode';
const OPT_LABEL: Record<OptField, string> = { expiry: 'Expiry date', lowStockAt: 'Low-stock alert', size: 'Size', specs: 'Specifications', barcode: 'Barcode' };

/** Which optional fields are relevant, judged from the category and what is already filled in. */
function suggested(item: Item, category: string): Set<OptField> {
  const s = new Set<OptField>();
  const c = `${category} ${item.name}`.toLowerCase();
  if (item.expiry || /food|drink|medic|pharm|cosmetic|pantry|fridge|dairy/.test(c)) s.add('expiry');
  if (item.lowStockAt !== null || /food|clean|battery|batteries|consumable|toilet|paper|soap/.test(c)) s.add('lowStockAt');
  if (item.size || /cloth|shoe|wear|apparel|bedding/.test(c)) s.add('size');
  if (item.specs || /electr|cable|tool|hardware|bulb|tech/.test(c)) s.add('specs');
  if (item.barcode) s.add('barcode');
  return s;
}

export function ItemSheet({ item, index, onClose }: { item: Item; index: SearchIndex; onClose: () => void }) {
  const movements = useList('movement').filter((m) => m.itemId === item.id).sort((a, b) => b.at.localeCompare(a.at));
  const categories = [...new Set(useList('item').map((i) => i.category).filter(Boolean))].sort();
  const [f, setF] = useState({
    name: item.name, aliases: item.aliases.join(', '), category: item.category, qty: String(item.qty), unit: item.unit, qtyKind: item.qtyKind,
    lowStockAt: item.lowStockAt === null ? '' : String(item.lowStockAt), expiry: item.expiry ?? '', size: item.size, specs: item.specs, barcode: item.barcode, notes: item.notes,
  });
  const [shown, setShown] = useState<Set<OptField>>(() => suggested(item, item.category));
  const [scan, setScan] = useState(false);
  const set = (k: keyof typeof f, v: string) => setF((p) => ({ ...p, [k]: v }));
  const loc = (id: ID | null) => (id ? placeOf(id, index).path : '—');

  const save = () => {
    const qty = parseFloat(f.qty.replace(',', '.'));
    const low = f.lowStockAt.trim() === '' ? null : parseFloat(f.lowStockAt.replace(',', '.'));
    saveItem(item, {
      name: f.name.trim() || item.name,
      aliases: f.aliases.split(',').map((a) => a.trim()).filter(Boolean),
      category: f.category.trim(), qty: isFinite(qty) && qty >= 0 ? qty : item.qty, unit: f.unit.trim(), qtyKind: f.qtyKind,
      lowStockAt: low !== null && isFinite(low) ? low : null, expiry: f.expiry || null, size: f.size.trim(), specs: f.specs.trim(), barcode: f.barcode.trim(), notes: f.notes.trim(),
    });
    onClose();
  };

  const hidden = (Object.keys(OPT_LABEL) as OptField[]).filter((k) => !shown.has(k));
  const text = (k: keyof typeof f, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="field">
      <span className="label">{label}</span>
      <input className="input" value={f[k]} onChange={(e) => set(k, e.target.value)} {...props} />
    </label>
  );

  return (
    <Sheet
      title={item.name} onClose={onClose} wide
      footer={
        <>
          <button className="btn ghost danger" style={{ marginRight: 'auto' }} onClick={() => { removeItem(item); onClose(); }}><Icon name="trash" size={18} /> Delete</button>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" onClick={save}>Save</button>
        </>
      }
    >
      <p className="small muted">{placeOf(item.locationId, index).path}</p>
      {text('name', 'Name', { required: true })}
      <div className="grid-2">
        {text('qty', item.qtyKind === 'measure' ? 'Amount' : 'Quantity', { inputMode: 'decimal' })}
        {text('unit', 'Unit (optional)', { placeholder: 'box, pair, g, ml…', list: 'unit-list' })}
        <label className="field">
          <span className="label">Counted or measured</span>
          <select className="input" value={f.qtyKind} onChange={(e) => set('qtyKind', e.target.value)}>
            <option value="count">A count (3 cables)</option>
            <option value="measure">A measured amount (500 g)</option>
          </select>
        </label>
        {text('category', 'Category', { list: 'cat-list', placeholder: 'Food, Electronics…' })}
      </div>
      <datalist id="cat-list">{categories.map((c) => <option key={c} value={c} />)}</datalist>
      <datalist id="unit-list">{['box', 'pack', 'pair', 'bottle', 'tub', 'roll', 'g', 'kg', 'ml', 'l', 'm'].map((u) => <option key={u} value={u} />)}</datalist>
      {text('aliases', 'Other names people search for (comma separated)', { placeholder: 'charger cable, type c' })}

      {shown.has('expiry') && text('expiry', OPT_LABEL.expiry, { type: 'date' })}
      {shown.has('lowStockAt') && text('lowStockAt', `${OPT_LABEL.lowStockAt}: warn at or below`, { inputMode: 'decimal', placeholder: 'e.g. 2' })}
      {shown.has('size') && text('size', OPT_LABEL.size, { placeholder: 'EU 43, M, 500 ml…' })}
      {shown.has('specs') && text('specs', OPT_LABEL.specs, { placeholder: '2 m, 60 W, model no.…' })}
      {shown.has('barcode') && (
        <div className="row nowrap" style={{ alignItems: 'flex-end' }}>
          <div className="grow">{text('barcode', OPT_LABEL.barcode, { inputMode: 'numeric' })}</div>
          <button className="btn" style={{ marginBottom: '0.9rem' }} onClick={() => setScan(true)}><Icon name="barcode" /> Scan</button>
        </div>
      )}
      {hidden.length > 0 && (
        <div className="row" style={{ marginBottom: '0.9rem' }} role="group" aria-label="Add a detail">
          {hidden.map((k) => <button key={k} className="btn sm" onClick={() => setShown(new Set([...shown, k]))}><Icon name="plus" size={14} /> {OPT_LABEL[k]}</button>)}
        </div>
      )}
      <label className="field">
        <span className="label">Notes</span>
        <textarea className="input" value={f.notes} onChange={(e) => set('notes', e.target.value)} />
      </label>

      <h3><Icon name="history" size={18} /> History</h3>
      {movements.length === 0 ? <p className="small muted">No history yet.</p> : (
        <ul className="list small">
          {movements.slice(0, 30).map((m) => (
            <li key={m.id}>
              <strong>{m.actorName}</strong>{' '}
              {m.kind === 'add' && <>added {formatQty(m.qtyAfter, item.unit)} to {loc(m.to)}</>}
              {m.kind === 'move' && <>moved it from {loc(m.from)} to {loc(m.to)}</>}
              {m.kind === 'adjust' && <>changed the quantity from {formatQty(m.qtyBefore, item.unit)} to {formatQty(m.qtyAfter, item.unit)}</>}
              {m.kind === 'remove' && <>deleted it from {loc(m.from)}</>}
              <span className="muted"> · {new Date(m.at).toLocaleString()}</span>
            </li>
          ))}
        </ul>
      )}
      {scan && <BarcodeScanner onCode={(c) => set('barcode', c)} onClose={() => setScan(false)} />}
    </Sheet>
  );
}
