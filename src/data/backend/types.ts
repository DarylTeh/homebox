import type { Entity, House, ID, Member, SyncEvent, User } from '../../domain/types';

export type PushResult =
  | { status: 'ok'; seq: number; entityVersion: number; merged: boolean }
  | { status: 'rejected'; reason: 'forbidden' | 'deleted' | 'missing' | 'invalid'; message?: string };

export type LinkState = 'connected' | 'connecting' | 'offline';

/**
 * Everything HomeBox needs from a backend. The app only talks to this
 * interface; LocalBackend and SupabaseBackend implement it.
 */
export interface Backend {
  readonly kind: 'local' | 'supabase';
  /** True when data is shared across devices and footage can be stored remotely. */
  readonly cloud: boolean;

  /* auth */
  currentUser(): Promise<User | null>;
  /** Local: { displayName }. Supabase: { email } sends a sign-in link, { email, token } verifies a code. */
  signIn(params: { displayName?: string; email?: string; token?: string }): Promise<{ user: User | null; pending?: string }>;
  signOut(): Promise<void>;
  onAuthChange(cb: (user: User | null) => void): () => void;

  /* houses & membership */
  listHouses(): Promise<House[]>;
  createHouse(house: House, owner: Member): Promise<void>;
  redeemInvite(code: string, displayName: string): Promise<{ houseId: ID }>;

  /* events */
  /** Full current state of a house plus the seq it corresponds to. */
  snapshot(houseId: ID): Promise<{ entities: Entity[]; seq: number } | null>;
  pull(houseId: ID, afterSeq: number): Promise<SyncEvent[]>;
  /** Idempotent: pushing the same event id twice returns the original result. */
  push(event: SyncEvent): Promise<PushResult>;
  subscribe(houseId: ID, onEvent: (ev: SyncEvent) => void, onState: (s: LinkState) => void): () => void;

  /* scan assets (null when the backend cannot store them) */
  assets: {
    upload(path: string, blob: Blob): Promise<void>;
    removeAll(prefix: string): Promise<void>;
  } | null;
}

export class BackendError extends Error {
  constructor(message: string, readonly retryable = true) {
    super(message);
  }
}
