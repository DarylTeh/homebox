import type { Connection, Entity, ID, Item, Location, Room, StorageKind, StorageObject } from './types';
import { base, entered, makeConnection, makeItem, makeLocation, makeRoom, makeStorage, makeWalls } from './factory';

/**
 * A small, fully measured demo flat with storage and inventory. Used by
 * "Load sample house" so the app can be explored without recording a real
 * walk-through. It is flagged as sample data on the house.
 */
export function buildSample(houseId: ID, userId: ID, levelId: ID): Entity[] {
  const out: Entity[] = [];
  const m = (mm: number) => entered(mm, userId);

  const room = (name: string, order: number, w: number, d: number): Room => {
    const r = makeRoom(houseId, userId, levelId, order, name);
    r.walls = makeWalls('rect').map((wall, i) => ({ ...wall, length: m(i % 2 === 0 ? w : d) }));
    r.ceiling = m(2500);
    r.confirmed = true;
    r.version = 0;
    out.push(r);
    return r;
  };
  const entry = room('Entryway', 0, 2000, 2400);
  const kitchen = room('Kitchen', 1, 3600, 2400);
  const living = room('Living room', 2, 4200, 3800);
  const bedroom = room('Bedroom', 3, 3200, 3400);

  const door = (a: Room, aWall: number, aOff: number, b: Room | null, bWall: number, bOff: number, width: number, kind: Connection['kind'] = 'door') => {
    const c = makeConnection(houseId, userId, kind, a.id, b?.id ?? null, false);
    c.a = { roomId: a.id, wallId: a.walls[aWall].id, offset: m(aOff) };
    if (b) c.b = { roomId: b.id, wallId: b.walls[bWall].id, offset: m(bOff) };
    c.width = m(width);
    c.height = m(2000);
    c.confirmed = true;
    out.push(c);
  };
  door(entry, 3, 700, null, 0, 0, 900);
  door(entry, 1, 800, kitchen, 3, 800, 800);
  door(entry, 2, 500, living, 0, 600, 900, 'opening');
  door(living, 1, 1500, bedroom, 3, 1300, 800);

  const objects: Record<string, { o: StorageObject; l: Location[] }> = {};
  const store = (key: string, r: Room, kind: StorageKind, name: string | null, x: number, y: number, size: [number, number, number], rot: 0 | 90 = 0, planned = false) => {
    const { object, locations } = makeStorage(houseId, userId, r.id, kind, planned ? 'planned' : 'manual', 1, { x, y });
    object.name = name;
    object.rot = rot;
    object.size = { w: size[0], d: size[1], h: size[2] };
    object.sizeVerified = !planned;
    out.push(object, ...locations);
    objects[key] = { o: object, l: locations };
  };
  store('shoes', entry, 'shoe_rack', null, 1000, 2230, [800, 300, 600]);
  store('table', entry, 'table', 'Entryway table', 1780, 400, [700, 400, 780], 90);
  store('fridge', kitchen, 'fridge', null, 3260, 340, [600, 650, 1750]);
  store('counter', kitchen, 'counter', null, 1500, 310, [2400, 600, 900]);
  store('pantry', kitchen, 'cupboard', 'Pantry cupboard', 3300, 2130, [600, 500, 2000]);
  store('shelf', living, 'shelf', 'Bookshelf', 3000, 3640, [1200, 300, 1900]);
  store('tv', living, 'drawers', 'TV console', 160 + 100, 2200, [1400, 450, 500], 90);
  store('wardrobe', bedroom, 'cupboard', 'Wardrobe', 2900, 1200, [1600, 580, 2100], 90);
  store('underbed', bedroom, 'bin', 'Under-bed box', 1500, 2800, [800, 500, 180], 0, true);

  const zone = makeLocation(houseId, userId, living.id, null, 'floor_zone', 'at', 'Floor zone', 0, 'manual', { x: 3700, y: 600, w: 800, d: 900 });
  zone.name = 'Corner by the window';
  out.push(zone);

  const item = (name: string, loc: Location, fields: Partial<Item> = {}) => out.push(makeItem(houseId, userId, { name, locationId: loc.id, ...fields }));
  const L = (key: string, i: number) => objects[key].l[i];
  item('USB-C cable', L('table', 0), { qty: 3, category: 'Electronics', aliases: ['charger cable', 'type c'], specs: '1 m, 60 W' });
  item('House keys (spare)', L('table', 0), { qty: 2, category: 'Household' });
  item('Running shoes', L('shoes', 0), { qty: 1, unit: 'pair', size: 'EU 43' });
  item('Rubber bands', L('tv', 0), { qty: 1, unit: 'box', category: 'Stationery' });
  item('AA batteries', L('tv', 1), { qty: 0, category: 'Electronics', lowStockAt: 4, aliases: ['double a'] });
  item('HDMI cable', L('tv', 2), { qty: 2, category: 'Electronics', specs: '2 m' });
  item('Vanilla ice cream', L('fridge', 0), { qty: 2, unit: 'tub', category: 'Food', expiry: new Date(Date.now() + 40 * 864e5).toISOString().slice(0, 10) });
  item('Milk', L('fridge', 1), { qty: 1, unit: 'l', qtyKind: 'measure', category: 'Food', lowStockAt: 1, expiry: new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10) });
  item('Olive oil', L('pantry', 0), { qty: 500, unit: 'ml', qtyKind: 'measure', category: 'Food' });
  item('Rice', L('pantry', 1), { qty: 2, unit: 'kg', qtyKind: 'measure', category: 'Food', lowStockAt: 1 });
  item('Dish soap', L('counter', 1), { qty: 0, unit: 'bottle', category: 'Cleaning' });
  item('Passport', L('wardrobe', 0), { qty: 2, category: 'Documents', notes: 'In the blue folder' });
  item('Winter blanket', L('underbed', 0), { qty: 1, category: 'Bedding' });
  item('Board games', L('shelf', 1), { qty: 6, category: 'Games' });
  item('Umbrella', zone, { qty: 2, category: 'Household' });
  item('Yoga mat', zone, { qty: 1, category: 'Sport' });

  // The sample has no footage; mark provenance explicitly rather than pretending.
  void base;
  return out;
}
