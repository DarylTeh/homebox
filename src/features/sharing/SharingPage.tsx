import { useEffect, useState } from 'react';
import type { Invite, Member, Role } from '../../domain/types';
import { base, now } from '../../domain/factory';
import { appUrl, backend } from '../../data/backend';
import { commit, currentIds, notify } from '../../data/store';
import { canManage, useHouse, useList, useMe } from '../../data/hooks';
import { Confirm, Icon } from '../../ui/common';

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no look-alikes (0/O, 1/I/L)

function newCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join('');
}

function InviteCard({ invite, manage }: { invite: Invite; manage: boolean }) {
  const link = `${appUrl()}join/${invite.code}`;
  const [qr, setQr] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void import('qrcode').then((m) => m.toDataURL(link, { margin: 1, width: 360 })).then((url) => alive && setQr(url)).catch(() => {});
    return () => {
      alive = false;
    };
  }, [link]);
  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      notify(`${what} copied.`, 'success');
    } catch {
      notify('Copying is not allowed here — select the text and copy it by hand.', 'warn');
    }
  };
  return (
    <div className="card raised row" style={{ alignItems: 'flex-start' }}>
      {qr ? <img className="qr" src={qr} alt={`QR code for the invite link with code ${invite.code}`} /> : <div className="qr" />}
      <div className="grow stack">
        <div>
          <div className="label">Short code</div>
          <div className="code">{invite.code}</div>
        </div>
        <div className="small muted" style={{ wordBreak: 'break-all' }}>{link}</div>
        <p className="small muted" style={{ margin: 0 }}>
          Joins as {invite.role === 'admin' ? 'an admin' : 'a member'} · expires {new Date(invite.expiresAt).toLocaleDateString()} · used {invite.uses}×
        </p>
        <div className="row">
          <button className="btn sm" onClick={() => void copy(link, 'Invite link')}>Copy link</button>
          <button className="btn sm" onClick={() => void copy(invite.code, 'Code')}>Copy code</button>
          {manage && (
            <button className="btn sm ghost danger" onClick={() => { commit([{ type: 'invite', id: invite.id, patch: { revokedAt: now() } }]); notify('Invite revoked. The link and code no longer work.', 'success'); }}>
              Revoke
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export function SharingPage() {
  const house = useHouse()!;
  const me = useMe();
  const members = useList('member').filter((m) => m.status === 'active').sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const invites = useList('invite').filter((i) => !i.revokedAt && new Date(i.expiresAt).getTime() > Date.now());
  const manage = canManage(me);
  const [role, setRole] = useState<'member' | 'admin'>('member');
  const [removing, setRemoving] = useState<Member | null>(null);
  const cloud = backend().cloud;

  const invite = () => {
    const { houseId, userId } = currentIds();
    const inv: Invite = { ...base('invite', houseId, userId), code: newCode(), role, createdBy: userId, expiresAt: new Date(Date.now() + 7 * 864e5).toISOString(), revokedAt: null, uses: 0 };
    commit([{ put: inv }]);
  };

  return (
    <div className="page stack lg">
      <div>
        <h1 style={{ marginBottom: 0 }}>Share {house.name}</h1>
        <p className="muted">Everyone in the house sees the same rooms and inventory. Owners and admins manage people; members can use and edit everything else.</p>
      </div>
      {!cloud && (
        <div className="callout info small">
          <strong>This copy of HomeBox is running on this device only.</strong> Invites work between profiles in this browser (open a second tab and choose “Switch person” to try it), which is useful for testing. To share between phones and computers, connect the cloud backend — see “Backend setup” in the README.
        </div>
      )}

      <section className="card">
        <h2>People</h2>
        <ul className="list">
          {members.map((m) => (
            <li key={m.id} className="row between">
              <span><strong>{m.displayName}</strong>{m.userId === me?.userId ? ' (you)' : ''}</span>
              <span className="row">
                {manage && m.role !== 'owner' && m.userId !== me?.userId ? (
                  <>
                    <select className="input" style={{ width: 'auto', minHeight: 36 }} aria-label={`Role of ${m.displayName}`} value={m.role} onChange={(e) => commit([{ type: 'member', id: m.id, patch: { role: e.target.value as Role } }])}>
                      <option value="member">Member</option>
                      <option value="admin">Admin</option>
                    </select>
                    <button className="btn sm ghost danger" onClick={() => setRemoving(m)}>Remove</button>
                  </>
                ) : (
                  <span className="badge">{m.role === 'owner' ? 'Owner' : m.role === 'admin' ? 'Admin' : 'Member'}</span>
                )}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section className="stack">
        <h2 style={{ margin: 0 }}>Invite someone</h2>
        {manage ? (
          <div className="row">
            <div className="seg" role="group" aria-label="They join as">
              <button aria-pressed={role === 'member'} onClick={() => setRole('member')}>Member</button>
              <button aria-pressed={role === 'admin'} onClick={() => setRole('admin')}>Admin</button>
            </div>
            <button className="btn primary" onClick={invite}><Icon name="plus" /> Create invite</button>
          </div>
        ) : (
          <p className="muted small">Only owners and admins can create invites.</p>
        )}
        {invites.map((i) => <InviteCard key={i.id} invite={i} manage={manage} />)}
        {manage && invites.length === 0 && <p className="small muted">An invite gives a QR code, a link and a short code. It lasts 7 days and can be revoked at any time.</p>}
      </section>

      {removing && (
        <Confirm
          title={`Remove ${removing.displayName}?`} confirmLabel="Remove" danger onClose={() => setRemoving(null)}
          onConfirm={() => commit([{ type: 'member', id: removing.id, patch: { status: 'removed' } }])}
        >
          <p>They lose access immediately on all their devices, and changes they have not synced yet are rejected. What they already added stays in the house.</p>
        </Confirm>
      )}
    </div>
  );
}
