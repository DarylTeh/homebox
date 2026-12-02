# HomeBox

A responsive web app for modelling a home or office room by room, planning storage, and finding anything in it. Runs in mobile and desktop browsers (Safari on iPhone/iPad, Chrome on Android, desktop Chrome/Edge/Firefox/Safari) with nothing to install. The frontend is a static site for GitLab Pages; accounts, sharing, realtime sync and cloud video storage come from an external backend.

## Architecture and assumptions

- **Stack:** TypeScript, React 19, Vite, React Router, Zustand, IndexedDB (`idb`), Three.js.
- **Why Three.js (not Babylon.js):** the model is simple measured geometry (floors, wall planes, boxes, sprites). Three.js is the smaller dependency, is loaded only when the 3D view is opened (its own chunk), and `OrbitControls` gives touch, mouse and trackpad orbiting out of the box. Babylon's extra engine features (physics, GUI, inspector) are not needed.
- **Setup is drawn, then photographed.** The user draws each room as a rectangle on a grid (dragging them together like arranging displays), drops doors onto the walls, names the rooms, then takes one photo of each room from a doorway. Ceilings start at 2.5 m. There is no video step: an earlier guided video walk-through was replaced because its motion warnings made it unusable in practice. Houses created with that flow still open with it.
- **Setup is gated.** A house is a clearly labelled *incomplete draft* until every room is named, has a door, and has its photo (or is marked as having nothing to store). Search, the house model and inventory are locked until then.
- **The house is modular.** Each room carries its own rectangle and position; doors are explicit records attached to a wall. Moving or resizing one room re-attaches its doors and leaves every other room, and all inventory, untouched.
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

## Setup flow

1. **Floor plan** (`src/features/setup/PlanBuilder.tsx`, rules in `src/domain/plan.ts`): *Add room* puts a rectangle on a 1 m grid. Drag it to move (it snaps to the grid and clicks against neighbouring rooms), drag a corner to resize in 10 cm steps, or type exact sizes. Drag the door chip onto a wall; a door on a wall shared by two rooms joins them, otherwise it leads outside. Doors can be slid along a wall or onto another one, and are re-attached automatically when rooms move.
2. **Room photos** (`PhotoStep.tsx`, `DoorPhoto.tsx`): for each room, stand in a doorway and take one photo. The live viewfinder shows corner marks for the far corners and a floor band, and — where the phone reports its tilt — says when to tilt up or down or straighten. The tilt at the moment of the photo is saved with it. A photo can also be chosen from the gallery.
3. **Storage**: each photo goes straight to the storage finder (below). What is confirmed is placed in the room using the door the photo was taken from.
4. **Finish**.

### Where found storage is placed (`src/domain/placement.ts`)

A door photo is taken from a known spot looking into a rectangle of known size, which is enough for a rough placement:

- how far left or right a piece is in the picture gives the direction to it from the door;
- storage furniture almost always stands against a wall, so it is placed where that direction meets a wall, turned to run along that wall;
- where its bottom edge meets the floor (using the saved tilt) gives a second distance estimate, which keeps a free-standing table out in the room;
- pieces along the same wall are slid apart so a row of cupboards is a row, in the right order, never a pile;
- width comes from where the box's left and right edges meet the wall, height from its top edge; tables use a standard height because their tops are hidden by what stands on them.

Positions and sizes are estimates and are labelled "Size estimated" until the user measures a piece. The method assumes the phone's normal 1× camera (about 67° across the long side), a camera height of about 1.45 m, and that the photo was aimed at the middle of the room. Without a door (or for a photo taken elsewhere) pieces are simply lined up side by side along one wall.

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

## How accurate is the storage finder on HDB flats? (100 listing photos)

**Photos.** 100 photos from 25 current HDB resale listings on 99.co (kitchens, bedrooms, living rooms, a few bathrooms and store rooms), downloaded slowly from the public listing pages for local testing. They are copyrighted listing photos and are **not** in this repository; only the labels are (`tools/eval/baseline-hdb/`). 98 of the 100 are flat interiors.

**Baseline.** Labelled by eye, independently of the detector, under the same strict written rules as below, with HDB specifics spelled out: a full-height built-in wardrobe is one piece however many doors it has; a kitchen worktop with its base cabinets is one counter per run; a run of wall-hung cabinets is one piece. **190 pieces, 150 of them clear-cut.**

**Result.**

