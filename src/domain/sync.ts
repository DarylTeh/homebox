import type { Entity, SyncEvent } from './types';

export type ApplyResult = { ok: true; entity: Entity } | { ok: false; reason: 'deleted' | 'missing' | 'invalid' };

/**
 * The single rule set for applying an event to an entity. Used for the
 * optimistic local apply, for remote events, and by the on-device backend;
 * supabase/schema.sql implements the same rules in SQL.
 *
 *  - upsert: field-level last-writer-wins in backend order. On a tombstone it
 *    is rejected unless it explicitly restores (deletedAt: null).
 *  - adjust: numeric deltas, so concurrent quantity changes all count.
 *  - delete: sets the tombstone. Tombstones win over later plain updates.
 */
export function applyEvent(current: Entity | undefined, ev: SyncEvent): ApplyResult {
  const stamp = { updatedAt: ev.createdAt, updatedBy: ev.actorId };
  if (ev.op === 'upsert') {
    if (!current) {
      const p = ev.patch as Partial<Entity>;
      if (!p.id || !p.type || !p.houseId) return { ok: false, reason: 'invalid' };
      return { ok: true, entity: { ...(p as Entity), version: ev.entityVersion ?? 1 } };
    }
    if (current.deletedAt && ev.patch.deletedAt !== null) return { ok: false, reason: 'deleted' };
    return { ok: true, entity: { ...current, ...ev.patch, ...stamp, version: ev.entityVersion ?? current.version + 1 } as Entity };
  }
  if (!current) return { ok: false, reason: 'missing' };
  if (ev.op === 'delete') {
    if (current.deletedAt) return { ok: true, entity: current };
    return { ok: true, entity: { ...current, ...stamp, deletedAt: ev.createdAt, version: ev.entityVersion ?? current.version + 1 } as Entity };
  }
  // adjust
  if (current.deletedAt) return { ok: false, reason: 'deleted' };
  const next: Record<string, unknown> = { ...current };
  for (const [k, delta] of Object.entries(ev.patch)) {
    const v = typeof next[k] === 'number' ? (next[k] as number) : 0;
    next[k] = Math.max(0, Math.round((v + Number(delta)) * 1000) / 1000);
  }
  return { ok: true, entity: { ...(next as unknown as Entity), ...stamp, version: ev.entityVersion ?? current.version + 1 } };
}

/** Retry delay for a failed push: 1s, 2s, 4s … capped at 60s, with jitter. */
export function backoffMs(attempts: number): number {
  return Math.min(60_000, 1000 * 2 ** Math.min(attempts, 6)) * (0.75 + Math.random() * 0.5);
}
