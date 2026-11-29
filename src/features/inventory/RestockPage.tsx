import { useState } from 'react';
import type { Item } from '../../domain/types';
import { formatQty } from '../../domain/quickAdd';
import { isLowStock, isOut, placeOf } from '../../domain/search';
import { useModel } from '../../data/hooks';
import { Empty, Icon } from '../../ui/common';
import { adjustQty, stepFor } from './actions';

export function RestockPage() {
  const { items, index } = useModel();
  const out = items.filter(isOut).sort((a, b) => a.name.localeCompare(b.name));
  const low = items.filter(isLowStock).sort((a, b) => a.name.localeCompare(b.name));
  const [got, setGot] = useState<Record<string, string>>({});

  const row = (i: Item, isOutRow: boolean) => (
    <li key={i.id} className="row between">
      <span>
        <strong>{i.name}</strong> {isOutRow ? <span className="badge bad">Out</span> : <span className="badge warn">{formatQty(i.qty, i.unit)} left</span>}
        <div className="small muted">Goes in {placeOf(i.locationId, index).path}</div>
      </span>
      <form className="row nowrap" onSubmit={(e) => { e.preventDefault(); const n = parseFloat((got[i.id] ?? '').replace(',', '.')) || stepFor(i); adjustQty(i, n); setGot({ ...got, [i.id]: '' }); }}>
        <input className="input" style={{ width: '5rem' }} inputMode="decimal" placeholder={String(stepFor(i))} aria-label={`How many ${i.name} did you get`} value={got[i.id] ?? ''} onChange={(e) => setGot({ ...got, [i.id]: e.target.value })} />
        <button className="btn"><Icon name="check" size={18} /> Restocked</button>
      </form>
    </li>
  );

  return (
    <div className="page stack lg">
      <div>
        <h1 style={{ marginBottom: 0 }}>Restock</h1>
        <p className="muted">Items that ran out appear here automatically. Enter how many you bought and they go back to where they live.</p>
      </div>
      {out.length + low.length === 0 && <Empty title="Nothing to restock"><p className="small">When an item’s quantity reaches zero, or drops to its low-stock level, it shows up here.</p></Empty>}
      {out.length > 0 && (
        <section className="card">
          <h2>Out ({out.length})</h2>
          <ul className="list">{out.map((i) => row(i, true))}</ul>
        </section>
      )}
      {low.length > 0 && (
        <section className="card">
          <h2>Running low ({low.length})</h2>
          <ul className="list">{low.map((i) => row(i, false))}</ul>
        </section>
      )}
    </div>
  );
}
