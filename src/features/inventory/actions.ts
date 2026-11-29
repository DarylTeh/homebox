import type { ID, Item, Movement } from '../../domain/types';
import { base, makeItem, now } from '../../domain/factory';
import type { ParsedEntry } from '../../domain/quickAdd';
import { commit, currentIds, getData, notify, undo, useStore, type Change } from '../../data/store';

function movement(item: Pick<Item, 'id' | 'name'>, kind: Movement['kind'], from: ID | null, to: ID | null, qtyBefore: number, qtyAfter: number): Change {
  const { houseId, userId } = currentIds();
  const me = Object.values(getData().member).find((m) => m.userId === userId);
  const m: Movement = {
    ...base('movement', houseId, userId),
    itemId: item.id, itemName: item.name, kind, actorId: userId, actorName: me?.displayName ?? useStore.getState().user?.displayName ?? 'Someone',
    from, to, qtyBefore, qtyAfter, at: now(),
  };
  return { put: m };
}

export interface ReviewedEntry extends ParsedEntry {
  /** Add the quantity to this existing item instead of creating a new one. */
  mergeInto: ID | null;
  locationId: ID | null;
}

export function addEntries(entries: ReviewedEntry[]): void {
  const { houseId, userId } = currentIds();
  const changes: Change[] = [];
  for (const e of entries) {
    const existing = e.mergeInto ? getData().item[e.mergeInto] : null;
    if (existing && !existing.deletedAt) {
      // A delta, so two people adding at once both count.
      changes.push({ type: 'item', id: existing.id, adjust: { qty: e.qty } });
      changes.push(movement(existing, 'adjust', existing.locationId, existing.locationId, existing.qty, existing.qty + e.qty));
    } else {
      const item = makeItem(houseId, userId, { name: e.name, qty: e.qty, unit: e.unit, qtyKind: e.qtyKind, locationId: e.locationId });
      changes.push({ put: item });
      changes.push(movement(item, 'add', null, e.locationId, 0, e.qty));
    }
  }
  commit(changes, { undo: `Add ${entries.length} item${entries.length === 1 ? '' : 's'}` });
  notify(`Added ${entries.length} item${entries.length === 1 ? '' : 's'}.`, 'success', 'Undo', undo);
}

export const stepFor = (item: Item): number => {
  if (item.qtyKind === 'count') return 1;
  if (['g', 'ml', 'mg'].includes(item.unit)) return 50;
  if (['kg', 'l'].includes(item.unit)) return 0.5;
  return 1;
};

export function adjustQty(item: Item, delta: number): void {
  const after = Math.max(0, Math.round((item.qty + delta) * 1000) / 1000);
  if (after === item.qty) return;
  commit(
    [{ type: 'item', id: item.id, adjust: { qty: after - item.qty } }, movement(item, 'adjust', item.locationId, item.locationId, item.qty, after)],
    { undo: `Change ${item.name} quantity` },
  );
  if (after === 0) notify(`${item.name} is out — added to the restock list.`, 'info', 'Undo', undo);
}

export function moveItem(item: Item, to: ID | null, toLabel: string): void {
  if (item.locationId === to) return;
  commit(
    [{ type: 'item', id: item.id, patch: { locationId: to } }, movement(item, 'move', item.locationId, to, item.qty, item.qty)],
    { undo: `Move ${item.name}` },
  );
  notify(`Moved ${item.name} to ${toLabel}.`, 'success', 'Undo', undo);
}

export function removeItem(item: Item): void {
  commit(
    [{ type: 'item', id: item.id, remove: true }, movement(item, 'remove', item.locationId, null, item.qty, 0)],
    { undo: `Delete ${item.name}` },
  );
  notify(`Deleted ${item.name}.`, 'info', 'Undo', undo);
}

export function saveItem(item: Item, patch: Partial<Item>): void {
  const changes: Change[] = [{ type: 'item', id: item.id, patch: patch as Record<string, unknown> }];
  if (patch.qty !== undefined && patch.qty !== item.qty) changes.push(movement({ id: item.id, name: patch.name ?? item.name }, 'adjust', item.locationId, item.locationId, item.qty, patch.qty));
  commit(changes, { undo: `Edit ${item.name}` });
}
