/**
 * HomeBox domain model.
 *
 * Every synced record is an Entity: stable id, house_id, per-entity version,
 * schema version, timestamps and a tombstone marker. User-visible names are
 * plain fields; nothing ever looks a record up by name.
 *
 * Three kinds of data are kept deliberately apart:
 *   captured footage   -> Segment metadata + video chunks / frames (IndexedDB blobs)
 *   generated geometry -> Measurement values with source "estimate"
 *   verified dimensions-> Measurement values with verified = true
 */

export const SCHEMA_VERSION = 1;

export type ID = string;

export type EntityType =
  | 'house'
  | 'member'
  | 'invite'
  | 'room'
  | 'connection'
  | 'scanSession'
  | 'segment'
  | 'storageObject'
  | 'location'
  | 'item'
  | 'movement'
  | 'checkpoint';

export const ENTITY_TYPES: EntityType[] = [
  'house', 'member', 'invite', 'room', 'connection', 'scanSession', 'segment',
  'storageObject', 'location', 'item', 'movement', 'checkpoint',
];

export interface EntityBase {
  id: ID;
  houseId: ID;
  type: EntityType;
  /** Per-entity version. Incremented by one for every accepted event. */
  version: number;
  schemaVersion: number;
  createdAt: string;
  updatedAt: string;
  updatedBy: ID;
  /** Tombstone. A deleted entity is kept so late events cannot resurrect it. */
  deletedAt?: string | null;
}

/* ---------- measurements ---------- */

export type MeasureMethod = 'tape' | 'laser' | 'other';

/**
 * A single dimension in millimetres.
 * source "estimate": from video processing or a rough drag. Never treated as verified.
 * source "entered": typed by a person who measured it.
 */
export interface Measurement {
  mm: number | null;
  source: 'none' | 'estimate' | 'entered';
  verified: boolean;
  verifiedAt?: string;
  verifiedBy?: ID;
  /** The user confirmed a value outside the usual range after re-measuring. */
  unusualAck?: boolean;
}

export const emptyMeasurement = (): Measurement => ({ mm: null, source: 'none', verified: false });

/* ---------- house & people ---------- */

export type UnitSystem = 'metric' | 'imperial';
export type Role = 'owner' | 'admin' | 'member';

export interface Level {
  id: ID;
  name: string;
  index: number;
}

export interface House extends EntityBase {
  type: 'house';
  name: string;
  units: UnitSystem;
  levels: Level[];
  setup: {
    status: 'draft' | 'complete';
    completedAt?: string;
    completedBy?: ID;
    sessionId: ID | null;
    /**
     * How the house is set up. 'plan' (current): the user draws rooms and doors, then takes one
     * photo of each room from a doorway. Absent / 'video': the older guided video walk-through.
     */
    mode?: 'plan' | 'video';
    /** The user confirmed the list of room connections is complete. */
    connectionsConfirmed: boolean;
    /** The user confirmed the storage they want in the initial inventory. */
    storageConfirmed: boolean;
  };
  /** Demo data: created by "Load sample house", not by a walk-through. */
  isSample?: boolean;
}

export interface Member extends EntityBase {
  type: 'member';
  userId: ID;
  displayName: string;
  role: Role;
  status: 'active' | 'removed';
}

export interface Invite extends EntityBase {
  type: 'invite';
  code: string;
  role: Exclude<Role, 'owner'>;
  createdBy: ID;
  expiresAt: string;
  revokedAt: string | null;
  uses: number;
}

/* ---------- rooms ---------- */

/** Wall direction in room-local coordinates (x right, y down): E, S, W, N. */
export type Dir = 0 | 1 | 2 | 3;

export interface Wall {
  id: ID;
  dir: Dir;
  length: Measurement;
}

export type CoverageQuality = 'none' | 'poor' | 'fair' | 'good';

