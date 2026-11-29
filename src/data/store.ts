import { create } from 'zustand';
import {
  ENTITY_TYPES, type Entity, type EntityMap, type EntityType, type House, type ID, type Member, type OutboxEntry,
  type SyncEvent, type User,
} from '../domain/types';
import { applyEvent, backoffMs } from '../domain/sync';
import { now, uid } from '../domain/factory';
import { backend } from './backend';
import type { LinkState } from './backend/types';
import {
  deleteOutbox, getEntity, loadEntitiesOfType, getMeta, listOutbox, loadHouseEntities, purgeHouse, putOutbox, saveEntities, setMeta,
} from './db';

export type Data = { [T in EntityType]: Record<ID, EntityMap[T]> };
const emptyData = (): Data => Object.fromEntries(ENTITY_TYPES.map((t) => [t, {}])) as Data;

/** A local change. Every change becomes exactly one sync event. */
export type Change =
  | { put: Entity }
  | { type: EntityType; id: ID; patch: Record<string, unknown> }
  | { type: EntityType; id: ID; remove: true }
  | { type: EntityType; id: ID; adjust: Record<string, number> };

export interface Notice {
  id: ID;
  kind: 'info' | 'success' | 'warn' | 'error';
  text: string;
  actionLabel?: string;
  action?: () => void;
}

interface UndoEntry {
  label: string;
  changes: Change[];
}

interface State {
  ready: boolean;
  user: User | null;
  houses: House[];
  houseId: ID | null;
  data: Data;
  link: LinkState;
  online: boolean;
  pending: number;
  notices: Notice[];
  undoStack: UndoEntry[];
  redoStack: UndoEntry[];
}

export const useStore = create<State>(() => ({
  ready: false, user: null, houses: [], houseId: null, data: emptyData(), link: 'connecting',
  online: typeof navigator === 'undefined' ? true : navigator.onLine, pending: 0, notices: [], undoStack: [], redoStack: [],
}));

const get = useStore.getState;
const set = useStore.setState;

const clientId = (() => {
  try {
    let id = sessionStorage.getItem('hb.client');
    if (!id) sessionStorage.setItem('hb.client', (id = uid()));
    return id;
  } catch {
    return uid();
  }
})();

/** Serialises IndexedDB writes so reads after `await persisted()` see them. */
let persistQueue: Promise<unknown> = Promise.resolve();
const persist = (fn: () => Promise<unknown>) => {
  persistQueue = persistQueue.then(fn).catch((e) => console.error('persist failed', e));
};
const persisted = () => persistQueue;

/** Events created here that the backend has not acknowledged yet. */
const pendingEvents = new Map<ID, SyncEvent>();
let unsubscribe: (() => void) | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

/* ---------- notices ---------- */

export function notify(text: string, kind: Notice['kind'] = 'info', actionLabel?: string, action?: () => void): void {
  const n: Notice = { id: uid(), kind, text, actionLabel, action };
  set((s) => ({ notices: [...s.notices.slice(-3), n] }));
  setTimeout(() => dismiss(n.id), action ? 9000 : 5000);
}

export function dismiss(id: ID): void {
  set((s) => ({ notices: s.notices.filter((n) => n.id !== id) }));
}

/* ---------- start-up & auth ---------- */

export async function init(): Promise<void> {
  const be = backend();
  window.addEventListener('online', () => {
    set({ online: true });
    void catchUp().then(flush);
  });
  window.addEventListener('offline', () => set({ online: false }));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void catchUp().then(flush);
  });
  be.onAuthChange((user) => {
    const prev = get().user;
    if (prev?.id === user?.id) return;
    set({ user });
    if (!user) closeHouse();
    void refreshHouses();
  });
  let user: User | null = null;
  try {
    user = await be.currentUser();
  } catch (e) {
    console.warn('auth check failed', e);
  }
  set({ user });
  if (user) await refreshHouses();
  set({ ready: true });
}

export async function refreshHouses(): Promise<void> {
  if (!get().user) {
    set({ houses: [] });
    return;
  }
  try {
    const houses = await backend().listHouses();
    set({ houses: houses.sort((a, b) => a.name.localeCompare(b.name)) });
  } catch (e) {
    // Offline with a cloud backend: fall back to whatever is cached here.
    const cached = (await loadEntitiesOfType<House>('house')).filter((h) => !h.deletedAt);
    set({ houses: cached });
  }
}

export async function signOut(): Promise<void> {
  closeHouse();
  await backend().signOut();
  set({ user: null, houses: [] });
}

/* ---------- houses ---------- */

