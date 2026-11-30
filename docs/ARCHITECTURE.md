# HomeBox architecture

## 1. Modules

```
UI (features/*, ui/*)
   │  reads useModel()            commits Change[]
   ▼                                   │
data/hooks.ts ── derived: layout, issues, search index
   ▲                                   ▼
data/store.ts ── optimistic apply ─► IndexedDB cache + outbox ─► Backend.push()
   ▲                                                              │
   └────────── receive(event) ◄── Backend.subscribe(house_id) ◄───┘  (persisted, ordered, broadcast)
```

`domain/` is pure TypeScript (no DOM, no storage) and holds every rule that matters: geometry, the setup gate, sync semantics, parsing and search. It is what the unit tests cover.

## 2. Data model

All synced records share `EntityBase`: `id` (UUID, stable), `houseId`, `type`, `version` (per entity), `schemaVersion`, `createdAt`, `updatedAt`, `updatedBy`, `deletedAt` (tombstone). Names are ordinary fields; nothing is looked up by name, so renaming can never break search or links. Full definitions: `src/domain/types.ts`.

| Entity | Key fields | Notes |
|---|---|---|
| `House` | `name`, `units`, `levels[]`, `setup{status, sessionId, connectionsConfirmed, storageConfirmed}` | `setup.status` is `draft` until the gate passes. Levels (floors) are embedded with stable ids. |
| `Member` | `userId`, `displayName`, `role: owner/admin/member`, `status` | Mirrored into `house_members` server-side for authorisation. |
| `Invite` | `code`, `role`, `expiresAt`, `revokedAt`, `uses` | QR / link / short code all carry the same code. |
| `Room` | `name`, `nameConfirmed`, `levelId`, `walls[]`, `ceiling`, `confirmed`, `geometryVersion`, `scanVersion` | Versioned independently. `walls[]` = `{id, dir, length: Measurement}` clockwise. No stored position. |
| `Connection` | `kind: door/opening/stairs`, `a{roomId, wallId, offset}`, `b` (null = exterior), `width`, `height`, `thicknessMm`, `confirmed`, `fromScan` | Explicit doorway record; the only thing that ties rooms together. |
| `ScanSession` | `mode: live/upload`, `status`, `consentUpload`, `doorways[]`, `media` | Capture provenance. `doorways[]` are the events marked during the walk. |
| `Segment` | `sessionId`, `roomId`, `mediaId`, `startMs`, `endMs`, `replaced`, `quality`, `upload{state, uploadedChunks}` | One continuous clip of one room. Re-recording marks old segments `replaced`. |
| `StorageObject` | `roomId`, `kind`, `name?`, `defaultName`, `provenance: captured/manual/planned`, `x,y,rot`, `size`, `sizeVerified` | Planned objects are placeholders and are drawn dashed. |
| `Location` | `roomId`, `objectId?`, `kind: compartment/surface/floor_zone/custom`, `relation: inside/on/at`, `name?`, `rect?` | "Inside" and "on" are distinct. Floor zones have no parent object. |
| `Item` | `name`, `aliases[]`, `category`, `locationId`, `qty`, `unit`, `qtyKind: count/measure`, `lowStockAt`, `expiry`, `size`, `specs`, `barcode` | |
| `Movement` | `itemId`, `kind`, `actorId`, `actorName`, `from`, `to`, `qtyBefore`, `qtyAfter`, `at` | Append-only history. |
| `Checkpoint` | `roomId`, `label`, `snapshot{room, connections}` | Room-level rollback point. |

Local-only blobs (IndexedDB, never inside entities): `VideoChunk` (`mediaId`, `seq`, `blob`, `uploaded`) and `SampledFrame` (reference images with brightness/sharpness).

### Three kinds of geometry data, kept apart

| Kind | Where | Trust |
|---|---|---|
| Captured footage | `Segment` + chunks + frames | Evidence only |
| Generated geometry | `Measurement{source: 'estimate', verified: false}` | Shown with `~`, dashed amber; blocks completion |
| Verified dimensions | `Measurement{source: 'entered', verified: true, verifiedBy, verifiedAt}` | The only thing the gate accepts |

A typed value counts as a measurement by the person typing it. An estimate (from a rough wall drag, or from a future reconstruction service) is never promoted silently: the user must type a value or press an explicit "I measured it" confirmation. Values outside the usual range need an extra confirmation; impossible values are rejected.

## 3. Capture and reconstruction pipeline

```
user taps Start ─► getUserMedia (video only, no audio)
                     │
   per room segment ─► MediaRecorder (4 s timeslice) ─► chunk ─► IndexedDB   (flat memory, crash-safe)
                     │
                     ├─► FrameSampler every 1.5 s: 96×54 luma → brightness, blur (Laplacian variance), motion
                     │        → live hints (too dark / too fast / blurry) → quality counts on the Segment
                     │        → a clear frame every ~5 s saved as a reference image
                     │
   "Next room" ──────┴─► end segment, create/choose Room, create Connection (unmeasured), DoorwayEvent
   finish ─► ScanSession.finished ─► (if consented + backend has storage) resumable chunk upload
                                   ─► ReconstructionService.estimateRoom() → coverage + warnings (+ optional estimates)
```