| | Rules as first deployed | Now |
|---|---|---|
| Baseline pieces found | 63.7% (121 / 190) | **73.7%** (140 / 190) |
| Clear-cut pieces found | 71.3% | **81.3%** |
| Proposals that are real storage | 60.2% (121 / 201) | **66.4%** (140 / 211) |
| …counting only confident proposals (not marked "?") | — | **79.0%** (113 / 143) |
| Right type, of pieces found | 62.0% exact, 79.3% same family | 57.9% exact, 79.3% same family |
| Photos with nothing missed and nothing extra | 29 / 100 | 33 / 100 |

The same changes also helped the general-interiors set further down (found 71.0% → 76.2%, correct proposals 64.9% → 65.6%).

**What the HDB photos taught.** For 37 of the 40 clear pieces that were missed, the model had actually seen the piece: 24 were being thrown away by this app's own filtering rules and 13 lost narrowly to the label "a door". The rules had been tuned on photos where doors were being mistaken for cupboards; in an HDB flat the opposite matters more, because built-in wardrobes are rows of door panels. The fixes, each measured on both photo sets before being kept:

- **Wardrobe or door is decided by shape.** A box about as narrow as a single door still needs a confident match; a wider one is accepted as a wardrobe, and beats a "door" label on the same spot when the scores are close.
- **A counter owns what is under it.** The drawer bank and door panels below a kitchen worktop are parts of the counter, not separate pieces.
- **A run of wall cabinets is one piece.** Cabinet boxes side by side at the same height are joined.
- **Two ignore-labels were retired.** "Staircase" was stealing long low TV consoles and "radiator" low cabinets (and HDB flats have no radiators).
- **Edge and fridge rules loosened.** Furniture along a side wall is seen at a steep angle at the photo's edge, so the edge-sliver rule now only drops very thin boxes; a fridge needs a 0.3 match instead of 0.4.

Rejected after measuring: a larger minimum size (lost 10 points of recall), treating weak "fridge" matches as cupboards (3 right for 11 wrong), and stricter confidence for drawers.

**Still wrong on HDB photos.** Missed: wardrobes seen edge-on at the side of the picture, TV consoles and sideboards at a distance, coffee tables hidden by sofas or stools, fridges half behind something. Extra: small plastic drawer towers and boxes, a washing machine or tiled wall read as drawers, and feature walls split into several shelves. Exact type is right only 58% of the time (79% within the same family) — a kitchen run may come back as "cabinet", "cupboard" or "drawers" — so the type still needs a glance in the review screen.

**In short:** on real HDB listing photos the app finds about four in five clear pieces of storage and about two in three of its proposals are right (four in five of the confident ones). It is a useful first pass, not a replacement for the review step.

## How accurate is the storage finder? (100 general interiors)

**Photos.** 100 interior photos from Wikimedia Commons (bedrooms, kitchens, living and dining rooms, studies, pantries, utility rooms). PropertyGuru could not be used: it serves a bot challenge to automated requests, which was not worked around. The set is more varied and older than typical flat listings (it includes museum rooms, black-and-white photos and renders), and 25 of the 100 turned out not to be room interiors at all (floor plans, exteriors, drawings); those are kept as "should find nothing" cases. The list of photos is in `tools/eval/baseline/photos.json`.

**Baseline.** Every photo was labelled by eye, independently of the detector, under strict written rules: one entry per physical piece of storage furniture (tables, counters, cabinets, drawers, cupboards, shelving, fridges), at least about 40% visible and 2% of the picture, with a box and a "sure / not sure" flag; chairs, sofas, beds, appliances, decor and loose items never count. That gave **193 pieces, 157 of them clear-cut**, in 75 interiors (`tools/eval/baseline/part*.json`). The boxes are estimates drawn by eye, so a proposal counts as the same piece when the boxes overlap reasonably, contain each other's centres, or one lies mostly inside the other.

**Result.**

| | Before this round | Now |
|---|---|---|
| Baseline pieces found | 66.3% (128 / 193) | **71.0%** (137 / 193) |
| Clear-cut pieces found | 74.5% | **79.0%** |
| Proposals that are real storage | 67.7% (128 / 189) | 64.9% (137 / 211) |
| …counting only confident proposals (not marked "?") | — | **78.4%** (127 / 162) |
| Right type, of pieces found | 64.1% exact, 75.8% same family | 63.5% exact, 78.1% same family |
| Photos with nothing missed and nothing extra | 40 / 100 | 40 / 100 |