export interface Room extends EntityBase {
  type: 'room';
  name: string;
  /** False while the room still carries its generated default name. */
  nameConfirmed: boolean;
  levelId: ID;
  order: number;
  /** Walls in clockwise order starting at the room's local origin. Rectilinear. */
  walls: Wall[];
  ceiling: Measurement;
  method: MeasureMethod;
  /** The user confirmed this room exists and is a single room. */
  confirmed: boolean;
  /** Bumped whenever walls / ceiling change, independently of other rooms. */
  geometryVersion: number;
  /** Bumped whenever this room's footage is replaced. */
  scanVersion: number;
  /** Plan mode: top-left corner of the room rectangle on its floor's plan, in mm. */
  pos?: { x: number; y: number };
  /** Plan mode: photos of the room taken from a doorway (image data is kept on the device). */
  photos?: { id: ID; connectionId: ID | null; takenAt: string; pitchDown?: number }[];
  /** Plan mode: the user chose not to photograph this room (nothing to store there). */
  noPhoto?: boolean;
  notes: string;
}

export type ConnectionKind = 'door' | 'opening' | 'stairs';

export interface ConnectionEnd {
  roomId: ID;
  /** Null until the user says which wall the doorway is on. */
  wallId: ID | null;
  /** Distance from the wall's start corner (clockwise) to the near edge of the opening. */
  offset: Measurement;
}

export interface Connection extends EntityBase {
  type: 'connection';
  kind: ConnectionKind;
  a: ConnectionEnd;
  /** Null = exterior door. */
  b: ConnectionEnd | null;
  width: Measurement;
  height: Measurement;
  /** Wall thickness at the doorway. Optional; defaults to 100 mm for layout. */
  thicknessMm: number;
  confirmed: boolean;
  /** Created from a doorway marked during the walk-through. */
  fromScan: boolean;
}

/* ---------- capture ---------- */

export interface DoorwayEvent {
  id: ID;
  segmentId: ID;
  atMs: number;
  fromRoomId: ID;
  toRoomId: ID;
  connectionId: ID | null;
}

export interface ScanSession extends EntityBase {
  type: 'scanSession';
  mode: 'live' | 'upload';
  status: 'active' | 'finished';
  startedAt: string;
  finishedAt?: string;
  /** Explicit consent to upload footage to the configured backend. */
  consentUpload: boolean;
  consentAt?: string;
  doorways: DoorwayEvent[];
  device: string;
  /** Upload mode: the single house video the room segments are ranges of. */
  media: { mediaId: ID; mime: string; bytes: number; durationMs: number; name: string; chunkCount: number } | null;
}

export type UploadState = 'local' | 'queued' | 'uploading' | 'uploaded' | 'failed' | 'deleted';

/**
 * One continuous piece of footage of one room. Live capture restarts the
 * recorder at every room change, so each live segment is its own playable
 * file (mediaId === id). An uploaded house video is one media file and its
 * segments are time ranges inside it.
 */
export interface Segment extends EntityBase {
  type: 'segment';
  sessionId: ID;
  roomId: ID;
  index: number;
  source: 'live' | 'upload';
  mediaId: ID;
  startMs: number;
  endMs: number;
  mime: string;
  bytes: number;
  chunkCount: number;
  /** Superseded by a re-recording of the room. Kept for provenance. */
  replaced: boolean;
  quality: { samples: number; dark: number; blurry: number; fast: number };
  upload: { state: UploadState; uploadedChunks: number; error?: string };
}

/** Stored in IndexedDB only (blob stores), never inside synced entities. */
export interface VideoChunk {
  key: string; // `${mediaId}:${seq}`
  houseId: ID;
  mediaId: ID;
  seq: number;
  blob: Blob;
  uploaded: boolean;
}

export interface SampledFrame {
  id: ID;
  houseId: ID;
  sessionId: ID;
  segmentId: ID;
  roomId: ID;
  tMs: number;
  blob: Blob;
  brightness: number;
  sharpness: number;
}

/* ---------- storage ---------- */

/** How a spatial asset came to exist. Shown in the UI; never inferred from names. */
export type Provenance = 'captured' | 'manual' | 'planned';

export type StorageKind =
  | 'cabinet' | 'cupboard' | 'drawers' | 'shelf' | 'rack' | 'shoe_rack'
  | 'fridge' | 'bin' | 'basket' | 'table' | 'counter' | 'custom';

