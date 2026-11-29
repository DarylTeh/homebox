import type { Entity, House, ID, Invite, Member, SyncEvent, User } from '../../domain/types';
import { base, now, uid } from '../../domain/factory';
import { eventsAfter, getEntity, getMeta, loadEntitiesOfType, loadHouseEntities, logEvent, saveEntities, setMeta, db } from '../db';
import { applyEvent } from '../../domain/sync';
import { BackendError, type Backend, type LinkState, type PushResult } from './types';

/**
 * On-device backend. Implements the same protocol as the cloud backend
 * (authorisation, ordered event log, broadcast to subscribers) entirely in
 * the browser, so HomeBox runs with no account and no network.
 *
 * "Devices" here are browser tabs: events are broadcast over a
 * BroadcastChannel. Profiles are per-tab (sessionStorage), so two tabs can be
 * two different people for trying out sharing. Nothing leaves the browser.
 */
const USERS_KEY = 'hb.users';
const CURRENT_KEY = 'hb.user';

function users(): User[] {
  try {
    return JSON.parse(localStorage.getItem(USERS_KEY) ?? '[]');
  } catch {
    return [];
  }
}

export class LocalBackend implements Backend {
  readonly kind = 'local' as const;
  readonly cloud = false;
  readonly assets = null;
  private channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('homebox-events') : null;
  private authListeners = new Set<(u: User | null) => void>();

  async currentUser(): Promise<User | null> {
    const id = sessionStorage.getItem(CURRENT_KEY) ?? localStorage.getItem(CURRENT_KEY);
    return users().find((u) => u.id === id) ?? null;
  }

  async signIn(params: { displayName?: string }): Promise<{ user: User | null }> {
    const name = params.displayName?.trim();
    if (!name) throw new BackendError('Enter a name.', false);
    const all = users();
    let user = all.find((u) => u.displayName.toLowerCase() === name.toLowerCase());
    if (!user) {
      user = { id: uid(), displayName: name };
      localStorage.setItem(USERS_KEY, JSON.stringify([...all, user]));
    }
    sessionStorage.setItem(CURRENT_KEY, user.id);
    localStorage.setItem(CURRENT_KEY, user.id);
    this.authListeners.forEach((cb) => cb(user!));
    return { user };
  }

  async signOut(): Promise<void> {
    sessionStorage.removeItem(CURRENT_KEY);
    localStorage.removeItem(CURRENT_KEY);
    this.authListeners.forEach((cb) => cb(null));
  }

  onAuthChange(cb: (u: User | null) => void): () => void {
    this.authListeners.add(cb);
    return () => this.authListeners.delete(cb);
  }

  private async membership(houseId: ID, userId: ID): Promise<Member | null> {
    const all = (await loadHouseEntities(houseId)) as Entity[];
    return (all.find((e) => e.type === 'member' && (e as Member).userId === userId && !e.deletedAt) as Member) ?? null;
  }

  async listHouses(): Promise<House[]> {
    const me = await this.currentUser();
    if (!me) return [];
    const members = await loadEntitiesOfType<Member>('member');
    const mine = new Set(members.filter((m) => m.userId === me.id && m.status === 'active' && !m.deletedAt).map((m) => m.houseId));
    const houses = await loadEntitiesOfType<House>('house');
    return houses.filter((h) => mine.has(h.id) && !h.deletedAt);
  }

  async createHouse(house: House, owner: Member): Promise<void> {
    await saveEntities([{ ...house, version: 1 }, { ...owner, version: 1 }]);
  }