So the app is **not as accurate as a person**: it finds about four in five clear pieces of storage, and roughly one proposal in three is wrong or a duplicate (one in five among the confident ones). That is why every result goes through the review screen, with low-confidence proposals drawn dashed and marked "?".

**What changed.** The detector is now also asked for the furniture it was missing — kitchen cabinets and islands, built-in wardrobes, TV consoles, sideboards, bedside tables, dressers, bookcases, display cabinets — and for more things to ignore (benches, cribs, pianos, stoves, sinks, fireplaces, trunks, staircases). That found 9 more baseline pieces at the cost of more low-confidence proposals. Stricter variants were measured and rejected: merging overlapping boxes more aggressively lost real pieces, and demanding more confidence for drawers would have dropped real low-scoring pieces.

**What it still gets wrong.** Misses: shelving seen at a steep angle or split across a wall, tables partly hidden by chairs or cloths, wall-hung kitchen cabinets, mirrored sliding wardrobes. Extras: the same sideboard reported under two or three names, a desk's own drawer pedestal as a separate piece, trunks, and occasional misreads (a shuttered window as shelving, a four-poster bed or a door as a cupboard).

**Re-running it.** `tools/eval/fetch.cjs` downloads the general photos (`fetch99.cjs` the HDB listing photos — for local testing only), `predict.cjs` applies the app's own filtering rules to saved detector output, `score.cjs` compares that with the baseline and writes a per-photo list of misses and extras, `annotate.cjs` draws the boxes for inspection, `why.cjs` explains each missed piece (not seen, lost to an ignore-label, or filtered by a rule), and `sweep.sh` scores a rule setting on both photo sets at once. To test on your own listing photos, label them in the same JSON format and point the scripts at them.

## Phase status

Stated honestly against each phase's acceptance criteria. "Verified" means exercised in a real browser during development, in addition to the unit tests.

| Phase | Scope | Status |
|---|---|---|
| 1 | App shell, Pages pipeline, backend interface, house creation, setup flow, resumable drafts | **Implemented.** Setup is now draw-the-plan plus one door photo per room; verified in a desktop browser (drawing, dragging, doors, undo, photo from a file, storage placed along walls). **Not yet verified:** the live camera viewfinder, tilt guidance and touch dragging on a real phone. The earlier video walk-through remains only for houses already created with it. |
| 2 | Setup gate, room sizes, doors, validation, units, names | **Implemented and verified.** Room sizes come from the grid or typed values; ceilings default to 2.5 m; a room needs a name, a door and a photo (or "nothing to store") before setup can complete; overlapping rooms are flagged. The strict tape-measure gate of the first version was removed at the owner's request, so sizes are as accurate as the user draws them. |
| 3 | Storage objects and locations, inventory lists, Quick Add, quantities, restock, history, search | **Implemented and verified.** |
| 4 | 2D/3D rendering, room repair, planned objects, compartments, linked search highlights | **Implemented.** Verified: plan + 3D with numbered beacons, room-level edit with impact preview, checkpoints. Wall dragging by pointer is covered by unit tests of the geometry but was not exercised by hand on a touch device. |
| 5 | Auth, membership, cloud assets, realtime events, outbox, conflicts, sync UX | **Partly met — not claimed complete.** The protocol, outbox, dedup, conflict rules, roles and invites are implemented and run against the on-device backend. The Supabase adapter and `schema.sql` are written to the same contract but **have not been run against a live Supabase project**. Push notifications are not implemented (by design they would only prompt a refresh). |
| 6 | Reconstruction improvements, barcode/voice, PWA, accessibility, performance, polish | **Partly met.** Barcode and voice entry with fallbacks, installable manifest, offline shell, keyboard access and labelled controls are in. Reconstruction is the on-device coverage/quality check behind an interface — no metric reconstruction service is bundled. No formal accessibility audit or large-house performance benchmark has been done. |

## Known limitations

- Rooms are rectilinear (rectangle and L-shape templates); angled walls are not modelled.
- Wall thickness is a per-doorway value (default 100 mm) used to lay rooms out; it is not part of the gate.
- Timesliced live recordings are stored as one playable file per room segment. iOS Safari records MP4, Chrome records WebM; files are not transcoded.
- On-device mode shares data between browser tabs/profiles only. It is a real implementation of the protocol, not a substitute for the cloud backend.
