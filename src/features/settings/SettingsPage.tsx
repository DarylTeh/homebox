import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { UnitSystem } from '../../domain/types';
import { backend } from '../../data/backend';
import { purgeHouse, storageEstimate } from '../../data/db';
import { closeHouse, commit, getData, notify, refreshHouses, signOut, useStore } from '../../data/store';
import { canManage, useHouse, useList, useMe } from '../../data/hooks';
import { detectSupport, formatBytes } from '../../capture/support';
import { deleteFootage } from '../../capture/uploads';
import { Confirm, Icon } from '../../ui/common';

export function SettingsPage() {
  const house = useHouse()!;
  const me = useMe();
  const user = useStore((s) => s.user);
  const navigate = useNavigate();
  const sessions = useList('scanSession');
  const segments = useList('segment');
  const session = sessions.find((s) => s.id === house.setup.sessionId) ?? null;
  const support = useMemo(detectSupport, []);
  const be = backend();
  const [name, setName] = useState(house.name);
  const [usage, setUsage] = useState<string>('');
  const [confirm, setConfirm] = useState<'device' | 'everywhere' | 'house' | 'leave' | null>(null);
  const anyUploaded = segments.some((s) => s.upload.state === 'uploaded' || s.upload.state === 'uploading');

  useEffect(() => {
    void storageEstimate().then((e) => e && setUsage(`${formatBytes(e.usage)} used of about ${formatBytes(e.quota)} available to this site.`));
  }, []);

  const exportJson = () => {
    const d = getData();
    const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), houseId: house.id, data: d }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `homebox-${house.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const cap = (ok: boolean, label: string, fallback: string) => (
    <li className="row between">
      <span>{label}</span>
      <span className={`badge ${ok ? 'ok' : ''}`}>{ok ? 'Available' : fallback}</span>
    </li>
  );

  return (
    <div className="page stack lg">
      <h1 style={{ margin: 0 }}>Settings</h1>

      <section className="card stack">
        <h2>House</h2>
        <label className="field">
          <span className="label">Name</span>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name.trim() !== house.name && commit([{ type: 'house', id: house.id, patch: { name: name.trim() } }], { undo: 'Rename house' })} />
        </label>
        <div className="field">
          <span className="label" id="set-units">Measurements in</span>
          <div className="seg" role="group" aria-labelledby="set-units">
            {(['metric', 'imperial'] as UnitSystem[]).map((u) => (
              <button key={u} aria-pressed={house.units === u} onClick={() => house.units !== u && commit([{ type: 'house', id: house.id, patch: { units: u } }], { undo: 'Change units' })}>
                {u === 'metric' ? 'Metres / cm' : 'Feet / inches'}
              </button>
            ))}
          </div>
          <span className="small muted">Changes how lengths are shown and typed. Stored measurements are not altered.</span>
        </div>
        <div><Link className="btn" to="../setup" relative="path"><Icon name="ruler" /> Rooms, video and measurements</Link></div>
      </section>

      <section className="card stack">
        <h2>Video</h2>
        {!session ? (
          <p className="muted small">No walk-through video has been recorded for this house.</p>
        ) : (
          <>
            <p className="small">
              The walk-through video is stored in this browser on this device{anyUploaded ? ' and in this house’s private cloud storage' : ''}. It is kept until you delete it. Rooms, measurements and inventory do not depend on the video once setup is complete; deleting it only removes the footage and reference frames’ source.
            </p>
            {usage && <p className="small muted">{usage}</p>}
            <div className="row">
              <button className="btn" onClick={() => setConfirm('device')}><Icon name="trash" size={18} /> Delete video from this device</button>
              {be.assets && canManage(me) && <button className="btn danger" onClick={() => setConfirm('everywhere')}>Delete video everywhere</button>}
            </div>
          </>
        )}
      </section>

      <section className="card stack">
        <h2>Data</h2>
        <p className="small">
          {be.cloud
            ? 'This house is synced through your HomeBox backend. A copy is kept on this device so it works offline.'
            : 'No cloud backend is configured: everything is stored in this browser on this device only. Clearing site data deletes it, so export a backup now and then.'}
        </p>
        <div className="row">
          <button className="btn" onClick={exportJson}>Export house as JSON</button>
        </div>
      </section>

      <section className="card stack">
        <h2>This browser</h2>
        <ul className="list small">
          {cap(support.camera && support.recorder && support.secure, 'Live video walk-through', 'Upload a video instead')}
          {cap(support.wakeLock, 'Keep the screen on while recording', 'Keep the screen awake yourself')}
          {cap(support.barcode, 'Barcode scanning', 'Type the code')}
          {cap(support.speech, 'Voice entry', 'Type instead')}
          {cap(support.webxr, 'AR / depth (optional, not required)', 'Not needed')}
        </ul>
      </section>

      <section className="card stack">
        <h2>Account</h2>
        <p className="small muted">Signed in as {user?.displayName}{user?.email ? ` (${user.email})` : ''} · {me?.role ?? 'member'}</p>
        <div className="row">
          <button className="btn" onClick={() => void signOut().then(() => navigate('/'))}>{be.kind === 'local' ? 'Switch person' : 'Sign out'}</button>
          {me && me.role !== 'owner' && <button className="btn danger" onClick={() => setConfirm('leave')}>Leave this house</button>}
          {me?.role === 'owner' && <button className="btn danger" onClick={() => setConfirm('house')}>Delete this house</button>}
        </div>
      </section>

      {(confirm === 'device' || confirm === 'everywhere') && session && (
        <Confirm title={confirm === 'device' ? 'Delete the video from this device?' : 'Delete the video everywhere?'} confirmLabel="Delete video" danger onClose={() => setConfirm(null)} onConfirm={() => void deleteFootage(session, confirm)}>
          <p>
            {confirm === 'device'
              ? 'The recorded footage is removed from this browser. Rooms, measurements and inventory are kept.'
              : 'The footage is removed from this device and from the cloud storage for every member. Rooms, measurements and inventory are kept. This cannot be undone.'}
          </p>
        </Confirm>
      )}
      {confirm === 'house' && (
        <Confirm
          title={`Delete ${house.name}?`} confirmLabel="Delete house" danger onClose={() => setConfirm(null)}
          onConfirm={() => {
            commit([{ type: 'house', id: house.id, remove: true }]);
            const id = house.id;
            setTimeout(() => {
              closeHouse();
              if (!be.cloud) void purgeHouse(id);
              void refreshHouses();
              navigate('/');
              notify('House deleted.', 'success');
            }, 400);
          }}
        >
          <p>The house, its rooms and its inventory are deleted for every member. This cannot be undone.</p>
        </Confirm>
      )}
      {confirm === 'leave' && me && (
        <Confirm title={`Leave ${house.name}?`} confirmLabel="Leave" danger onClose={() => setConfirm(null)} onConfirm={() => {
          commit([{ type: 'member', id: me.id, patch: { status: 'removed' } }]);
          const id = house.id;
          setTimeout(() => {
            closeHouse();
            // On-device mode: the cache is shared with the other profiles in this browser, so keep it.
            void (be.cloud ? purgeHouse(id) : Promise.resolve()).then(refreshHouses);
            navigate('/');
          }, 600);
        }}>
          <p>You lose access on all your devices. You will need a new invite to come back.</p>
        </Confirm>
      )}
    </div>
  );
}
