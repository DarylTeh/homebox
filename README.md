# HomeBox

A responsive web app for modelling a home or office room by room, planning storage, and finding anything in it. Runs in mobile and desktop browsers (Safari on iPhone/iPad, Chrome on Android, desktop Chrome/Edge/Firefox/Safari) with nothing to install. The frontend is a static site for GitLab Pages; accounts, sharing, realtime sync and cloud video storage come from an external backend.

## Architecture and assumptions

- **Stack:** TypeScript, React 19, Vite, React Router, Zustand, IndexedDB (`idb`), Three.js.
- **Why Three.js (not Babylon.js):** the model is simple measured geometry (floors, wall planes, boxes, sprites). Three.js is the smaller dependency, is loaded only when the 3D view is opened (its own chunk), and `OrbitControls` gives touch, mouse and trackpad orbiting out of the box. Babylon's extra engine features (physics, GUI, inspector) are not needed.
- **Video is a capture aid, not a measuring tool.** The walk-through records which rooms exist, how they connect, and gives reference frames. It does not produce exact dimensions or a photorealistic model. Every wall length, ceiling height and doorway is typed in by a person; estimates are stored separately and never count as verified.
- **Setup is gated.** A house is a clearly labelled *incomplete draft* until every room has video, a confirmed name, measured walls and ceiling, and measured, confirmed doorways that join the house into one consistent plan. There is no "measure later" or "skip". Search, the house model and inventory are locked until then.
- **The house is modular.** Rooms have no stored position: the plan is derived from each room's own walls plus explicit doorway records. Repairing or re-recording one room never requires redoing another.
- **Backend behind an interface.** `src/data/backend/types.ts` defines everything the app needs. Two implementations ship:
  - `LocalBackend` — runs fully in the browser (no account, no network). Default when nothing is configured.
  - `SupabaseBackend` — Supabase Auth, Postgres with row-level security, Realtime, Storage. Enabled by two public env vars.
- **No secrets in the bundle.** Only the Supabase project URL and anon key are used client-side; all authorisation is enforced server-side (`supabase/schema.sql`). A public Pages URL is treated as reachable by anyone.