- **Upload route** (no camera, permission denied, unsupported browser): the selected file is sliced into 4 MB pieces in IndexedDB, then played in the same marking UI; the user scrubs and taps "Next room" at each doorway. Reference frames and quality are sampled afterwards by seeking, so the file is never decoded whole.
- **Interruption:** the camera stream stays open across rooms but each segment is its own recorder run and its own stored media. A refresh, crash, backgrounded tab or camera loss costs at most the last few seconds; open segments are closed from their saved chunks on return, and the session resumes in the last room.
- **Per-room re-recording:** new segments are recorded for that room only; when at least 3 s were captured, the old segments are marked `replaced` and `room.scanVersion` increments. Names, measurements, inventory and other rooms are untouched.
- **Reconstruction interface:** `capture/reconstruction.ts`. The bundled service is honest: monocular browser video without depth or calibration cannot give trustworthy metric geometry, so it returns coverage/quality only. A remote SfM/depth service can implement the same interface; its output would arrive as `estimate` measurements and partial geometry, and reference frames are kept even when it fails.
- **Consent and retention:** nothing is uploaded without the explicit checkbox/button; the UI states who can access the video and that it is kept until deleted. Settings › Video deletes it from the device, or from the device and cloud.

### Storage finder

```
photo / walk-through frame ─► StorageDetector.detect()            (on device: OWL-ViT, transformers.js)
      prompts = storage furniture + common clutter
   ─► selectStorage(): drop clutter-labelled boxes, drop small boxes (items),
                       merge duplicates within a family, infer stacking
   ─► review on the photo: retype / restack / remove / draw a missed piece
   ─► StorageObject{provenance: 'captured', onTopOf, size: unmeasured} + default places
```

Only storage furniture becomes a model object. Everything else in the room is inventory. `StorageObject.onTopOf` records one piece standing on another; a stack moves together, is drawn at the right height in 3D, and the House view lets the user step through it ("On top: …", "Stands on: …").

## 4. Plan layout and validation

`layoutHouse()` places rooms by walking the doorway graph: the first room of each connected group sits at the origin; each doorway fixes the neighbour's rotation (its wall must face the other way) and position (opening centres coincide, separated by the wall thickness). It reports:

- **mismatches** — a doorway that closes a loop of rooms inconsistently (gap in mm, or walls that cannot face each other);
- **overlaps** — rooms whose floor areas intersect;
- **components** — groups not joined to each other (drawn apart).

`setupIssues()` turns the whole state into a list of blocking issues, each with a message and a concrete fix. The house can be marked complete only when the list is empty; the check runs again at the moment of completion. Covered: missing/unfinished walk-through, rooms without usable video, temporary names, unconfirmed or duplicate rooms, missing / estimated / impossible / unusual measurements, walls that do not close, doorways without a wall, unmeasured or non-fitting openings, rooms with no doorway, disconnected house, loop mismatches, overlaps, unmeasured storage, and the two explicit "this list is complete" confirmations.

**Repairing a room** goes through `planRoomEdit()`: the edit is applied to a copy, the plan is laid out again, and if it would break a doorway or move neighbouring rooms the user sees exactly which rooms shift and which new problems appear before confirming. A checkpoint is saved automatically the first time a room is opened for editing; restoring one rewrites only that room and its doorways. Every edit is undoable.

## 5. Synchronisation ("force broadcast")

An accepted change is a **persisted event that the backend broadcasts to every active device subscribed to the same `house_id`**. Devices never talk to each other directly and never trust a notification as data.

**Event:** `{ id, houseId, entityType, entityId, op, patch, baseVersion, actorId, clientId, createdAt }` plus, assigned by the backend, `seq` (total order per house), `entityVersion`, `merged`.