export interface StorageObject extends EntityBase {
  type: 'storageObject';
  roomId: ID;
  kind: StorageKind;
  /** Optional custom name. Display falls back to defaultName. */
  name: string | null;
  defaultName: string;
  provenance: Provenance;
  /** Centre position in room-local mm. */
  x: number;
  y: number;
  rot: 0 | 90 | 180 | 270;
  size: { w: number | null; d: number | null; h: number | null };
  sizeVerified: boolean;
  /** The piece this one stands on (drawers on drawers, a shelf on a desk). Null / absent = on the floor. */
  onTopOf?: ID | null;
  notes: string;
}

export type LocationKind = 'compartment' | 'surface' | 'floor_zone' | 'custom';
/** "inside" a container vs "on" a surface vs "at" a zone. Kept distinct on purpose. */
export type Relation = 'inside' | 'on' | 'at';

export interface Location extends EntityBase {
  type: 'location';
  roomId: ID;
  objectId: ID | null;
  kind: LocationKind;
  relation: Relation;
  name: string | null;
  defaultName: string;
  /** Order within the parent object (bottom to top for compartments). */
  index: number;
  provenance: Provenance;
  /** Floor zones / free locations: rectangle in room-local mm (centre + size). */
  rect: { x: number; y: number; w: number; d: number } | null;
  notes: string;
}

/* ---------- inventory ---------- */

export interface Item extends EntityBase {
  type: 'item';
  name: string;
  aliases: string[];
  category: string;
  locationId: ID | null;
  qty: number;
  /** '' for plain counts; otherwise a unit such as "box", "g", "ml". */
  unit: string;
  qtyKind: 'count' | 'measure';
  lowStockAt: number | null;
  expiry: string | null;
  size: string;
  specs: string;
  barcode: string;
  notes: string;
}

export interface Movement extends EntityBase {
  type: 'movement';
  itemId: ID;
  itemName: string;
  kind: 'add' | 'move' | 'adjust' | 'remove';
  actorId: ID;
  actorName: string;
  from: ID | null;
  to: ID | null;
  qtyBefore: number;
  qtyAfter: number;
  at: string;
}

/** Room-level checkpoint used for undo / rollback of repairs. */
export interface Checkpoint extends EntityBase {
  type: 'checkpoint';
  roomId: ID;
  label: string;
  snapshot: { room: Room; connections: Connection[] };
}

export type Entity =
  | House | Member | Invite | Room | Connection | ScanSession | Segment
  | StorageObject | Location | Item | Movement | Checkpoint;

export interface EntityMap {
  house: House;
  member: Member;
  invite: Invite;
  room: Room;
  connection: Connection;
  scanSession: ScanSession;
  segment: Segment;
  storageObject: StorageObject;
  location: Location;
  item: Item;
  movement: Movement;
  checkpoint: Checkpoint;
}

/* ---------- sync ---------- */

export type SyncOp = 'upsert' | 'delete' | 'adjust';

/**
 * The unit of synchronisation. Persisted by the backend, then broadcast to
 * every device subscribed to the same house_id ("force broadcast").
 */
export interface SyncEvent {
  /** Client-generated UUID. Used for deduplication and idempotent retries. */
  id: ID;
  houseId: ID;
  entityType: EntityType;
  entityId: ID;
  op: SyncOp;
  /** upsert: changed fields (full entity on create). adjust: numeric deltas. */
  patch: Record<string, unknown>;
  /** Entity version the client saw when it made the change. */
  baseVersion: number;
  actorId: ID;
  clientId: ID;
  createdAt: string;
  /** Assigned by the backend: total order within a house. */
  seq?: number;
  /** Assigned by the backend: entity version after applying. */
  entityVersion?: number;
  /** Backend detected an overlapping concurrent edit and merged field-by-field. */
  merged?: boolean;
}

export interface OutboxEntry {
  id: ID; // event id
  houseId: ID;
  event: SyncEvent;
  attempts: number;
  nextAttemptAt: number;
  lastError?: string;
}

export interface User {
  id: ID;
  displayName: string;
  email?: string;
}