export async function createHouse(house: House, owner: Member): Promise<void> {
  await backend().createHouse(house, owner);
  await saveEntities([{ ...house, version: 1 }, { ...owner, version: 1 }]);
  await setMeta(`seq:${house.id}`, 0);
  await refreshHouses();
}

export async function openHouse(houseId: ID): Promise<boolean> {
  if (get().houseId === houseId) return true;
  closeHouse();
  const be = backend();
  let entities = await loadHouseEntities(houseId);
  const lastSeq = await getMeta<number>(`seq:${houseId}`);
  if (be.cloud && lastSeq === undefined) {
    try {
      const snap = await be.snapshot(houseId);
      if (snap) {
        await saveEntities(snap.entities);
        await setMeta(`seq:${houseId}`, snap.seq);
        entities = snap.entities;
      }
    } catch (e) {
      if (!entities.length) {
        notify('Could not load this house. Check your connection and try again.', 'error');
        return false;
      }
    }
  }
  if (!entities.some((e) => e.type === 'house' && e.id === houseId)) return false;
  const data = emptyData();
  for (const e of entities) (data[e.type] as Record<ID, Entity>)[e.id] = e;
  pendingEvents.clear();
  for (const o of await listOutbox(houseId)) pendingEvents.set(o.id, o.event);
  set({ houseId, data, pending: pendingEvents.size, undoStack: [], redoStack: [] });
  try {
    localStorage.setItem('hb.house', houseId);
  } catch { /* private mode */ }
  unsubscribe = be.subscribe(houseId, (ev) => void receive(ev), (link) => {
    const was = get().link;
    set({ link });
    if (link === 'connected' && was !== 'connected') void catchUp().then(flush);
  });
  void catchUp().then(flush);
  return true;
}

export function closeHouse(): void {
  unsubscribe?.();
  unsubscribe = null;
  if (retryTimer) clearTimeout(retryTimer);
  pendingEvents.clear();
  set({ houseId: null, data: emptyData(), pending: 0, undoStack: [], redoStack: [] });
}

async function leaveHouse(houseId: ID, message: string): Promise<void> {
  if (get().houseId === houseId) closeHouse();
  // With the on-device backend the cache is the shared source of truth for every profile in
  // this browser, so only a cloud-backed copy is wiped.
  if (backend().cloud) await purgeHouse(houseId);
  notify(message, 'warn');
  await refreshHouses();
}

/* ---------- committing changes ---------- */

function describe(ch: Change): { type: EntityType; id: ID } {
  return 'put' in ch ? { type: ch.put.type, id: ch.put.id } : { type: ch.type, id: ch.id };
}

function toEvent(ch: Change, cur: Entity | undefined, houseId: ID, actorId: ID): SyncEvent {
  const { type, id } = describe(ch);
  const common = { id: uid(), houseId, entityType: type, entityId: id, baseVersion: cur?.version ?? 0, actorId, clientId, createdAt: now() };
  if ('put' in ch) return { ...common, op: 'upsert', patch: ch.put as unknown as Record<string, unknown> };
  if ('patch' in ch) return { ...common, op: 'upsert', patch: ch.patch };
  if ('adjust' in ch) return { ...common, op: 'adjust', patch: ch.adjust };
  return { ...common, op: 'delete', patch: {} };
}

function invert(ch: Change, cur: Entity | undefined): Change | null {
  const { type, id } = describe(ch);
  if ('put' in ch) return cur ? { put: cur } : { type, id, remove: true };
  if (!cur) return null;
  if ('patch' in ch) {
    const old: Record<string, unknown> = {};
    for (const k of Object.keys(ch.patch)) old[k] = (cur as unknown as Record<string, unknown>)[k] ?? null;
    return { type, id, patch: old };
  }
  if ('adjust' in ch) return { type, id, adjust: Object.fromEntries(Object.entries(ch.adjust).map(([k, v]) => [k, -v])) };
  return { type, id, patch: { deletedAt: null } };
}

function withEntity(data: Data, e: Entity): Data {
  return { ...data, [e.type]: { ...data[e.type], [e.id]: e } } as Data;
}

function syncHouseList(e: Entity): void {
  if (e.type !== 'house') return;
  set((s) => ({ houses: e.deletedAt ? s.houses.filter((h) => h.id !== e.id) : s.houses.map((h) => (h.id === e.id ? (e as House) : h)) }));
}