| Concern | Rule |
|---|---|
| Event IDs | Client-generated UUID per change. |
| Authorisation | Server-side on every push and every subscription/read: caller must be an active member; member/invite changes and house deletion need owner or admin. |
| Ordering | The backend assigns `seq`. Clients apply events in `seq` order and remember the last `seq` per house. |
| Per-entity versions | Each accepted event increments that entity's `version`. Rooms therefore version independently of each other and of inventory. |
| Deduplication | Server: unique event id — a retried push returns the original result. Client: a persisted "applied" mark per event id; an event already applied to the local cache only refreshes memory. |
| Retries | Outbox in IndexedDB, flushed in order, stop at first failure, exponential backoff with jitter (1 s … 60 s), also retried on `online`, tab focus and reconnect. |
| Offline | Changes apply optimistically and queue in the outbox. On reconnect the client pulls `seq > last` and then flushes. |
| Conflicts | `upsert` = field-level last-writer-wins in backend order (`merged` is flagged when the writer's `baseVersion` was stale, and the user sees a small notice). `adjust` = numeric deltas, so two people changing a quantity both count. While local changes are unacknowledged, incoming events are applied and the pending local fields re-applied on top, so the result converges with what the backend will produce. |
| Tombstones | `delete` sets `deletedAt` and keeps the row. Later updates to a tombstone are rejected (and rolled back on the sender), except an explicit restore (`deletedAt: null`). |
| Rejections | The sender rolls back using the stored inverse change and shows why. A "no longer a member" rejection closes the house on that device. |
| Undo | A new compensating event (inverse patch, inverse delta, restore, or delete) — never history rewriting. |
| Membership changes | Removing a member flips `house_members`; their subscription and reads stop immediately via RLS, their queued pushes are rejected, and their device drops the house. Revoked or expired invites fail at redemption. |
| Push notifications | Optional and not implemented. If added they must carry no inventory details and only prompt the client to pull. |
| Sync UX | A status chip (Synced / Syncing n / Offline · n to send) and short toasts; nothing modal, typing and search are never interrupted. |

`LocalBackend` implements the same contract in the browser (IndexedDB event log, `BroadcastChannel` broadcast, per-tab profiles) so the protocol can be exercised without a server.

## 6. Edge cases

| Situation | Behaviour |
|---|---|
| Camera denied / no camera / not https | Plain explanation, upload route offered, setup stays incomplete until video is supplied |
| Unsupported `MediaRecorder` | Detected before starting; upload route |
| Recording interrupted (refresh, crash, call, tab hidden) | Segments already saved; session shows "in progress"; resume continues in the last room |
| Poor footage | Live hints; per-room coverage badge and warnings; re-record just that room |
| Storage full while recording | Error toast; what was saved is kept |
| Upload failure | Segment marked failed; retry resumes from the first chunk not yet uploaded |
| Room marked twice | "Same as another room…" merges footage and doorways into the chosen room |
| Missed room | Record or upload just that room from the Walk-through step |
| Missed doorway / disconnected rooms | Gate issue per room and for the house, with an "Add a doorway" action |
| Inconsistent measurements | Named walls and sums in the message; loop gap in mm; overlap highlights the rooms |
| Room replaced or repaired | Stable id; inventory, names and unaffected doorways preserved; impact preview |
| Storage or room removed | Items are never deleted with it; they become "No location yet" |
| Offline edits, duplicate events | Outbox + dedup as above |
| Invite revoked / member removed | Server-side rejection; device drops the house |
| Large houses | Derived data is memoised per change; 3D geometry is a few planes and boxes per room and renders on demand, not every frame; video is chunked and never loaded whole |

## 7. Roadmap detail

Each phase leaves the app runnable. Current status against these criteria is in the README.

| Phase | Depends on | Deliverables | Acceptance criteria | Main risks |
|---|---|---|---|---|
| 1 | — | Shell, CI/Pages, backend interface, house creation, walk-through (live + upload), room marking, drafts | Fresh Pages URL loads and survives a nested-route refresh; a walk-through of ≥2 rooms can be recorded or uploaded, interrupted and resumed; no route to a "complete" house | iOS Safari recorder quirks; storage quota on long recordings |
| 2 | 1 | Room checklist, measuring form, doorway editor, validation, plan preview, units | Completion is impossible with any missing/estimated/contradictory dimension or unjoined room; every issue states its fix; metric and imperial entry both work | Real rooms are not perfectly rectilinear (tolerances) |
| 3 | 2 | Storage templates, inside/on locations, floor zones, inventory, Quick Add, restock, history, search | The brief's Quick Add example parses correctly and ambiguous rows are flagged; zero-quantity items reach the restock list; moves are recorded with actor/from/to/time; search covers names, aliases, details and place names | Natural-language parsing ambiguity |
| 4 | 2, 3 | 2D plan, 3D dollhouse, room view, room repair with impact preview and checkpoints, planned objects, compartments, linked highlights | A search result highlights its exact place in plan and 3D and vice versa; Store mode cannot move anything; repairing one room leaves others' data untouched | WebGL availability; touch precision when dragging |
| 5 | 1–4 | Sign-in, roles, invites, cloud video, realtime, outbox, conflicts, sync UX | Two devices converge after concurrent and offline edits; duplicate deliveries are harmless; a removed member loses access server-side | RLS mistakes; realtime reconnect gaps (mitigated by pull-after-seq) |
| 6 | 5 | Better capture guidance and optional reconstruction service, barcode/voice, PWA install + offline shell, accessibility pass, performance work | Works offline after first load; keyboard-only and screen-reader walkthrough of core flows; smooth with 40+ rooms | Browser API fragmentation |
