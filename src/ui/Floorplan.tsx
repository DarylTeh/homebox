import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import type { Connection, ID, Location, Room, StorageObject, UnitSystem } from '../domain/types';
import {
  DIRS, dragWall, outwardDir, roomBounds, roomPoints, rotate, toWorld, wallLen, wallLetter, wallStart,
  DEFAULT_DOOR_WIDTH_MM, type HouseLayout, type Pt,
} from '../domain/geometry';
import { formatLength } from '../domain/units';
import { displayName, templateFor } from '../domain/factory';

export interface Highlight {
  locationId: ID;
  n: number;
  current: boolean;
}

interface Props {
  rooms: Room[];
  connections: Connection[];
  layout: HouseLayout;
  system: UnitSystem;
  objects?: StorageObject[];
  locations?: Location[];
  selectedRoomId?: ID | null;
  focusWallId?: ID | null;
  selectedObjectId?: ID | null;
  badRoomIds?: Set<ID>;
  highlights?: Highlight[];
  showLetters?: boolean;
  showDims?: boolean;
  /** Enables dragging walls and furniture. Off in Store/List mode. */
  editable?: boolean;
  fitRoomId?: ID | null;
  onSelectRoom?: (id: ID) => void;
  onSelectWall?: (roomId: ID, wallId: ID) => void;
  onSelectObject?: (id: ID) => void;
  onSelectLocation?: (id: ID) => void;
  onDragWall?: (roomId: ID, wallIndex: number, deltaMm: number) => void;
  onMoveObject?: (id: ID, x: number, y: number) => void;
  label?: string;
}

interface View {
  x: number;
  y: number;
  w: number;
  h: number;
}

type Drag =
  | { kind: 'wall'; roomId: ID; index: number; delta: number }
  | { kind: 'object'; id: ID; x: number; y: number };

export const objectSize = (o: StorageObject): { w: number; d: number; h: number } => {
  const t = templateFor(o.kind).size;
  return { w: o.size.w ?? t.w, d: o.size.d ?? t.d, h: o.size.h ?? t.h };
};

/** Height of everything underneath a piece, so stacked storage is drawn at the right level. */
export function baseHeight(o: StorageObject, all: StorageObject[]): number {
  let h = 0;
  let cur = o;
  const seen = new Set<ID>();
  while (cur.onTopOf && !seen.has(cur.id)) {
    seen.add(cur.id);
    const below = all.find((x) => x.id === cur.onTopOf);
    if (!below) break;
    h += objectSize(below).h;
    cur = below;
  }
  return h;
}