  async redeemInvite(code: string, displayName: string): Promise<{ houseId: ID }> {
    const me = await this.currentUser();
    if (!me) throw new BackendError('Sign in first.', false);
    const invites = await loadEntitiesOfType<Invite>('invite');
    const invite = invites.find((i) => i.code === code.trim().toUpperCase() && !i.deletedAt);
    if (!invite) throw new BackendError('That invite code was not found on this device.', false);
    if (invite.revokedAt) throw new BackendError('That invite has been revoked.', false);
    if (new Date(invite.expiresAt).getTime() < Date.now()) throw new BackendError('That invite has expired.', false);
    const existing = await this.membership(invite.houseId, me.id);
    const member: Member = existing
      ? { ...existing, status: 'active', role: existing.role === 'owner' ? 'owner' : invite.role, displayName }
      : { ...base('member', invite.houseId, me.id), userId: me.id, displayName, role: invite.role, status: 'active' };
    // Membership changes go through the event log like everything else.
    await this.accept({
      id: uid(), houseId: invite.houseId, entityType: 'member', entityId: member.id, op: 'upsert',
      patch: member as unknown as Record<string, unknown>, baseVersion: existing?.version ?? 0, actorId: me.id, clientId: 'invite', createdAt: now(),
    }, true);
    await this.accept({
      id: uid(), houseId: invite.houseId, entityType: 'invite', entityId: invite.id, op: 'upsert',
      patch: { uses: invite.uses + 1 }, baseVersion: invite.version, actorId: me.id, clientId: 'invite', createdAt: now(),
    }, true);
    return { houseId: invite.houseId };
  }

  async snapshot(): Promise<null> {
    return null; // the local cache is the source of truth
  }

  async pull(houseId: ID, afterSeq: number): Promise<SyncEvent[]> {
    return eventsAfter(houseId, afterSeq);
  }

  async push(event: SyncEvent): Promise<PushResult> {
    const me = await this.currentUser();
    if (!me || me.id !== event.actorId) return { status: 'rejected', reason: 'forbidden', message: 'Not signed in.' };
    const member = await this.membership(event.houseId, me.id);
    if (!member || member.status !== 'active') return { status: 'rejected', reason: 'forbidden', message: 'You are no longer a member of this house.' };
    const privileged = event.entityType === 'member' || event.entityType === 'invite' || (event.entityType === 'house' && event.op === 'delete');
    // A member may still leave: set their own membership to "removed".
    const leaving = event.entityType === 'member' && event.entityId === member.id && event.op === 'upsert' && event.patch.status === 'removed';
    if (privileged && member.role === 'member' && !leaving) return { status: 'rejected', reason: 'forbidden', message: 'Only owners and admins can do that.' };
    return this.accept(event, false);
  }

  /**
   * Persist + order + broadcast. The originating tab has already applied the
   * change to the shared cache optimistically; `applyHere` is for events the
   * backend itself creates (invite redemption).
   */
  private async accept(event: SyncEvent, applyHere: boolean): Promise<PushResult> {
    const d = await db();
    const existing: SyncEvent | undefined = await d.get('events', event.id);
    if (existing?.seq) return { status: 'ok', seq: existing.seq, entityVersion: existing.entityVersion ?? 0, merged: false };
    const seq = ((await getMeta<number>(`srvseq:${event.houseId}`)) ?? 0) + 1;
    await setMeta(`srvseq:${event.houseId}`, seq);
    const current = await getEntity(event.entityType, event.entityId);
    let entityVersion = current?.version ?? 1;
    if (applyHere) {
      const r = applyEvent(current, event);
      if (r.ok) {
        await saveEntities([r.entity]);
        entityVersion = r.entity.version;
      }
    }
    const stored: SyncEvent = { ...event, seq, entityVersion };
    await logEvent(stored);
    this.channel?.postMessage(stored);
    return { status: 'ok', seq, entityVersion, merged: false };
  }

  subscribe(houseId: ID, onEvent: (ev: SyncEvent) => void, onState: (s: LinkState) => void): () => void {
    if (!this.channel) {
      onState('connected');
      return () => {};
    }
    const handler = (m: MessageEvent<SyncEvent>) => {
      if (m.data?.houseId === houseId) onEvent(m.data);
    };
    this.channel.addEventListener('message', handler);
    onState('connected');
    return () => this.channel?.removeEventListener('message', handler);
  }
}
