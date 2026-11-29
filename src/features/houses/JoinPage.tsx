import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { backend } from '../../data/backend';
import { refreshHouses, useStore } from '../../data/store';
import { AuthPanel } from './HousesPage';

export function JoinPage() {
  const params = useParams();
  const user = useStore((s) => s.user);
  const navigate = useNavigate();
  const [code, setCode] = useState((params.code ?? '').toUpperCase());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const join = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setBusy(true);
    setError(null);
    try {
      const { houseId } = await backend().redeemInvite(code, user.displayName);
      await refreshHouses();
      navigate(`/h/${houseId}`, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That code did not work.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="main" style={{ height: '100%' }}>
      <div className="page stack lg" style={{ maxWidth: 520 }}>
        <div className="hero">
          <h1>Join a house</h1>
          <p className="muted">Enter the short code from the person who invited you, or open their invite link.</p>
        </div>
        {!user ? (
          <AuthPanel intro="Sign in first, then you can join." />
        ) : (
          <form className="card raised stack" onSubmit={join}>
            <div className="field">
              <label htmlFor="join-code">Invite code</label>
              <input
                id="join-code" className="input code" value={code} maxLength={8} autoCapitalize="characters" autoComplete="off" required
                onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
              />
            </div>
            {error && <p role="alert" style={{ color: 'var(--bad)' }}>{error}</p>}
            <button className="btn primary" disabled={busy || code.length < 4}>Join house</button>
            {!backend().cloud && (
              <p className="small muted">
                This copy of HomeBox has no cloud backend, so codes only work between profiles in this same browser. Sharing across devices needs the backend configured (see the README).
              </p>
            )}
          </form>
        )}
        <Link to="/" className="btn ghost">Back</Link>
      </div>
    </div>
  );
}