/** Applies changes locally, queues them for the backend, returns the inverse changes. */
function apply(changes: Change[]): Change[] {
  const s = get();
  if (!s.houseId || !s.user) return [];
  let data = s.data;
  const touched: Entity[] = [];
  const entries: OutboxEntry[] = [];
  const inverse: Change[] = [];
  for (const ch of changes) {
    const { type, id } = describe(ch);
    const cur = data[type][id] as Entity | undefined;
    const ev = toEvent(ch, cur, s.houseId, s.user.id);
    const r = applyEvent(cur, ev);
    if (!r.ok) continue;
    const inv = invert(ch, cur);
    if (inv) inverse.unshift(inv);
    data = withEntity(data, r.entity);
    touched.push(r.entity);
    pendingEvents.set(ev.id, ev);
    entries.push({ id: ev.id, houseId: s.houseId, event: ev, attempts: 0, nextAttemptAt: 0, inverse: inv } as OutboxEntry & { inverse: Change | null });
  }
  if (!touched.length) return [];
  set({ data, pending: pendingEvents.size });
  touched.forEach(syncHouseList);
  persist(async () => {
    await saveEntities(touched);
    await putOutbox(entries);
    for (const e of entries) await setMeta(`ap:${e.id}`, 1);
  });
  void flush();
  return inverse;
}

/**
 * Commit changes. Pass `undo` (a short label) to make the change undoable;
 * undo is itself a new, compensating set of events.
 */
export function commit(changes: Change[], opts: { undo?: string } = {}): void {
  const inverse = apply(changes);
  if (opts.undo && inverse.length) {
    set((s) => ({ undoStack: [...s.undoStack.slice(-49), { label: opts.undo!, changes: inverse }], redoStack: [] }));
  }
}

export function undo(): void {
  const s = get();
  const entry = s.undoStack[s.undoStack.length - 1];
  if (!entry) return;
  const inverse = apply(entry.changes);
  set((st) => ({ undoStack: st.undoStack.slice(0, -1), redoStack: [...st.redoStack, { label: entry.label, changes: inverse }] }));
  notify(`Undid: ${entry.label}`, 'info');
}

export function redo(): void {
  const s = get();
  const entry = s.redoStack[s.redoStack.length - 1];
  if (!entry) return;
  const inverse = apply(entry.changes);
  set((st) => ({ redoStack: st.redoStack.slice(0, -1), undoStack: [...st.undoStack, { label: entry.label, changes: inverse }] }));
}

/* ---------- outbox ---------- */

let flushing = false;
/** A commit arrived while a flush was running: go round again when it ends. */
let flushAgain = false;

/** Pushes queued events in order. Stops at the first failure and retries with backoff. */
export async function flush(): Promise<void> {
  if (flushing) {
    flushAgain = true;
    return;
  }
  const houseId = get().houseId;
  if (!houseId) return;
  flushing = true;
  flushAgain = false;
  try {
    await persisted();
    const entries = (await listOutbox(houseId)).filter(
      // Own events, plus events orphaned by a tab that has gone away.
      (e) => e.event.clientId === clientId || Date.now() - new Date(e.event.createdAt).getTime() > 120_000,
    );
    for (const entry of entries) {
      if (get().houseId !== houseId) return;
      if (entry.nextAttemptAt > Date.now()) {
        scheduleRetry(entry.nextAttemptAt - Date.now());
        break;
      }
      try {
        const r = await backend().push(entry.event);
        await deleteOutbox(entry.id);
        pendingEvents.delete(entry.id);
        if (r.status === 'ok') {
          if (r.merged) notify('Someone else changed the same thing. Both changes were merged.', 'info');
          adoptVersion(entry.event, r.entityVersion);
        } else {
          await rollback(entry as OutboxEntry & { inverse?: Change | null });
          if (r.reason === 'forbidden' && /member/i.test(r.message ?? '')) {
            await leaveHouse(houseId, 'You no longer have access to this house.');
            return;
          }
          notify(r.message ?? (r.reason === 'deleted' ? 'That was deleted by someone else, so your change was not applied.' : 'A change could not be saved and was reverted.'), 'warn');
        }
      } catch (e) {
        entry.attempts += 1;
        entry.nextAttemptAt = Date.now() + backoffMs(entry.attempts);
        entry.lastError = e instanceof Error ? e.message : String(e);
        await putOutbox([entry]);
        scheduleRetry(entry.nextAttemptAt - Date.now());
        break;
      }
    }
  } finally {
    flushing = false;
    set({ pending: pendingEvents.size });
    if (flushAgain) void flush();
  }
}

function scheduleRetry(ms: number): void {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = setTimeout(() => void flush(), Math.max(500, ms));
}

function hasPendingFor(type: EntityType, id: ID): boolean {
  for (const ev of pendingEvents.values()) if (ev.entityType === type && ev.entityId === id) return true;
  return false;
}

