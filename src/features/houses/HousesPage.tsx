import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { backend } from '../../data/backend';
import { commit, createHouse, notify, openHouse, signOut, useStore } from '../../data/store';
import { base, uid } from '../../domain/factory';
import { buildSample } from '../../domain/sample';
import type { House, Member, UnitSystem } from '../../domain/types';
import { Icon } from '../../ui/common';

export function AuthPanel({ intro }: { intro?: string }) {
  const be = backend();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [token, setToken] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await be.signIn(be.kind === 'local' ? { displayName: name } : { email, displayName: name || undefined, token: pending ? token : undefined });
      if (r.pending) setPending(r.pending);
      if (r.user) useStore.setState({ user: r.user });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not sign in.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="card raised stack" onSubmit={submit} aria-label="Sign in">
      <h2>{be.kind === 'local' ? 'Who is using HomeBox?' : 'Sign in'}</h2>
      {intro && <p className="muted">{intro}</p>}
      <div className="field">
        <label htmlFor="auth-name">Your name</label>
        <input id="auth-name" className="input" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required={be.kind === 'local'} />
      </div>
      {be.kind === 'supabase' && (
        <div className="field">
          <label htmlFor="auth-email">Email</label>
          <input id="auth-email" className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required />
        </div>
      )}
      {pending && (
        <div className="field">
          <label htmlFor="auth-code">{pending} You can paste the code here:</label>
          <input id="auth-code" className="input" inputMode="numeric" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="one-time-code" />
        </div>
      )}
      {error && <p role="alert" style={{ color: 'var(--bad)' }}>{error}</p>}
      <button className="btn primary" disabled={busy}>{pending ? 'Verify code' : be.kind === 'local' ? 'Continue' : 'Email me a sign-in link'}</button>
      {be.kind === 'local' && (
        <p className="small muted">
          No cloud backend is configured, so HomeBox keeps everything in this browser on this device. There is no password and nothing is uploaded.
        </p>
      )}
    </form>
  );
}

export function HousesPage() {
  const user = useStore((s) => s.user);
  const houses = useStore((s) => s.houses);
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [units, setUnits] = useState<UnitSystem>('metric');
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const showNew = adding || houses.length === 0;

  const create = async (sample: boolean) => {
    if (!user) return;
    setBusy(true);
    try {
      const id = uid();
      const levelId = uid();
      const house: House = {
        ...base('house', id, user.id, id),
        name: sample ? 'Sample flat' : name.trim() || 'My home',
        units,
        levels: [{ id: levelId, name: 'Ground floor', index: 0 }],
        setup: sample
          ? { status: 'complete', completedAt: new Date().toISOString(), completedBy: user.id, sessionId: null, connectionsConfirmed: true, storageConfirmed: true }
          : { status: 'draft', mode: 'plan', sessionId: null, connectionsConfirmed: false, storageConfirmed: false },
        isSample: sample || undefined,
      };
      const owner: Member = { ...base('member', id, user.id), userId: user.id, displayName: user.displayName, role: 'owner', status: 'active' };
      await createHouse(house, owner);
      if (await openHouse(id)) {
        if (sample) commit(buildSample(id, user.id, levelId).map((put) => ({ put })));
        navigate(`/h/${id}`);
      }
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Could not create the house. Check your connection.', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="main" style={{ height: '100%' }}>
      <div className="page stack lg">
        <div className="hero">
          <h1><Icon name="box" size={30} /> HomeBox</h1>
          <p className="muted">Model your home room by room, then find anything in it.</p>
        </div>

        {!user ? (
          <AuthPanel />
        ) : (
          <>
            {houses.length > 0 && (
              <section className="stack" aria-label="Your houses">
                <h2>Your houses</h2>
                {houses.map((h) => (
                  <Link key={h.id} to={`/h/${h.id}`} className="card raised row between" style={{ textDecoration: 'none', color: 'inherit' }}>
                    <span>
                      <strong>{h.name}</strong>
                      {h.isSample && <span className="badge" style={{ marginLeft: 8 }}>Sample data</span>}
                    </span>
                    {h.setup.status === 'complete' ? <span className="badge ok"><Icon name="check" size={14} /> Ready</span> : <span className="badge warn">Setup incomplete</span>}
                  </Link>
                ))}
              </section>
            )}

            {!showNew && (
              <div className="row">
                <button className="btn" onClick={() => setAdding(true)}><Icon name="plus" /> Set up another house</button>
                <Link className="btn ghost" to="/join">Join with a code</Link>
              </div>
            )}
            {showNew && (<>
            <section className="card stack" aria-label="Create a house">
              <h2>Set up a new house</h2>
              <p className="muted">
                Draw your rooms as rectangles and drag doors onto the walls, then take one photo of each room from its doorway. HomeBox finds the cupboards, shelves and tables in each photo for you.
              </p>
              <div className="field">
                <label htmlFor="house-name">Name</label>
                <input id="house-name" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Maple Street flat, Studio office" />
              </div>
              <div className="field">
                <span className="label" id="units-label">Measurements in</span>
                <div className="seg" role="group" aria-labelledby="units-label">
                  <button type="button" aria-pressed={units === 'metric'} onClick={() => setUnits('metric')}>Metres / cm</button>
                  <button type="button" aria-pressed={units === 'imperial'} onClick={() => setUnits('imperial')}>Feet / inches</button>
                </div>
              </div>
              <div className="row">
                <button className="btn primary" onClick={() => void create(false)} disabled={busy}><Icon name="edit" /> Start house setup</button>
                <Link className="btn" to="/join">Join with a code</Link>
              </div>
            </section>

            <section className="card stack">
              <h3>Just looking?</h3>
              <p className="muted small">Load a small, fully measured demo flat with storage and inventory to try search, the 3D view and Quick Add. It is clearly marked as sample data.</p>
              <div><button className="btn" onClick={() => void create(true)} disabled={busy}>Load sample house</button></div>
            </section>
            </>)}

            <p className="small muted row between">
              <span>Signed in as {user.displayName}{user.email ? ` (${user.email})` : ''}</span>
              <button className="btn ghost sm" onClick={() => void signOut()}>{backend().kind === 'local' ? 'Switch person' : 'Sign out'}</button>
            </p>
          </>
        )}
      </div>
    </div>
  );
}
