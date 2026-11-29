import type { SupabaseClient, User as SbUser } from '@supabase/supabase-js';
import type { Entity, House, ID, Member, SyncEvent, User } from '../../domain/types';
import { BackendError, type Backend, type LinkState, type PushResult } from './types';

/**
 * Supabase adapter: Auth (email sign-in link / code), Postgres with
 * row-level security, Realtime, and Storage. See supabase/schema.sql.
 *
 * Only the project URL and the anon (public) key are used. All authorisation
 * is enforced server-side by RLS policies and the push_event function; the
 * browser bundle contains no privileged key.
 */
const toUser = (u: SbUser | null | undefined): User | null =>
  u ? { id: u.id, email: u.email ?? undefined, displayName: (u.user_metadata?.display_name as string) || u.email?.split('@')[0] || 'Member' } : null;

interface EventRow {
  seq: number; id: string; house_id: string; entity_type: string; entity_id: string; op: string;
  patch: Record<string, unknown>; base_version: number; entity_version: number; merged: boolean;
  actor_id: string; client_id: string; created_at: string;
}

const fromRow = (r: EventRow): SyncEvent => ({
  id: r.id, houseId: r.house_id, entityType: r.entity_type as SyncEvent['entityType'], entityId: r.entity_id,
  op: r.op as SyncEvent['op'], patch: r.patch, baseVersion: r.base_version, actorId: r.actor_id, clientId: r.client_id,
  createdAt: r.created_at, seq: Number(r.seq), entityVersion: r.entity_version, merged: r.merged,
});

export class SupabaseBackend implements Backend {
  readonly kind = 'supabase' as const;
  readonly cloud = true;
  private clientP: Promise<SupabaseClient>;

  constructor(url: string, anonKey: string, private redirectTo: string) {
    // Loaded on demand so the on-device build path does not pay for it.
    this.clientP = import('@supabase/supabase-js').then((m) =>
      m.createClient(url, anonKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } }),
    );
  }

  private fail(error: { message: string; code?: string } | null, retryable = true): void {
    if (error) throw new BackendError(error.message, retryable);
  }

  async currentUser(): Promise<User | null> {
    const sb = await this.clientP;
    const { data } = await sb.auth.getSession();
    return toUser(data.session?.user);
  }

  async signIn(params: { email?: string; token?: string; displayName?: string }): Promise<{ user: User | null; pending?: string }> {
    const sb = await this.clientP;
    if (!params.email) throw new BackendError('Enter your email address.', false);
    if (params.token) {
      const { data, error } = await sb.auth.verifyOtp({ email: params.email, token: params.token.trim(), type: 'email' });
      this.fail(error, false);
      return { user: toUser(data.user) };
    }
    const { error } = await sb.auth.signInWithOtp({
      email: params.email,
      options: { emailRedirectTo: this.redirectTo, data: params.displayName ? { display_name: params.displayName } : undefined },
    });
    this.fail(error, false);
    return { user: null, pending: 'Check your email for a sign-in link or code.' };
  }

  async signOut(): Promise<void> {
    await (await this.clientP).auth.signOut();
  }

  onAuthChange(cb: (u: User | null) => void): () => void {
    let stop = () => {};
    void this.clientP.then((sb) => {
      const { data } = sb.auth.onAuthStateChange((_e, session) => cb(toUser(session?.user)));
      stop = () => data.subscription.unsubscribe();
    });
    return () => stop();
  }

  async listHouses(): Promise<House[]> {
    const sb = await this.clientP;
    // RLS returns only houses the caller is an active member of.
    const { data, error } = await sb.from('entities').select('data').eq('type', 'house').is('deleted_at', null);
    this.fail(error);
    return (data ?? []).map((r) => r.data as House);
  }

  async createHouse(house: House, owner: Member): Promise<void> {
    const sb = await this.clientP;
    const { error } = await sb.rpc('create_house', { p_house: house, p_owner: owner });
    this.fail(error);
  }

  async redeemInvite(code: string, displayName: string): Promise<{ houseId: ID }> {
    const sb = await this.clientP;
    const { data, error } = await sb.rpc('redeem_invite', { p_code: code.trim().toUpperCase(), p_display_name: displayName });
    this.fail(error, false);
    return { houseId: data as string };
  }

  async snapshot(houseId: ID): Promise<{ entities: Entity[]; seq: number }> {
    const sb = await this.clientP;
    // Read the high-water mark first: anything newer is fetched again by pull().
    const head = await sb.from('events').select('seq').eq('house_id', houseId).order('seq', { ascending: false }).limit(1);
    this.fail(head.error);
    const entities: Entity[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await sb.from('entities').select('data').eq('house_id', houseId).range(from, from + 999);
      this.fail(error);
      entities.push(...(data ?? []).map((r) => r.data as Entity));
      if (!data || data.length < 1000) break;
    }
    return { entities, seq: Number(head.data?.[0]?.seq ?? 0) };
  }

  async pull(houseId: ID, afterSeq: number): Promise<SyncEvent[]> {
    const sb = await this.clientP;
    const out: SyncEvent[] = [];
    let cursor = afterSeq;
    for (;;) {
      const { data, error } = await sb.from('events').select('*').eq('house_id', houseId).gt('seq', cursor).order('seq').limit(500);
      this.fail(error);
      const rows = (data ?? []) as EventRow[];
      out.push(...rows.map(fromRow));
      if (rows.length < 500) break;
      cursor = Number(rows[rows.length - 1].seq);
    }
    return out;
  }

  async push(event: SyncEvent): Promise<PushResult> {
    const sb = await this.clientP;
    const { data, error } = await sb.rpc('push_event', { p_event: event });
    if (error) {
      // 42501 = insufficient privilege (raised by the function / RLS).
      if (error.code === '42501') return { status: 'rejected', reason: 'forbidden', message: error.message };
      throw new BackendError(error.message);
    }
    return data as PushResult;
  }

  subscribe(houseId: ID, onEvent: (ev: SyncEvent) => void, onState: (s: LinkState) => void): () => void {
    let stop = () => {};
    onState('connecting');
    void this.clientP.then((sb) => {
      const ch = sb
        .channel(`house:${houseId}`)
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'events', filter: `house_id=eq.${houseId}` }, (payload) =>
          onEvent(fromRow(payload.new as EventRow)),
        )
        .subscribe((status) => onState(status === 'SUBSCRIBED' ? 'connected' : status === 'CLOSED' || status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' ? 'offline' : 'connecting'));
      stop = () => void sb.removeChannel(ch);
    });
    return () => stop();
  }

  assets = {
    upload: async (path: string, blob: Blob): Promise<void> => {
      const sb = await this.clientP;
      const { error } = await sb.storage.from('scans').upload(path, blob, { upsert: true, contentType: blob.type || 'application/octet-stream' });
      this.fail(error);
    },
    removeAll: async (prefix: string): Promise<void> => {
      const sb = await this.clientP;
      const walk = async (dir: string): Promise<string[]> => {
        const { data, error } = await sb.storage.from('scans').list(dir, { limit: 1000 });
        this.fail(error);
        const files: string[] = [];
        for (const f of data ?? []) {
          if (f.id === null) files.push(...(await walk(`${dir}/${f.name}`)));
          else files.push(`${dir}/${f.name}`);
        }
        return files;
      };
      const files = await walk(prefix);
      for (let i = 0; i < files.length; i += 100) {
        const { error } = await sb.storage.from('scans').remove(files.slice(i, i + 100));
        this.fail(error);
      }
    },
  };
}