function adoptVersion(ev: SyncEvent, version: number): void {
  if (!version || hasPendingFor(ev.entityType, ev.entityId)) return;
  const cur = get().data[ev.entityType][ev.entityId] as Entity | undefined;
  if (!cur || cur.version === version) return;
  const next = { ...cur, version } as Entity;
  set((s) => ({ data: withEntity(s.data, next) }));
  persist(() => saveEntities([next]));
}

async function rollback(entry: { event: SyncEvent; inverse?: Change | null }): Promise<void> {
  const inv = entry.inverse;
  if (!inv) return;
  const s = get();
  const { type, id } = describe(inv);
  const cur = s.data[type][id] as Entity | undefined;
  const r = applyEvent(cur, toEvent(inv, cur, entry.event.houseId, entry.event.actorId));
  if (!r.ok) return;
  set({ data: withEntity(s.data, r.entity) });
  syncHouseList(r.entity);
  persist(() => saveEntities([r.entity]));
}

/* ---------- receiving ---------- */

async function catchUp(): Promise<void> {
  const houseId = get().houseId;
  if (!houseId) return;
  try {
    const after = (await getMeta<number>(`seq:${houseId}`)) ?? 0;
    const events = await backend().pull(houseId, after);
    for (const ev of events) await receive(ev);
  } catch {
    /* offline: the subscription / next retry will catch up */
  }
}

/** Handles an event broadcast by the backend. Safe to call twice for the same event. */
export async function receive(ev: SyncEvent): Promise<void> {
  if (ev.houseId !== get().houseId) return;
  await persisted();
  if (ev.seq) {
    const last = (await getMeta<number>(`seq:${ev.houseId}`)) ?? 0;
    if (ev.seq > last) await setMeta(`seq:${ev.houseId}`, ev.seq);
  }
  let entity: Entity | undefined;
  if (await getMeta(`ap:${ev.id}`)) {
    // Already applied to the cache (by this tab or another): refresh memory from it.
    entity = await getEntity(ev.entityType, ev.entityId);
    if (!entity) return;
    if (ev.entityVersion && !hasPendingFor(ev.entityType, ev.entityId) && entity.version !== ev.entityVersion) {
      entity = { ...entity, version: ev.entityVersion } as Entity;
      await saveEntities([entity]);
    }
    if (hasPendingFor(ev.entityType, ev.entityId)) return; // memory is ahead of the cache
  } else {
    const cur = get().data[ev.entityType][ev.entityId] as Entity | undefined;
    const r = applyEvent(cur, ev);
    await setMeta(`ap:${ev.id}`, 1);
    if (!r.ok) return;
    entity = r.entity;
    // Rebase: our unacknowledged edits will reach the backend after this event, so they still win.
    for (const p of pendingEvents.values()) {
      if (p.entityType === ev.entityType && p.entityId === ev.entityId && p.op === 'upsert') entity = { ...entity, ...p.patch } as Entity;
    }
    await saveEntities([entity]);
    announce(ev, entity, cur);
  }
  if (ev.houseId !== get().houseId) return;
  const final = entity;
  set((s) => ({ data: withEntity(s.data, final) }));
  syncHouseList(final);
  // Membership removed on another device.
  const me = get().user;
  if (final.type === 'member' && me && final.userId === me.id && (final.status === 'removed' || final.deletedAt)) {
    await leaveHouse(ev.houseId, 'You were removed from this house.');
  }
}

/** Short, non-blocking notice for changes made by other people. No inventory details. */
let lastAnnounce = 0;
function announce(ev: SyncEvent, entity: Entity, before: Entity | undefined): void {
  if (ev.actorId === get().user?.id) return;
  if (Date.now() - lastAnnounce < 4000) return;
  const who = Object.values(get().data.member).find((m) => m.userId === ev.actorId)?.displayName ?? 'Someone';
  let text: string | null = null;
  if (entity.type === 'room' && before) text = `${who} updated ${entity.name}.`;
  else if (entity.type === 'item') text = `${who} updated the inventory.`;
  else if (entity.type === 'member' && !before) text = `${entity.displayName} joined the house.`;
  if (text) {
    lastAnnounce = Date.now();
    notify(text, 'info');
  }
}

/* ---------- helpers for components ---------- */

export const currentIds = (): { houseId: ID; userId: ID } => {
  const s = get();
  if (!s.houseId || !s.user) throw new Error('No house is open');
  return { houseId: s.houseId, userId: s.user.id };
};

export const getData = (): Data => get().data;
