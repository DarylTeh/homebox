import { useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import type { ID, Item, Location } from '../../domain/types';
import { displayName } from '../../domain/factory';
import { formatQty, parseQuickAdd } from '../../domain/quickAdd';
import { expiryState, isLowStock, isOut, placeOf } from '../../domain/search';
import { notify } from '../../data/store';
import { useModel, type Model } from '../../data/hooks';
import { detectSupport } from '../../capture/support';
import { Empty, Icon, Sheet } from '../../ui/common';
import { addEntries, adjustQty, moveItem, stepFor, type ReviewedEntry } from './actions';
import { BarcodeScanner, ItemSheet, LocationPicker } from './ItemSheet';

type Filter = ID | 'all' | 'none';

export function QuickAdd({ model, locationId }: { model: Model; locationId: ID | null }) {
  const [text, setText] = useState('');
  const [review, setReview] = useState<ReviewedEntry[] | null>(null);
  const [listening, setListening] = useState(false);
  const support = useMemo(detectSupport, []);
  const recRef = useRef<{ stop: () => void } | null>(null);
  const where = locationId ? placeOf(locationId, model.index).path : 'No location yet';
  const chosen = !!locationId;

  const start = (source: string) => {
    const parsed = parseQuickAdd(source);
    if (!parsed.length) return;
    setReview(
      parsed.map((e) => {
        // Same name already stored here? Offer to top it up rather than duplicate it.
        const same = model.items.find((i) => i.name.toLowerCase() === e.name.toLowerCase() && i.unit === e.unit);
        const here = same && same.locationId === locationId ? same : null;
        const doubts = [...e.doubts];
        if (same && !here) doubts.push(`“${same.name}” already exists in ${placeOf(same.locationId, model.index).path} — add to it, or keep as a separate entry here?`);
        return { ...e, doubts, mergeInto: here?.id ?? null, locationId };
      }),
    );
  };

  const voice = () => {
    if (listening) {
      recRef.current?.stop();
      return;
    }
    const w = window as unknown as Record<string, new () => {
      lang: string; interimResults: boolean; continuous: boolean; start: () => void; stop: () => void;
      onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void; onend: () => void; onerror: () => void;
    }>;
    const Rec = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!Rec) return;
    const rec = new Rec();
    rec.lang = navigator.language || 'en-US';
    rec.interimResults = false;
    rec.continuous = false;
    rec.onresult = (e) => {
      const said = Array.from(e.results).map((r) => r[0].transcript).join(', ');
      // Speech lands in the text box for review; nothing is saved from voice alone.
      setText((t) => (t.trim() ? `${t.trim()}, ${said}` : said));
    };
    rec.onend = () => setListening(false);
    rec.onerror = () => {
      setListening(false);
      notify('Voice entry did not work this time. You can type the items instead.', 'warn');
    };
    recRef.current = rec;
    setListening(true);
    rec.start();
  };

  const update = (i: number, patch: Partial<ReviewedEntry>) => setReview((r) => r!.map((e, j) => (j === i ? { ...e, ...patch } : e)));

  return (
    <section className="card stack" aria-label="Quick add">
      <label className="label" htmlFor="quick-add">
        {chosen ? <>Quick add to <strong>{where}</strong></> : <>Quick add <span style={{ fontWeight: 400 }}>— choose a place first, or add now and place the items later</span></>}
      </label>
      <form className="quickadd" onSubmit={(e) => { e.preventDefault(); start(text); }}>
        <textarea
          id="quick-add" className="input" value={text} placeholder="3 AA batteries, 1 box screws" rows={1}
          onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); start(text); } }}
        />
        {support.speech && (
          <button type="button" className="btn icon" aria-pressed={listening} aria-label={listening ? 'Stop listening' : 'Speak the items'} onClick={voice}><Icon name="mic" /></button>
        )}
        <button className="btn primary" disabled={!text.trim()}>Review</button>
      </form>
      {listening && <p className="small" role="status">Listening… say the items, for example “three AA batteries and a box of screws”.</p>}

      {review && (
        <Sheet
          title="Check before adding" wide onClose={() => setReview(null)}
          footer={
            <>
              <button className="btn" onClick={() => setReview(null)}>Back</button>
              <button className="btn primary" disabled={!review.length || review.some((e) => !e.name.trim())} onClick={() => { addEntries(review.map((e) => ({ ...e, name: e.name.trim() }))); setReview(null); setText(''); }}>
                Add {review.length} item{review.length === 1 ? '' : 's'}
              </button>
            </>
          }
        >
          <p className="small muted">{chosen ? <>These go to <strong>{where}</strong>.</> : <>No place is chosen, so these are added without a location.</>} Check the amber rows — the quantity or name was unclear.</p>
          {review.map((e, i) => {
            const merge = e.mergeInto ? model.items.find((x) => x.id === e.mergeInto) : null;
            const candidate = model.items.find((x) => x.name.toLowerCase() === e.name.toLowerCase() && x.unit === e.unit);
            return (
              <div key={i} className={`review-row${e.doubts.length ? ' doubt' : ''}`}>
                <input className="input" inputMode="decimal" aria-label="Quantity" value={String(e.qty)} onChange={(ev) => update(i, { qty: Math.max(0, parseFloat(ev.target.value.replace(',', '.')) || 0) })} />
                <input className="input" aria-label="Unit" placeholder="unit" value={e.unit} onChange={(ev) => update(i, { unit: ev.target.value.trim() })} />
                <input className="input" aria-label="Item name" value={e.name} onChange={(ev) => update(i, { name: ev.target.value })} />
                <button className="btn ghost icon sm" aria-label={`Remove ${e.name}`} onClick={() => setReview(review.filter((_, j) => j !== i))}><Icon name="x" size={16} /></button>
                {e.doubts.map((d) => <div key={d} className="why">{d}</div>)}
                {candidate && (
                  <label className="why row nowrap" style={{ color: 'inherit' }}>
                    <input type="checkbox" checked={!!merge} onChange={(ev) => update(i, { mergeInto: ev.target.checked ? candidate.id : null })} />
                    Add to the existing “{candidate.name}” ({formatQty(candidate.qty, candidate.unit)}, {placeOf(candidate.locationId, model.index).path}) instead of a new entry
                  </label>
                )}
              </div>
            );
          })}
        </Sheet>
      )}
    </section>
  );
}

