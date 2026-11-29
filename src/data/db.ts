import { openDB, type IDBPDatabase } from 'idb';
import type { Entity, EntityType, ID, OutboxEntry, SampledFrame, SyncEvent, VideoChunk } from '../domain/types';

/**
 * Local persistence (IndexedDB).
 *  entities : cached house data + local drafts, keyed by [type, id]
 *  chunks   : recorded / selected video, in small pieces so a long capture is
 *             never held in memory and survives a refresh
 *  frames   : sampled reference images
 *  outbox   : events waiting to reach the backend
 *  events   : event log (dedup of applied events; the on-device backend's log)
 *  meta     : small key/value settings (last seen seq, etc.)
 */
let dbp: Promise<IDBPDatabase> | null = null;

export function db(): Promise<IDBPDatabase> {
  if (!dbp) {
    dbp = openDB('homebox', 1, {
      upgrade(d) {
        const e = d.createObjectStore('entities', { keyPath: ['type', 'id'] });
        e.createIndex('byHouse', 'houseId');
        e.createIndex('byType', 'type');
        const c = d.createObjectStore('chunks', { keyPath: 'key' });
        c.createIndex('byMedia', 'mediaId');
        c.createIndex('byHouse', 'houseId');
        const f = d.createObjectStore('frames', { keyPath: 'id' });
        f.createIndex('byRoom', 'roomId');
        f.createIndex('byHouse', 'houseId');
        const o = d.createObjectStore('outbox', { keyPath: 'id' });
        o.createIndex('byHouse', 'houseId');
        const ev = d.createObjectStore('events', { keyPath: 'id' });
        ev.createIndex('byHouse', 'houseId');
        d.createObjectStore('meta');
      },
    });
  }
  return dbp;
}

/* ---------- entities ---------- */

export async function loadHouseEntities(houseId: ID): Promise<Entity[]> {
  return (await db()).getAllFromIndex('entities', 'byHouse', houseId);
}

export async function loadEntitiesOfType<T extends Entity>(type: EntityType): Promise<T[]> {
  return (await db()).getAllFromIndex('entities', 'byType', type);
}

export async function getEntity(type: EntityType, id: ID): Promise<Entity | undefined> {
  return (await db()).get('entities', [type, id]);
}

export async function saveEntities(list: Entity[]): Promise<void> {
  if (!list.length) return;
  const tx = (await db()).transaction('entities', 'readwrite');
  for (const e of list) void tx.store.put(e);
  await tx.done;
}

/** Removes every local trace of a house (leaving it, or being removed from it). */
export async function purgeHouse(houseId: ID): Promise<void> {
  const d = await db();
  for (const store of ['entities', 'chunks', 'frames', 'outbox', 'events'] as const) {
    const tx = d.transaction(store, 'readwrite');
    let cur = await tx.store.index('byHouse').openCursor(houseId);
    while (cur) {
      void cur.delete();
      cur = await cur.continue();
    }
    await tx.done;
  }
  await d.delete('meta', `seq:${houseId}`);
}

/* ---------- outbox & event log ---------- */

export async function putOutbox(entries: OutboxEntry[]): Promise<void> {
  const tx = (await db()).transaction('outbox', 'readwrite');
  for (const e of entries) void tx.store.put(e);
  await tx.done;
}

export async function listOutbox(houseId: ID): Promise<OutboxEntry[]> {
  const all: OutboxEntry[] = await (await db()).getAllFromIndex('outbox', 'byHouse', houseId);
  return all.sort((a, b) => a.event.createdAt.localeCompare(b.event.createdAt));
}

export async function deleteOutbox(id: ID): Promise<void> {
  await (await db()).delete('outbox', id);
}

export async function logEvent(ev: SyncEvent): Promise<void> {
  await (await db()).put('events', ev);
}

export async function hasEvent(id: ID): Promise<boolean> {
  return !!(await (await db()).getKey('events', id));
}

export async function eventsAfter(houseId: ID, seq: number): Promise<SyncEvent[]> {
  const all: SyncEvent[] = await (await db()).getAllFromIndex('events', 'byHouse', houseId);
  return all.filter((e) => (e.seq ?? 0) > seq).sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
}

export async function getMeta<T>(key: string): Promise<T | undefined> {
  return (await db()).get('meta', key);
}

export async function setMeta(key: string, value: unknown): Promise<void> {
  await (await db()).put('meta', value, key);
}

/* ---------- video chunks & frames ---------- */

export async function putChunk(chunk: VideoChunk): Promise<void> {
  await (await db()).put('chunks', chunk);
}

export async function chunksOf(mediaId: ID): Promise<VideoChunk[]> {
  const all: VideoChunk[] = await (await db()).getAllFromIndex('chunks', 'byMedia', mediaId);
  return all.sort((a, b) => a.seq - b.seq);
}

export async function mediaBlob(mediaId: ID, mime: string): Promise<Blob | null> {
  const chunks = await chunksOf(mediaId);
  if (!chunks.length) return null;
  return new Blob(chunks.map((c) => c.blob), { type: mime });
}

export async function deleteMedia(mediaId: ID): Promise<void> {
  const tx = (await db()).transaction('chunks', 'readwrite');
  let cur = await tx.store.index('byMedia').openCursor(mediaId);
  while (cur) {
    void cur.delete();
    cur = await cur.continue();
  }
  await tx.done;
}

export async function putFrame(frame: SampledFrame): Promise<void> {
  await (await db()).put('frames', frame);
}

export async function framesOfRoom(roomId: ID): Promise<SampledFrame[]> {
  const all: SampledFrame[] = await (await db()).getAllFromIndex('frames', 'byRoom', roomId);
  return all.sort((a, b) => a.tMs - b.tMs);
}

export async function deleteFramesOfSegment(roomId: ID, segmentId: ID): Promise<void> {
  const tx = (await db()).transaction('frames', 'readwrite');
  let cur = await tx.store.index('byRoom').openCursor(roomId);
  while (cur) {
    if ((cur.value as SampledFrame).segmentId === segmentId) void cur.delete();
    cur = await cur.continue();
  }
  await tx.done;
}

export async function storageEstimate(): Promise<{ usage: number; quota: number } | null> {
  if (!navigator.storage?.estimate) return null;
  const e = await navigator.storage.estimate();
  return { usage: e.usage ?? 0, quota: e.quota ?? 0 };
}