export function Floorplan(p: Props) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ w: 600, h: 400 });
  const [view, setView] = useState<View>({ x: 0, y: 0, w: 6000, h: 4000 });
  const [drag, setDrag] = useState<Drag | null>(null);
  const pointers = useRef(new Map<number, Pt>());
  const moved = useRef(false);
  const gesture = useRef<{ startView: View; startMid: Pt; startDist: number } | null>(null);

  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth || 600, h: el.clientHeight || 400 }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Fit the view to the house, or to one room.
  const fitKey = `${p.fitRoomId ?? ''}|${p.rooms.length}|${Math.round(p.layout.bounds.maxX - p.layout.bounds.minX)}|${Math.round(p.layout.bounds.maxY - p.layout.bounds.minY)}|${size.w}x${size.h}`;
  useEffect(() => {
    let b = p.layout.bounds;
    const room = p.fitRoomId ? p.rooms.find((r) => r.id === p.fitRoomId) : null;
    const pl = room ? p.layout.placements[room.id] : null;
    if (room && pl) {
      const pts = roomPoints(room).map((q) => toWorld(pl, q));
      b = { minX: Math.min(...pts.map((q) => q.x)), minY: Math.min(...pts.map((q) => q.y)), maxX: Math.max(...pts.map((q) => q.x)), maxY: Math.max(...pts.map((q) => q.y)) };
    }
    const bw = Math.max(1000, b.maxX - b.minX);
    const bh = Math.max(1000, b.maxY - b.minY);
    // A single room gets more margin so the view buttons do not sit on its walls.
    const pad = room ? 1.55 : 1.28;
    const scale = Math.max((bw * pad) / size.w, (bh * pad) / size.h);
    const w = size.w * scale;
    const h = size.h * scale;
    setView({ x: (b.minX + b.maxX) / 2 - w / 2, y: (b.minY + b.maxY) / 2 - h / 2, w, h });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey]);

  /** mm per CSS pixel. */
  const px = view.w / size.w;

  const client = (e: { clientX: number; clientY: number }): Pt => {
    const r = svgRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  /* ----- pan & zoom ----- */
  const onPointerDown = (e: RPointerEvent) => {
    pointers.current.set(e.pointerId, client(e));
    moved.current = false;
    const pts = [...pointers.current.values()];
    const mid = pts.length > 1 ? { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 } : pts[0];
    gesture.current = { startView: view, startMid: mid, startDist: pts.length > 1 ? Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) : 0 };
  };
  const onPointerMove = (e: RPointerEvent) => {
    if (!pointers.current.has(e.pointerId) || drag) return;
    pointers.current.set(e.pointerId, client(e));
    const g = gesture.current;
    if (!g) return;
    const pts = [...pointers.current.values()];
    const mid = pts.length > 1 ? { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 } : pts[0];
    const dx = mid.x - g.startMid.x;
    const dy = mid.y - g.startMid.y;
    if (Math.hypot(dx, dy) > 6) moved.current = true;
    if (!moved.current && pts.length < 2) return;
    let zoom = 1;
    if (pts.length > 1 && g.startDist > 0) {
      zoom = g.startDist / Math.max(10, Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y));
      moved.current = true;
    }
    const s = g.startView.w / size.w;
    const w = g.startView.w * zoom;
    const h = g.startView.h * zoom;
    // Keep the gesture's start point under the fingers.
    const anchor = { x: g.startView.x + g.startMid.x * s, y: g.startView.y + g.startMid.y * s };
    setView({ x: anchor.x - mid.x * s * zoom, y: anchor.y - mid.y * s * zoom, w, h });
  };
  const onPointerUp = (e: RPointerEvent) => {
    pointers.current.delete(e.pointerId);
    gesture.current = null;
  };
  const onWheel = useCallback(
    (e: WheelEvent) => {
      e.preventDefault();
      const c = client(e);
      const zoom = Math.exp(e.deltaY * 0.0015);
      setView((v) => {
        const s = v.w / size.w;
        const ax = v.x + c.x * s;
        const ay = v.y + c.y * s;
        const w = Math.min(400_000, Math.max(800, v.w * zoom));
        const k = w / v.w;
        return { x: ax - c.x * s * k, y: ay - c.y * s * k, w, h: v.h * k };
      });
    },
    [size.w],
  );
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [onWheel]);

  const zoomBy = (k: number) => setView((v) => ({ x: v.x + (v.w - v.w * k) / 2, y: v.y + (v.h - v.h * k) / 2, w: v.w * k, h: v.h * k }));

  /* ----- element drags (edit mode) ----- */
  const startElementDrag = (e: RPointerEvent, init: Drag, onMove: (worldDelta: Pt) => Drag, onEnd: (d: Drag, wasDrag: boolean) => void) => {
    e.stopPropagation();
    const start = client(e);
    const target = e.currentTarget as Element;
    target.setPointerCapture(e.pointerId);
    let last = init;
    let was = false;
    const move = (ev: PointerEvent) => {
      const c = client(ev);
      const d = { x: (c.x - start.x) * px, y: (c.y - start.y) * px };
      if (Math.hypot(c.x - start.x, c.y - start.y) > 6) was = true;
      if (!was) return;
      last = onMove(d);
      setDrag(last);
    };
    const up = () => {
      target.removeEventListener('pointermove', move as EventListener);
      target.removeEventListener('pointerup', up);
      target.removeEventListener('pointercancel', up);
      setDrag(null);
      onEnd(last, was);
    };
    target.addEventListener('pointermove', move as EventListener);
    target.addEventListener('pointerup', up);
    target.addEventListener('pointercancel', up);
  };

  const objectsByRoom = useMemo(() => {
    const m = new Map<ID, StorageObject[]>();
    // Pieces standing on another are drawn last, so the one on top is the one you tap.
    const ordered = [...(p.objects ?? [])].sort((a, b) => baseHeight(a, p.objects ?? []) - baseHeight(b, p.objects ?? []));
    for (const o of ordered) m.set(o.roomId, [...(m.get(o.roomId) ?? []), o]);
    return m;
  }, [p.objects]);

  const font = 12 * px;
  const hlByLocation = new Map((p.highlights ?? []).map((h) => [h.locationId, h]));
  const beacons: { h: Highlight; at: Pt }[] = [];

  return (
    <svg
      ref={svgRef}
      className="plan"
      viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
      role="group"
      aria-label={p.label ?? 'Floor plan'}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        const step = view.w * 0.1;
        if (e.key === 'ArrowLeft') setView((v) => ({ ...v, x: v.x - step }));
        else if (e.key === 'ArrowRight') setView((v) => ({ ...v, x: v.x + step }));
        else if (e.key === 'ArrowUp') setView((v) => ({ ...v, y: v.y - step }));
        else if (e.key === 'ArrowDown') setView((v) => ({ ...v, y: v.y + step }));
        else if (e.key === '+' || e.key === '=') zoomBy(0.8);
        else if (e.key === '-') zoomBy(1.25);
      }}
      tabIndex={0}
    >
      {p.rooms.map((room0) => {
        const pl = p.layout.placements[room0.id];
        if (!pl) return null;
        // Live preview while a wall is dragged.
        let room = room0;
        let shift: Pt = { x: 0, y: 0 };
        if (drag?.kind === 'wall' && drag.roomId === room0.id) {
          const r = dragWall(room0, drag.index, drag.delta);
          room = { ...room0, walls: room0.walls.map((w, i) => ({ ...w, length: { ...w.length, mm: r.lengths[i] } })) };
          shift = { x: -r.originShift.x, y: -r.originShift.y };
        }
        const pts = roomPoints(room);
        const b = roomBounds(room);
        const centre = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
        const sel = p.selectedRoomId === room.id;
        const cls = `room${sel ? ' sel' : ''}${p.selectedRoomId && !sel ? ' dim' : ''}${p.badRoomIds?.has(room.id) ? ' bad' : ''}`;
        const upright = `rotate(${-pl.rot * 90})`;
        const conns = p.connections.filter((c) => c.kind !== 'stairs' && (c.a.roomId === room.id || c.b?.roomId === room.id));
        return (
          <g key={room.id} className={cls} transform={`translate(${pl.x} ${pl.y}) rotate(${pl.rot * 90}) translate(${shift.x} ${shift.y})`}>
            <polygon
              className="room-fill"
              points={pts.slice(0, -1).map((q) => `${q.x},${q.y}`).join(' ')}
              tabIndex={p.onSelectRoom ? 0 : undefined}
              role={p.onSelectRoom ? 'button' : undefined}
              aria-label={`${room.name}${sel ? ', selected' : ''}`}
              aria-pressed={p.onSelectRoom ? sel : undefined}
              onClick={() => !moved.current && p.onSelectRoom?.(room.id)}
              onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), p.onSelectRoom?.(room.id))}
            />
            {/* floor zones */}
            {(p.locations ?? []).filter((l) => l.roomId === room.id && !l.objectId && l.rect).map((l) => {
              const h = hlByLocation.get(l.id);
              if (h) beacons.push({ h, at: toWorld(pl, { x: l.rect!.x, y: l.rect!.y }) });
              return (
                <g key={l.id}>
                  <rect
                    className="zone" x={l.rect!.x - l.rect!.w / 2} y={l.rect!.y - l.rect!.d / 2} width={l.rect!.w} height={l.rect!.d} rx={60}
                    tabIndex={p.onSelectLocation ? 0 : undefined} role="button" aria-label={`${displayName(l)} in ${room.name}`}
                    onClick={(e) => { e.stopPropagation(); if (!moved.current) p.onSelectLocation?.(l.id); }}
                    onKeyDown={(e) => e.key === 'Enter' && p.onSelectLocation?.(l.id)}
                  />
                  {h && <rect className={`hl${h.current ? ' cur' : ''}`} x={l.rect!.x - l.rect!.w / 2} y={l.rect!.y - l.rect!.d / 2} width={l.rect!.w} height={l.rect!.d} rx={60} />}
                </g>
              );
            })}
            {/* storage objects */}
            {(objectsByRoom.get(room.id) ?? []).map((o) => {
              const s = objectSize(o);
              const pos = drag?.kind === 'object' && drag.id === o.id ? { x: drag.x, y: drag.y } : { x: o.x, y: o.y };
              const hl = (p.locations ?? []).map((l) => (l.objectId === o.id ? hlByLocation.get(l.id) : undefined)).filter(Boolean) as Highlight[];
              const top = hl.find((h) => h.current) ?? hl[0];
              if (top) beacons.push({ h: top, at: toWorld(pl, pos) });
              return (
                <g key={o.id} transform={`translate(${pos.x} ${pos.y}) rotate(${o.rot})`}>
                  <rect
                    className={`obj${o.provenance === 'planned' ? ' planned' : ''}${p.selectedObjectId === o.id ? ' sel' : ''}`}
                    x={-s.w / 2} y={-s.d / 2} width={s.w} height={s.d} rx={30}
                    tabIndex={p.onSelectObject ? 0 : undefined} role="button"
                    aria-label={`${displayName(o)} in ${room.name}${o.provenance === 'planned' ? ' (planned)' : ''}`}
                    onClick={(e) => { e.stopPropagation(); if (!moved.current) p.onSelectObject?.(o.id); }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') p.onSelectObject?.(o.id);
                      if (p.editable && p.onMoveObject && e.key.startsWith('Arrow')) {
                        e.preventDefault();
                        const d = { ArrowLeft: [-50, 0], ArrowRight: [50, 0], ArrowUp: [0, -50], ArrowDown: [0, 50] }[e.key]!;
                        p.onMoveObject(o.id, o.x + d[0], o.y + d[1]);
                      }
                    }}
                    onPointerDown={
                      p.editable && p.onMoveObject
                        ? (e) =>
                            startElementDrag(
                              e,
                              { kind: 'object', id: o.id, x: o.x, y: o.y },
                              (d) => {
                                const l = rotate(d, 4 - (pl.rot % 4));
                                const hw = (o.rot % 180 === 0 ? s.w : s.d) / 2;
                                const hd = (o.rot % 180 === 0 ? s.d : s.w) / 2;
                                const snap = (v: number) => Math.round(v / 50) * 50;
                                return {
                                  kind: 'object', id: o.id,
                                  x: Math.min(b.maxX - hw, Math.max(b.minX + hw, snap(o.x + l.x))),
                                  y: Math.min(b.maxY - hd, Math.max(b.minY + hd, snap(o.y + l.y))),
                                };
                              },
                              (d, was) => {
                                if (was && d.kind === 'object') p.onMoveObject!(o.id, d.x, d.y);
                                else p.onSelectObject?.(o.id);
                              },
                            )
                        : undefined
                    }
                  />
                  {top && <rect className={`hl${top.current ? ' cur' : ''}`} x={-s.w / 2} y={-s.d / 2} width={s.w} height={s.d} rx={30} />}
                  {(() => {
                    // Name the piece once it is drawn large enough to hold a few letters.
                    const turned = (o.rot + pl.rot * 90) % 180 !== 0;
                    const chars = Math.floor((turned ? s.d : s.w) / px / 5.6);
                    const name = displayName(o);
                    if (chars < 5 || (turned ? s.w : s.d) / px < 13) return null;
                    return (
                      <text className="obj-label" fontSize={font * 0.8} textAnchor="middle" dominantBaseline="central" transform={`rotate(${-(o.rot + pl.rot * 90)})`}>
                        {name.length > chars ? name.slice(0, chars - 1) + '…' : name}
                      </text>
                    );
                  })()}
                </g>
              );
            })}
            {/* walls */}
            {room.walls.map((w, i) => {
              const a = pts[i];
              const c = pts[i + 1];
              const mid = { x: (a.x + c.x) / 2, y: (a.y + c.y) / 2 };
              const inward = DIRS[(w.dir + 1) % 4];
              const lp = { x: mid.x + inward.x * 16 * px, y: mid.y + inward.y * 16 * px };
              const unverified = !w.length.verified;
              const focus = p.focusWallId === w.id;
              const canDrag = !!(p.editable && p.onDragWall);
              return (
                <g key={w.id}>
                  <line className={`wall${unverified ? ' unverified' : ''}${focus ? ' focus' : ''}`} x1={a.x} y1={a.y} x2={c.x} y2={c.y} />
                  {(p.onSelectWall || canDrag) && (
                    <line
                      className={`wall-hit${canDrag ? ' drag' : ''}`} x1={a.x} y1={a.y} x2={c.x} y2={c.y}
                      onClick={canDrag ? undefined : (e) => { e.stopPropagation(); if (!moved.current) p.onSelectWall?.(room.id, w.id); }}
                      onPointerDown={
                        canDrag
                          ? (e) => {
                              const n = rotate(DIRS[outwardDir(w.dir)], pl.rot);
                              startElementDrag(
                                e,
                                { kind: 'wall', roomId: room.id, index: i, delta: 0 },
                                (d) => ({ kind: 'wall', roomId: room.id, index: i, delta: Math.round((d.x * n.x + d.y * n.y) / 50) * 50 }),
                                (d, was) => {
                                  if (was && d.kind === 'wall' && d.delta !== 0) p.onDragWall!(room.id, i, d.delta);
                                  else if (!was) p.onSelectWall?.(room.id, w.id);
                                },
                              );
                            }
                          : undefined
                      }
                    />
                  )}
                  {p.showDims && (
                    <g
                      transform={`translate(${lp.x} ${lp.y}) ${upright}`}
                      className={p.onSelectWall ? 'dim-btn' : undefined}
                      role={p.onSelectWall ? 'button' : undefined}
                      tabIndex={p.onSelectWall ? 0 : undefined}
                      aria-label={`${room.name} wall ${wallLetter(i)}: ${w.length.mm === null ? 'not measured' : formatLength(w.length.mm, p.system)}${unverified && w.length.mm !== null ? ', estimate' : ''}. Edit`}
                      onClick={(e) => { e.stopPropagation(); if (!moved.current) p.onSelectWall?.(room.id, w.id); }}
                      onKeyDown={(e) => e.key === 'Enter' && p.onSelectWall?.(room.id, w.id)}
                    >
                      <text className={`dim${unverified ? ' unverified' : ''}`} fontSize={font * 0.95} textAnchor="middle" dominantBaseline="central">
                        {w.length.mm === null ? '?' : `${unverified ? '~' : ''}${formatLength(wallLen(w), p.system)}`}
                      </text>
                    </g>
                  )}
                  {p.showLetters && (
                    <g transform={`translate(${mid.x - inward.x * 20 * px} ${mid.y - inward.y * 20 * px}) ${upright}`}>
                      <circle className="letter-bg" r={11 * px} />
                      <text className="letter" fontSize={font} textAnchor="middle" dominantBaseline="central">{wallLetter(i)}</text>
                    </g>
                  )}
                </g>
              );
            })}
            {/* openings */}
            {conns.map((c) => {
              const end = c.a.roomId === room.id ? c.a : c.b!;
              if (!end.wallId) return null;
              const ws = wallStart(room, end.wallId);
              if (!ws) return null;
              const width = Math.min(c.width.mm ?? DEFAULT_DOOR_WIDTH_MM, ws.length);
              const off = end.offset.mm ?? (ws.length - width) / 2;
              const d = DIRS[ws.dir];
              const s = { x: ws.start.x + d.x * off, y: ws.start.y + d.y * off };
              const t = { x: s.x + d.x * width, y: s.y + d.y * width };
              const n = DIRS[(ws.dir + 1) % 4];
              return (
                <g key={c.id + end.roomId}>
                  <line className="opening" x1={s.x} y1={s.y} x2={t.x} y2={t.y} />
                  {c.kind === 'door' ? end === c.a && (
                    <path className="opening-mark swing" d={`M${s.x} ${s.y} L${s.x + n.x * width} ${s.y + n.y * width} A${width} ${width} 0 0 0 ${t.x} ${t.y}`} />
                  ) : (
                    <line className="opening-mark" x1={s.x} y1={s.y} x2={t.x} y2={t.y} strokeDasharray={`${4 * px} ${4 * px}`} />
                  )}
                </g>
              );
            })}
            <g transform={`translate(${centre.x} ${centre.y}) ${upright}`}>
              <text className="room-name" fontSize={font * 1.25} textAnchor="middle" dominantBaseline="central">{room.name}</text>
            </g>
          </g>
        );
      })}
      {beacons.map(({ h, at }) => (
        <g
          key={h.locationId} className={`beacon${h.current ? ' cur' : ''}`} transform={`translate(${at.x} ${at.y - 26 * px})`}
          role="button" tabIndex={0} aria-label={`Search result ${h.n}`}
          onClick={(e) => { e.stopPropagation(); p.onSelectLocation?.(h.locationId); }}
          onKeyDown={(e) => e.key === 'Enter' && p.onSelectLocation?.(h.locationId)}
        >
          <path d={`M0 ${22 * px} L${-7 * px} ${8 * px} L${7 * px} ${8 * px} Z`} fill="var(--accent)" />
          <circle r={13 * px} />
          <text fontSize={font} textAnchor="middle" dominantBaseline="central">{h.n}</text>
        </g>
      ))}
    </svg>
  );
}