/** Rooms, then storage. A piece with several places opens to show them; a piece with one is the place. */
function PlaceTree({
  model, filter, onPick, dropOn, dropProps, unplaced,
}: {
  model: Model;
  filter: Filter;
  onPick: (f: Filter) => void;
  dropOn: Filter | null;
  dropProps: (f: Filter) => object;
  unplaced: number;
}) {
  const { rooms, objects, locations, items } = model;
  const [open, setOpen] = useState<Set<ID>>(new Set());
  const n = (ids: ID[]) => items.filter((i) => i.locationId && ids.includes(i.locationId)).length;
  const row = (l: Location, label: string, nested = false) => (
    <button key={l.id} aria-current={filter === l.id} className={`${nested ? 'nested' : ''}${dropOn === l.id ? ' drop' : ''}`} onClick={() => onPick(l.id)} {...dropProps(l.id)}>
      <span className="rel">{l.relation === 'inside' ? 'in' : l.relation}</span>
      <span>{label}{l.provenance === 'planned' ? ' (planned)' : ''}</span>
      <span className="n">{n([l.id])}</span>
    </button>
  );
  return (
    <>
      <button aria-current={filter === 'all'} onClick={() => onPick('all')}>All items <span className="n">{items.length}</span></button>
      {rooms.map((r) => {
        const mine = locations.filter((l) => l.roomId === r.id);
        if (!mine.length) return null;
        return (
          <div key={r.id}>
            <h3>{r.name}</h3>
            {objects.filter((o) => o.roomId === r.id).map((o) => {
              const ls = mine.filter((l) => l.objectId === o.id).sort((a, b) => a.index - b.index);
              if (!ls.length) return null;
              if (ls.length === 1) return row(ls[0], displayName(o));
              const isOpen = open.has(o.id) || ls.some((l) => l.id === filter);
              const toggle = () => setOpen((s) => { const next = new Set(s); if (next.has(o.id)) next.delete(o.id); else next.add(o.id); return next; });
              return (
                <div key={o.id}>
                  <button aria-expanded={isOpen} onClick={toggle} onDragEnter={() => setOpen((s) => new Set(s).add(o.id))}>
                    <span className="rel" aria-hidden="true">{isOpen ? '▾' : '▸'}</span>
                    <span>{displayName(o)}{o.provenance === 'planned' ? ' (planned)' : ''}</span>
                    <span className="n">{n(ls.map((l) => l.id))}</span>
                  </button>
                  {isOpen && ls.map((l) => row(l, displayName(l), true))}
                </div>
              );
            })}
            {mine.filter((l) => !l.objectId).map((l) => row(l, displayName(l)))}
          </div>
        );
      })}
      {(unplaced > 0 || dropOn === 'none') && (
        <>
          <h3>Elsewhere</h3>
          <button aria-current={filter === 'none'} className={dropOn === 'none' ? 'drop' : ''} onClick={() => onPick('none')} {...dropProps('none')}>
            <span className="rel">—</span> No location yet <span className="n">{unplaced}</span>
          </button>
        </>
      )}
      {locations.length === 0 && <p className="small muted">No storage yet. <Link to="../home" relative="path">Add some in House › Edit plan</Link>.</p>}
    </>
  );
}

