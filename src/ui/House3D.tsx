import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { Connection, ID, Location, Room, StorageObject } from '../domain/types';
import {
  DEFAULT_CEILING_MM, DEFAULT_DOOR_HEIGHT_MM, DEFAULT_DOOR_WIDTH_MM, DIRS, roomPoints, rotate, toWorld, wallStart, type HouseLayout,
} from '../domain/geometry';
import { baseHeight, objectSize, type Highlight } from './Floorplan';

interface Props {
  rooms: Room[];
  connections: Connection[];
  layout: HouseLayout;
  objects: StorageObject[];
  locations: Location[];
  selectedRoomId: ID | null;
  highlights: Highlight[];
  onSelectRoom: (id: ID) => void;
  onSelectObject: (id: ID) => void;
  onSelectLocation: (id: ID) => void;
  onUnavailable: () => void;
}

const M = 0.001; // mm -> metres

function cssColor(name: string): THREE.Color {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#888';
  return new THREE.Color(v);
}

function numberSprite(n: number, current: boolean): THREE.Sprite {
  const c = document.createElement('canvas');
  c.width = c.height = 96;
  const g = c.getContext('2d')!;
  g.fillStyle = current ? '#2a241d' : '#b9502b';
  g.beginPath();
  g.arc(48, 48, 40, 0, Math.PI * 2);
  g.fill();
  g.lineWidth = 6;
  g.strokeStyle = '#fff';
  g.stroke();
  g.fillStyle = '#fff';
  g.font = 'bold 46px system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(String(n), 48, 51);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  s.renderOrder = 10;
  return s;
}

/**
 * Dollhouse view built from the measured plan: floors, inward-facing walls
 * (so the near walls never hide a room), door openings, storage boxes and
 * search beacons. Geometry is a few hundred triangles even for a large
 * house, and the scene renders on demand rather than every frame.
 */
