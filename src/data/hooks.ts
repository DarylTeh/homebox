import { useMemo } from 'react';
import type { EntityMap, EntityType, House, Member, ScanSession } from '../domain/types';
import { layoutHouse } from '../domain/geometry';
import { setupIssues, type SetupInput } from '../domain/validation';
import { buildIndex } from '../domain/search';
import { useStore } from './store';

/** Live (non-deleted) entities of one type. */
export function useList<T extends EntityType>(type: T): EntityMap[T][] {
  const map = useStore((s) => s.data[type]);
  return useMemo(() => (Object.values(map) as EntityMap[T][]).filter((e) => !e.deletedAt), [map]);
}

export function useHouse(): House | null {
  return useStore((s) => (s.houseId ? s.data.house[s.houseId] ?? null : null));
}

export function useMe(): Member | null {
  const members = useList('member');
  const userId = useStore((s) => s.user?.id);
  return useMemo(() => members.find((m) => m.userId === userId && m.status === 'active') ?? null, [members, userId]);
}

export const canManage = (m: Member | null): boolean => m?.role === 'owner' || m?.role === 'admin';

/** The house model with everything derived from it: plan layout, setup issues, search index. */
export function useModel() {
  const house = useHouse();
  const roomsRaw = useList('room');
  const connections = useList('connection');
  const segments = useList('segment');
  const sessions = useList('scanSession');
  const objects = useList('storageObject');
  const locations = useList('location');
  const items = useList('item');

  const rooms = useMemo(() => [...roomsRaw].sort((a, b) => a.order - b.order), [roomsRaw]);
  const session: ScanSession | null = useMemo(
    () => sessions.find((s) => s.id === house?.setup.sessionId) ?? null,
    [sessions, house?.setup.sessionId],
  );
  const layout = useMemo(() => layoutHouse(rooms, connections), [rooms, connections]);
  const input: SetupInput | null = useMemo(
    () => (house ? { house, session, rooms, connections, segments, objects, locations } : null),
    [house, session, rooms, connections, segments, objects, locations],
  );
  const issues = useMemo(() => (input ? setupIssues(input, layout) : []), [input, layout]);
  const index = useMemo(() => buildIndex(rooms, objects, locations), [rooms, objects, locations]);

  return { house, rooms, connections, segments, session, objects, locations, items, layout, issues, input, index };
}

export type Model = ReturnType<typeof useModel>;