export function InventoryPage() {
  const model = useModel();
  const { rooms, objects, locations, items, index } = model;
  const nav = useLocation();
  const [filter, setFilter] = useState<Filter>(() => (nav.state as { locationId?: ID } | null)?.locationId ?? 'all');
  const [flag, setFlag] = useState<'all' | 'low' | 'expiring'>('all');
  const [openItem, setOpenItem] = useState<ID | null>(null);
  const [moving, setMoving] = useState<Item | null>(null);
  const [scan, setScan] = useState(false);
  const [dropOn, setDropOn] = useState<Filter | null>(null);
  const [choosing, setChoosing] = useState(false);

  const unplaced = items.filter((i) => !i.locationId || !index.locations.has(i.locationId));
  const selected = typeof filter === 'string' && filter !== 'all' && filter !== 'none' ? index.locations.get(filter) ?? null : null;

  const shown = items
    .filter((i) => (filter === 'all' ? true : filter === 'none' ? unplaced.includes(i) : i.locationId === filter))
    .filter((i) => (flag === 'all' ? true : flag === 'low' ? isLowStock(i) || isOut(i) : ['expired', 'soon'].includes(expiryState(i))))
    .sort((a, b) => a.name.localeCompare(b.name));

  const drop = (target: Filter, e: React.DragEvent) => {
    e.preventDefault();
    setDropOn(null);
    const item = items.find((i) => i.id === e.dataTransfer.getData('text/plain'));
    if (!item || target === 'all') return;
    const to = target === 'none' ? null : target;
    moveItem(item, to, to ? placeOf(to, index).path : 'No location');
  };
  const dropProps = (target: Filter) => ({
    onDragOver: (e: React.DragEvent) => { e.preventDefault(); setDropOn(target); },
    onDragLeave: () => setDropOn(null),
    onDrop: (e: React.DragEvent) => drop(target, e),
  });

  const onBarcode = (code: string) => {
    const hit = items.find((i) => i.barcode === code);
    if (hit) {
      setOpenItem(hit.id);
      notify(`Found ${hit.name}.`, 'success');
    } else {
      notify('No item has that barcode yet. Add the item, then save the barcode in its details.', 'info');
    }
  };

  const item = openItem ? items.find((i) => i.id === openItem) : null;
  const heading = filter === 'all' ? 'All items' : filter === 'none' ? 'No location yet' : placeOf(filter, index).path;

  return (
    <div className="page wide stack">
      <div className="row between">
        <h1 style={{ margin: 0 }}>Inventory</h1>
        <button className="btn sm" onClick={() => setScan(true)}><Icon name="barcode" size={16} /> Find by barcode</button>
      </div>
      <div className="inv">
        <nav className="card tight tree tree-col" aria-label="Places">
          <PlaceTree model={model} filter={filter} onPick={setFilter} dropOn={dropOn} dropProps={dropProps} unplaced={unplaced.length} />
        </nav>

        <div className="stack">
          <button className="btn block place-btn" onClick={() => setChoosing(true)} aria-haspopup="dialog">
            <span className="grow" style={{ textAlign: 'left', overflow: 'hidden', textOverflow: 'ellipsis' }}>{heading}</span>
            <span className="muted small">Change place ▾</span>
          </button>
          <QuickAdd model={model} locationId={selected?.id ?? null} />
          <div className="row between">
            <h2 style={{ margin: 0 }} className="list-heading">{heading}</h2>
            <div className="seg" role="group" aria-label="Show">
              <button aria-pressed={flag === 'all'} onClick={() => setFlag('all')}>All</button>
              <button aria-pressed={flag === 'low'} onClick={() => setFlag('low')}>Running low</button>
              <button aria-pressed={flag === 'expiring'} onClick={() => setFlag('expiring')}>Expiring soon</button>
            </div>
          </div>
          {shown.length === 0 ? (
            <Empty title={items.length === 0 ? 'Nothing stored yet' : 'Nothing here'}>
              <p className="small">{items.length === 0 ? 'Pick a place on the left, then type what is in it into Quick add.' : flag !== 'all' ? 'No items match this filter.' : 'Type what is stored here into Quick add above.'}</p>
            </Empty>
          ) : (
            <div role="list">
              {shown.map((i) => {
                const exp = expiryState(i);
                const step = stepFor(i);
                return (
                  <div key={i.id} className="item" role="listitem" draggable onDragStart={(e) => e.dataTransfer.setData('text/plain', i.id)}>
                    <div>
                      <button className="title" onClick={() => setOpenItem(i.id)}>{i.name}</button>{' '}
                      {isOut(i) && <span className="badge bad">None left</span>}
                      {isLowStock(i) && <span className="badge warn">Low</span>}
                      {exp === 'expired' && <span className="badge bad">Expired</span>}
                      {exp === 'soon' && <span className="badge warn">Expires {i.expiry}</span>}
                      <div className="small muted">
                        {filter === 'all' ? placeOf(i.locationId, index).path : [i.category, i.size, i.specs].filter(Boolean).join(' · ')}
                      </div>
                    </div>
                    <div className="row nowrap">
                      <div className="stepper" role="group" aria-label={`Quantity of ${i.name}`}>
                        <button onClick={() => adjustQty(i, -step)} disabled={i.qty <= 0} aria-label={`Remove ${step}`}>−</button>
                        <output aria-live="polite">{formatQty(i.qty, i.unit)}</output>
                        <button onClick={() => adjustQty(i, step)} aria-label={`Add ${step}`}>+</button>
                      </div>
                      <button className="btn sm" onClick={() => setMoving(i)} aria-label={`Move ${i.name} to another place`}>Move</button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          <p className="small muted desktop-only">Tip: drag an item onto a place on the left to move it.</p>
        </div>
      </div>

      {item && <ItemSheet key={item.id} item={item} index={index} onClose={() => setOpenItem(null)} />}
      {moving && <LocationPicker index={index} current={moving.locationId} onPick={(id, label) => moveItem(moving, id, label)} onClose={() => setMoving(null)} />}
      {scan && <BarcodeScanner onCode={onBarcode} onClose={() => setScan(false)} />}
      {choosing && (
        <Sheet title="Show items in…" onClose={() => setChoosing(false)}>
          <div className="tree">
            <PlaceTree model={model} filter={filter} onPick={(f) => { setFilter(f); setChoosing(false); }} dropOn={null} dropProps={() => ({})} unplaced={unplaced.length} />
          </div>
        </Sheet>
      )}
    </div>
  );
}