export default function House3D(p: Props) {
  const host = useRef<HTMLDivElement>(null);
  const three = useRef<{ renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.PerspectiveCamera; controls: OrbitControls; render: () => void } | null>(null);
  const pulse = useRef<THREE.Material[]>([]);
  const framed = useRef('');
  const handlers = useRef(p);
  handlers.current = p;
  const [failed, setFailed] = useState(false);

  /* one-time renderer set-up */
  useEffect(() => {
    const el = host.current!;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      setFailed(true);
      handlers.current.onUnavailable();
      return;
    }
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    el.appendChild(renderer.domElement);
    renderer.domElement.setAttribute('aria-label', '3D view of the house. Drag to orbit, pinch or scroll to zoom. The floor plan view offers the same selections with a keyboard.');
    renderer.domElement.setAttribute('role', 'img');
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 500);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.maxPolarAngle = Math.PI / 2 - 0.08;
    controls.enableDamping = false;
    let queued = false;
    const render = () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        renderer.render(scene, camera);
      });
    };
    controls.addEventListener('change', render);
    const resize = () => {
      const w = el.clientWidth || 300;
      const h = el.clientHeight || 300;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      render();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();

    // Tap / click selection (ignoring orbit drags).
    let down: { x: number; y: number } | null = null;
    const ray = new THREE.Raycaster();
    const onDown = (e: PointerEvent) => (down = { x: e.clientX, y: e.clientY });
    const onUp = (e: PointerEvent) => {
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) return;
      const r = renderer.domElement.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
      const hits = ray.intersectObjects(scene.children, true).filter((h) => h.object.userData.pick);
      const pickOf = (kind: string) => hits.find((h) => h.object.userData.pick === kind);
      const hit = pickOf('location') ?? pickOf('object') ?? pickOf('room');
      if (!hit) return;
      const { pick, id } = hit.object.userData as { pick: string; id: ID };
      if (pick === 'location') handlers.current.onSelectLocation(id);
      else if (pick === 'object') handlers.current.onSelectObject(id);
      else handlers.current.onSelectRoom(id);
    };
    renderer.domElement.addEventListener('pointerdown', onDown);
    renderer.domElement.addEventListener('pointerup', onUp);

    // Gentle pulse for search highlights; runs only while there are any.
    let raf = 0;
    const tick = (t: number) => {
      raf = requestAnimationFrame(tick);
      if (!pulse.current.length || document.hidden) return;
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const k = reduce ? 0.5 : 0.35 + 0.25 * Math.sin(t / 260);
      pulse.current.forEach((m) => (m.opacity = k));
      renderer.render(scene, camera);
    };
    raf = requestAnimationFrame(tick);

    three.current = { renderer, scene, camera, controls, render };
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      controls.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      three.current = null;
    };
  }, []);

  /* rebuild the scene when the model changes */
  useEffect(() => {
    const t = three.current;
    if (!t) return;
    const { scene } = t;
    scene.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose?.();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      (Array.isArray(mat) ? mat : mat ? [mat] : []).forEach((x) => {
        (x as THREE.SpriteMaterial).map?.dispose?.();
        x.dispose();
      });
    });
    scene.clear();
    pulse.current = [];

    const col = {
      floor: cssColor('--raised'), floorSel: cssColor('--accent-soft'), wall: cssColor('--surface'), wallUnv: cssColor('--warn'),
      obj: cssColor('--line-2'), plan: cssColor('--plan'), accent: cssColor('--accent'), zone: cssColor('--ok'), edge: cssColor('--ink-2'),
    };
    scene.add(new THREE.HemisphereLight(0xffffff, 0x998877, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.1);
    sun.position.set(6, 12, 4);
    scene.add(sun);

    const cx = (p.layout.bounds.minX + p.layout.bounds.maxX) / 2;
    const cy = (p.layout.bounds.minY + p.layout.bounds.maxY) / 2;
    const V = (x: number, y: number, h = 0) => new THREE.Vector3((x - cx) * M, h * M, (y - cy) * M);
    const hl = new Map(p.highlights.map((h) => [h.locationId, h]));

    for (const room of p.rooms) {
      const pl = p.layout.placements[room.id];
      if (!pl) continue;
      const sel = p.selectedRoomId === room.id;
      const dim = !!p.selectedRoomId && !sel;
      const local = roomPoints(room);
      const pts = local.map((q) => toWorld(pl, q));
      const height = room.ceiling.mm ?? DEFAULT_CEILING_MM;

      // floor
      const shape = new THREE.Shape(pts.slice(0, -1).map((q) => new THREE.Vector2((q.x - cx) * M, -(q.y - cy) * M)));
      const floor = new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshLambertMaterial({ color: sel ? col.floorSel : col.floor, transparent: dim, opacity: dim ? 0.6 : 1 }));
      floor.rotation.x = -Math.PI / 2;
      floor.userData = { pick: 'room', id: room.id };
      scene.add(floor);

      // walls, split around openings
      room.walls.forEach((w, i) => {
        const a = pts[i];
        const b = pts[i + 1];
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        if (len < 1) return;
        const dir = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
        const inward = rotate(DIRS[(w.dir + 1) % 4], pl.rot);
        const mat = new THREE.MeshLambertMaterial({
          color: w.length.verified ? col.wall : col.wallUnv, side: THREE.FrontSide, transparent: dim || !w.length.verified, opacity: dim ? 0.35 : w.length.verified ? 1 : 0.55,
        });
        const piece = (from: number, to: number, y0: number, y1: number) => {
          if (to - from < 5 || y1 - y0 < 5) return;
          const g = new THREE.PlaneGeometry((to - from) * M, (y1 - y0) * M);
          const m = new THREE.Mesh(g, mat);
          const mid = (from + to) / 2;
          m.position.copy(V(a.x + dir.x * mid, a.y + dir.y * mid, (y0 + y1) / 2));
          m.rotation.y = Math.atan2(inward.x, inward.y);
          scene.add(m);
        };
        const openings = p.connections
          .filter((c) => c.kind !== 'stairs')
          .flatMap((c) => [c.a, c.b].filter((e) => e && e.roomId === room.id && e.wallId === w.id).map((e) => ({ c, e: e! })))
          .map(({ c, e }) => {
            const ws = wallStart(room, w.id)!;
            const width = Math.min(c.width.mm ?? DEFAULT_DOOR_WIDTH_MM, ws.length);
            const off = e.offset.mm ?? (ws.length - width) / 2;
            return { from: Math.max(0, off), to: Math.min(len, off + width), top: Math.min(height, c.height.mm ?? DEFAULT_DOOR_HEIGHT_MM) };
          })
          .sort((x, y) => x.from - y.from);
        let cursor = 0;
        for (const o of openings) {
          piece(cursor, o.from, 0, height);
          piece(o.from, o.to, o.top, height);
          cursor = Math.max(cursor, o.to);
        }
        piece(cursor, len, 0, height);
      });

      // floor zones
      for (const l of p.locations.filter((x) => x.roomId === room.id && !x.objectId && x.rect)) {
        const c = toWorld(pl, { x: l.rect!.x, y: l.rect!.y });
        const swap = pl.rot % 2 === 1;
        const g = new THREE.BoxGeometry((swap ? l.rect!.d : l.rect!.w) * M, 0.02, (swap ? l.rect!.w : l.rect!.d) * M);
        const h = hl.get(l.id);
        const m = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color: h ? col.accent : col.zone, transparent: true, opacity: h ? 0.5 : 0.35 }));
        m.position.copy(V(c.x, c.y, 12));
        m.userData = { pick: 'location', id: l.id };
        if (h) {
          pulse.current.push(m.material as THREE.Material);
          const s = numberSprite(h.n, h.current);
          s.position.copy(V(c.x, c.y, 700));
          s.scale.setScalar(0.42);
          s.userData = { pick: 'location', id: l.id };
          scene.add(s);
        }
        scene.add(m);
      }

      // storage
      for (const o of p.objects.filter((x) => x.roomId === room.id)) {
        const s = objectSize(o);
        const c = toWorld(pl, { x: o.x, y: o.y });
        const planned = o.provenance === 'planned';
        const group = new THREE.Group();
        group.position.copy(V(c.x, c.y, baseHeight(o, p.objects)));
        group.rotation.y = -THREE.MathUtils.degToRad(o.rot + pl.rot * 90);
        const box = new THREE.BoxGeometry(s.w * M, s.h * M, s.d * M);
        const body = new THREE.Mesh(box, new THREE.MeshLambertMaterial({ color: planned ? col.plan : col.obj, transparent: planned || dim, opacity: planned ? 0.18 : dim ? 0.5 : 1 }));
        body.position.y = (s.h / 2) * M;
        body.userData = { pick: 'object', id: o.id };
        group.add(body);
        const edges = new THREE.LineSegments(new THREE.EdgesGeometry(box), new THREE.LineBasicMaterial({ color: planned ? col.plan : col.edge }));
        edges.position.copy(body.position);
        group.add(edges);

        // highlighted places: a slice of the object (inside) or a slab on a level (on)
        const locs = p.locations.filter((l) => l.objectId === o.id).sort((x, y) => x.index - y.index);
        const lit = locs.filter((l) => hl.has(l.id));
        lit.forEach((l) => {
          const h = hl.get(l.id)!;
          const i = locs.indexOf(l);
          const n = locs.length;
          const isTop = l.relation === 'on' && i === n - 1;
          const slotH = s.h / n;
          const y0 = isTop ? s.h : i * slotH;
          const hh = isTop ? 40 : slotH;
          const g = new THREE.BoxGeometry((s.w + 30) * M, hh * M, (s.d + 30) * M);
          const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: col.accent, transparent: true, opacity: 0.5, depthWrite: false }));
          m.position.y = (y0 + hh / 2) * M;
          m.userData = { pick: 'location', id: l.id };
          m.renderOrder = 5;
          pulse.current.push(m.material as THREE.Material);
          group.add(m);
        });
        const top = lit.map((l) => hl.get(l.id)!).sort((x, y) => Number(y.current) - Number(x.current))[0];
        if (top) {
          const sp = numberSprite(top.n, top.current);
          sp.position.y = (s.h + 450) * M;
          sp.scale.setScalar(0.42);
          sp.userData = { pick: 'location', id: top.locationId };
          group.add(sp);
        }
        scene.add(group);
      }
    }

    // frame the house, or the selected room
    let b = p.layout.bounds;
    const selRoom = p.rooms.find((r) => r.id === p.selectedRoomId);
    if (selRoom && p.layout.placements[selRoom.id]) {
      const pts = roomPoints(selRoom).map((q) => toWorld(p.layout.placements[selRoom.id], q));
      b = { minX: Math.min(...pts.map((q) => q.x)), minY: Math.min(...pts.map((q) => q.y)), maxX: Math.max(...pts.map((q) => q.x)), maxY: Math.max(...pts.map((q) => q.y)) };
    }
    const target = V((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, 600);
    const span = Math.max(b.maxX - b.minX, b.maxY - b.minY, 2500) * M;
    // Only move the camera when what is framed changes, not on every data edit.
    const frameKey = `${p.selectedRoomId}|${Math.round(span * 10)}|${p.rooms.length}`;
    if (framed.current !== frameKey) {
      framed.current = frameKey;
      t.controls.target.copy(target);
      t.camera.position.set(target.x + span * 0.55, span * 1.15, target.z + span * 1.05);
    }
    t.controls.minDistance = 1;
    t.controls.maxDistance = Math.max(60, span * 6);
    t.controls.update();
    t.render();
  }, [p.rooms, p.connections, p.layout, p.objects, p.locations, p.selectedRoomId, p.highlights]);

  if (failed) return null;
  return <div ref={host} style={{ position: 'absolute', inset: 0 }} />;
}