More detail (data model, sync protocol, reconstruction pipeline, edge cases): [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Directory tree

```
.gitlab-ci.yml            GitLab Pages pipeline (test + deploy)
.github/workflows/pages.yml  GitHub Pages pipeline (test + deploy)
.env.example              Public build-time configuration
index.html, vite.config.ts
public/                   icon, web manifest, service worker (offline shell)
supabase/schema.sql       Tables, RLS policies, push_event / redeem_invite functions, storage policies
docs/ARCHITECTURE.md
src/
  main.tsx, App.tsx       Entry, routing, setup gate on routes
  styles.css              Design system (warm paper palette, light + dark)
  domain/                 Pure logic, no browser APIs — unit tested
    types.ts              Entities, measurements, sync events
    units.ts              m/cm and ft/in parsing + formatting
    geometry.ts           Room polygons, plan layout from doorways, overlaps, wall drag
    validation.ts         Setup gate: every blocking issue + how to fix it; edit impact preview
    quickAdd.ts           "5 USB-C cables, 1 box rubber bands" parser
    search.ts             Item / place search
    sync.ts               Event application rules (LWW fields, quantity deltas, tombstones)
    factory.ts, sample.ts Entity factories, storage templates, sample house
    domain.test.ts
  data/
    db.ts                 IndexedDB: entity cache, video chunks, frames, outbox
    store.ts              App state, commit(), undo/redo, outbox flush, receive()
    hooks.ts              useModel(): rooms, layout, issues, search index
    backend/              Backend interface, LocalBackend, SupabaseBackend
  capture/
    support.ts            Runtime capability detection, error explanations
    recorder.ts           Chunked MediaRecorder segments, file slicing
    frameSampler.ts       Frame sampling, brightness / blur / motion hints
    reconstruction.ts     ReconstructionService interface + on-device coverage check
    uploads.ts            Consent-gated, resumable chunk upload; deletion
  ui/                     Shell, Floorplan (SVG), House3D (Three.js), MeasureInput, dialogs
  features/
    houses/               Sign-in, house list, create, join by code
    setup/                Walk-through, rooms, measurements, doorways, storage, finish
    model/                House view: search results + linked 2D/3D highlights, plan editor, room repair
    inventory/            Store/List mode, Quick Add, item details, restock list
    storage/              Storage object + location editor
    sharing/              Members, roles, invites (QR, link, code)
    settings/             Units, video deletion, export, capabilities
```

## Local development

Requires Node 20+.

```
npm install
npm run dev        # http://localhost:5173
npm test           # domain unit tests
npm run build      # type-check + production build into dist/
npm run preview    # serve the production build
```

With no configuration the app uses the on-device backend. Choose **Load sample house** on the first screen for a fully measured demo flat with storage and inventory.

Camera recording needs a secure context: `localhost` works, and so does any `https://` URL (GitLab Pages is https). On a phone over plain `http://192.168…` the live camera is unavailable and the app offers the upload route instead.

## Deploying to GitLab Pages

1. Create a GitLab project and push this repository to its default branch.
2. The included `.gitlab-ci.yml` runs type-check and tests, builds, and publishes `public/` as a Pages site. Nothing else is needed for the on-device mode.
3. The site appears under **Deploy › Pages**, e.g. `https://<namespace>.gitlab.io/<project>/`.

How the Pages specifics are handled:

| Concern | Handling |
|---|---|
| Project base path (`/<project>/`) | `vite.config.ts` reads the path from `CI_PAGES_URL` (or `VITE_BASE_PATH`) and sets Vite's `base`; the router uses it as `basename`; the service worker and manifest use relative scope. |
| Assets | All asset URLs are emitted relative to `base`. |
| Client-side routes and refresh | The build copies `index.html` to `404.html`. GitLab Pages serves `404.html` for unknown paths, so refreshing `/…/h/<id>/inventory` loads the app, which then routes client-side. (The HTTP status of that response is 404; browsers render it normally.) Once the service worker is installed, navigations are answered from the cached shell. |
| Custom domain or user/group root site | Set `VITE_BASE_PATH=/` as a CI/CD variable. |
| Access | Pages visibility is configured in **Settings › General › Visibility**. Even with a private repository, treat the Pages URL as potentially public: the bundle contains no secrets, and without signing in to a configured backend it exposes no house data. |

## Deploying to GitHub Pages

The repository also ships `.github/workflows/pages.yml`, which type-checks, tests, builds with `VITE_BASE_PATH=/<repository>/` and publishes `dist/` with GitHub Actions on every push to `main`. In the repository, **Settings › Pages › Source** must be **GitHub Actions**. GitHub Pages serves `404.html` for unknown paths just as GitLab does, so nested-route refresh works the same way. For the cloud backend, add `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` as repository *variables* (not secrets — they are public values). On GitHub's free plan, Pages requires a public repository.

## Backend setup (Supabase)

Needed for sharing between devices, sign-in, realtime sync and cloud copies of video. You supply the Supabase project; HomeBox supplies the schema.

1. Create a project at supabase.com.
2. Open **SQL Editor**, paste `supabase/schema.sql`, run it. It creates the tables, row-level security, the `push_event`, `create_house` and `redeem_invite` functions, enables Realtime on `events`, and creates the private `scans` storage bucket with member-only policies.
3. **Authentication › URL Configuration:** set *Site URL* to your Pages URL and add it to *Redirect URLs* (add `http://localhost:5173` for development). Email sign-in (link / one-time code) is used; no password handling in the app.
4. Set two **public** values, locally in `.env.local` or as GitLab **Settings › CI/CD › Variables**:
   ```
   VITE_SUPABASE_URL=https://<project-ref>.supabase.co
   VITE_SUPABASE_ANON_KEY=<anon public key>
   ```
   Never put the `service_role` key (or any other secret) in a `VITE_` variable, in `.env` files that are committed, or in the repository. Anything prefixed `VITE_` is compiled into the browser bundle.
5. Rebuild / re-run the pipeline.

Switching to another backend means implementing `Backend` in `src/data/backend/` and returning it from `backend()`; nothing else in the app talks to Supabase.

## Browser and device capabilities

Everything is detected at runtime (`src/capture/support.ts`, shown under **Settings › This browser**); each has a working fallback.

| Capability | Used for | If unavailable |
|---|---|---|
| `getUserMedia` + `MediaRecorder` (https) | Live walk-through recording | Upload a recorded house video and mark rooms while watching it |
| IndexedDB | Drafts, cache, video chunks, outbox | Required (all supported browsers have it) |
| WebGL | 3D dollhouse | 2D plan with the same search highlights |
| Screen Wake Lock | Keep the screen on while recording | Guidance only |
| Battery / Storage estimate APIs | Pre-recording guidance | Guidance omitted |
| `BarcodeDetector` | Scan barcodes | Type the barcode number |
| Web Speech recognition | Voice entry into Quick Add | Type; voice text is always reviewed before saving |
| Service worker | Offline app shell | App still works online; data is in IndexedDB either way |
| WebXR / depth sensors | Not used by the baseline | Optional future enhancement behind `ReconstructionService` |

## Storage finder (photo → storage furniture only)

Real rooms are cluttered, so HomeBox models **only the furniture that holds things** — desks, tables, drawer units, cabinets, cupboards, shelves, fridges. Laptops, monitors, pens, bags and everything else are never drawn; they are *items* the user adds to a piece.

**Storage › Find storage in a photo** (in setup and in House › Edit plan) takes a photo or a walk-through frame and proposes the storage pieces in it:

- **Detector:** OWL-ViT (open-vocabulary object detection) through `@huggingface/transformers` 3.8.1 and ONNX Runtime Web, running entirely in the browser. The photo is not uploaded. The first use downloads a ~155 MB model from the Hugging Face hub (cached by the browser afterwards); the runtime (~22 MB) is served with the app and loaded only when the finder is opened.
- **Filtering** (`src/domain/storageDetect.ts`, unit tested against a real cluttered-desk photo): the detector is asked for storage furniture *and* for common clutter (monitor, laptop, chair, fan, bag, plant…); a box whose strongest label is clutter is dropped, small boxes are dropped as items, duplicate boxes are merged, and stacking is inferred ("drawers on drawers", "shelf on a desk").
- **Rules learned from real rooms** (16 photos: bedrooms, offices, pantries, a workshop, a living room, plus outdoor shots as negatives): parts of a piece are not pieces (the shelves of a shelf unit, the drawers of one bank are joined); a loose box around several pieces is dropped; one dresser reported as "table", "drawers" and "shelf" is counted once; weak "fridge"/"wardrobe" matches are treated as doors; thin strips at the photo's edge and boxes around the whole picture are ignored. Three of these photos are kept as test fixtures.
- **What still goes wrong:** some false hits score the same as real furniture (a window above a door, the dark gap under a bed, a tray of dishes), so they cannot be filtered out automatically. Anything below a confidence of 0.25 is drawn dashed and marked "?" for the user to check. Furniture that is mostly hidden, very dark, or seen at a steep angle can be missed and must be marked by hand.
- **Always a proposal:** the user sees numbered boxes on the photo and can change a type, change what a piece stands on, remove a box, or drag a box around a piece that was missed. Confirmed pieces are added as *Found in a photo* and still have to be measured.
- **What a photo cannot give:** real sizes, and how far a piece is from the wall. New pieces are lined up left-to-right along one wall for the user to drag into place.
- **Limits:** the type label is sometimes wrong (a plastic drawer tower can come back as a shelf unit), detection takes a few seconds on a laptop and longer on a phone, and low-memory phones may not be able to load the model — in that case, and in browsers without WebAssembly, the same screen falls back to marking each piece by hand. The pinned library version matters: version 4.3.2 could not load this model.
- **Replaceable:** `StorageDetector` in `src/capture/storageDetector.ts` is the interface; a hosted vision model could implement it (it would need a backend to hold its API key, and explicit consent to upload the photo).

In the House view only rooms and storage are drawn. Tapping a piece opens it: choose the drawer / shelf / top, see what is there, and type new things straight into Quick add.

## Phase status

Stated honestly against each phase's acceptance criteria. "Verified" means exercised in a real browser during development, in addition to the unit tests.

| Phase | Scope | Status |
|---|---|---|
| 1 | App shell, Pages pipeline, backend interface, house creation, mandatory video flow, room marking, resumable drafts | **Implemented.** Verified: shell, routing, house creation, uploaded-video walk-through with room marking and reference frames, camera-denied fallback, draft persistence. **Not yet verified:** the live-camera recording path on real phones (the development browser had no camera), and the GitLab pipeline itself (needs a GitLab project to run in). |
| 2 | Measurement gate, room checklist, wall/opening dimensions, connection validation, floorplan editor, units, names | **Implemented and verified** (contradictory walls, impossible values, doorway that does not fit, unconfirmed rooms, gate blocks completion and locked routes). |
| 3 | Storage objects and locations, inventory lists, Quick Add, quantities, restock, history, search | **Implemented and verified.** |
| 4 | 2D/3D rendering, room repair, planned objects, compartments, linked search highlights | **Implemented.** Verified: plan + 3D with numbered beacons, room-level edit with impact preview, checkpoints. Wall dragging by pointer is covered by unit tests of the geometry but was not exercised by hand on a touch device. |
| 5 | Auth, membership, cloud assets, realtime events, outbox, conflicts, sync UX | **Partly met — not claimed complete.** The protocol, outbox, dedup, conflict rules, roles and invites are implemented and run against the on-device backend. The Supabase adapter and `schema.sql` are written to the same contract but **have not been run against a live Supabase project**. Push notifications are not implemented (by design they would only prompt a refresh). |
| 6 | Reconstruction improvements, barcode/voice, PWA, accessibility, performance, polish | **Partly met.** Barcode and voice entry with fallbacks, installable manifest, offline shell, keyboard access and labelled controls are in. Reconstruction is the on-device coverage/quality check behind an interface — no metric reconstruction service is bundled. No formal accessibility audit or large-house performance benchmark has been done. |

## Known limitations

- Rooms are rectilinear (rectangle and L-shape templates); angled walls are not modelled.
- Wall thickness is a per-doorway value (default 100 mm) used to lay rooms out; it is not part of the gate.
- Timesliced live recordings are stored as one playable file per room segment. iOS Safari records MP4, Chrome records WebM; files are not transcoded.
- On-device mode shares data between browser tabs/profiles only. It is a real implementation of the protocol, not a substitute for the cloud backend.
