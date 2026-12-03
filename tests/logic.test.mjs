// Tests for the pure game logic in js/logic.js. It is a plain browser script that defines the
// global RB, so it runs here in a Node vm context with no DOM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const ctx = {};
vm.createContext(ctx);
vm.runInContext(readFileSync(new URL('../js/logic.js', import.meta.url), 'utf8'), ctx, { filename: 'js/logic.js' });
const R = ctx.RB;
assert.ok(R, 'js/logic.js must define the global RB');

const W1 = R.WORLDS[0].tracks;
// drive the player with a bot until the race ends or the time runs out; returns seconds raced
function drive(r, style, maxT = 400) {
  const p = r.cars[0];
  while (!p.done && r.t < maxT) { R.input(r, R.botInput(r, p, style)); R.stepRace(r, 1 / 20); }
  return p.finishT;
}
function freshRace(trackId, seed = 3, carId) {
  const s = R.newState(seed);
  if (carId) { s.owned.push(carId); s.cars[carId] = R._newCar(carId); s.car = carId; }
  return { s, r: R.startRace(s, trackId) };
}

test('world table: five worlds, the first has three tracks of 2 or 3 laps', () => {
  assert.equal(R.WORLDS.length, 5);
  assert.equal(W1.length, 3);
  for (const id of W1) assert.ok([2, 3].includes(R.TRACKS[id].laps), id);
});

test('every track is a closed loop with sane geometry', () => {
  for (const id of Object.keys(R.TRACKS)) {
    const g = R.track(id);
    assert.ok(g.L > 150, id + ' lap length ' + g.L);
    const a = g.samples[0], b = g.samples[g.samples.length - 1];
    assert.ok(Math.hypot(a.x - b.x, a.z - b.z) < 1.5, id + ' closes');
    // a point on the centreline maps back to its own arc length with zero offset
    const m = g.samples[Math.floor(g.samples.length / 3)];
    const q = g.query(m.x, m.z);
    assert.ok(Math.abs(q.s - m.s) < 1 && Math.abs(q.d) < 0.3, id + ' query');
  }
});

test('separate parts of every track are at least 16 cells apart except at bridge crossovers, and query snaps to the right stretch out to the walls', () => {
  for (const id of Object.keys(R.TRACKS)) {
    const g = R.track(id), S = g.samples.slice(0, g.n), lim = g.hw + R.RUNOFF;
    // stretches 40+ cells apart along the loop (more than a hairpin's turn) must be 16+ cells apart on the ground
    for (let i = 0; i < S.length; i += 2) for (let j = i + 2; j < S.length; j += 2) {
      const along = Math.min(Math.abs(S[i].s - S[j].s), g.L - Math.abs(S[i].s - S[j].s));
      if (along < 40) continue;
      // closer is allowed only at a crossover: the higher stretch on a bridge deck, well clear of the road under it
      const xz = Math.hypot(S[i].x - S[j].x, S[i].z - S[j].z), hi = S[i].y > S[j].y ? S[i] : S[j], dy = Math.abs(S[i].y - S[j].y);
      if (xz < 16) assert.ok(R.onBridge(g, hi.s) && dy >= (xz < 2 * lim + 1 ? R.BRIDGE_CLEAR : 2), `${id}: s ${S[i].s} and ${S[j].s} too close (${xz.toFixed(1)} apart, ${dy.toFixed(1)} up)`);
    }
    // a point across the road and the runoff maps back to its own s and offset; on the inside of a bend tighter
    // than the wall the offsets overlap, so only out to 80% of the bend radius there
    for (const m of S) {
      let kR = 0, kL = 0; // the sharpest right and left curvature within 6 cells; + offset is the inside of a right bend
      for (let a = -6; a <= 6; a++) { const k = R.pointAt(g, m.s + a, 0).k; kR = Math.max(kR, k); kL = Math.max(kL, -k); }
      const reach = { 1: Math.min(lim, 0.8 / kR), '-1': Math.min(lim, 0.8 / kL) };
      for (const f of [-1, -0.5, 0.5, 1]) {
        const off = f * reach[Math.sign(f)], x = m.x - m.tz * off, z = m.z + m.tx * off, q = g.query(x, z, m.s);
        const ds = Math.min(Math.abs(q.s - m.s), g.L - Math.abs(q.s - m.s));
        assert.ok(ds < 1.5 && Math.abs(q.d - off) < 0.6, `${id}: s ${m.s} off ${off.toFixed(1)} snapped to s ${q.s.toFixed(1)} d ${q.d.toFixed(1)}`);
      }
    }
  }
});

test('the car accelerates on its own and grass is slower than road', () => {
  const { r } = freshRace(W1[0]);
  r.phase = 'race'; r.t = 0;
  const p = r.cars[0];
  for (let i = 0; i < 120; i++) { R.input(r, { steer: 0 }); R.stepRace(r, 1 / 60); }
  assert.ok(p.v > 4, 'speed after 2 s ' + p.v);
  const road = R.surfaceSpeed(r, p, 0), grass = R.surfaceSpeed(r, p, r.g.samples[0].hw + 1);
  assert.ok(grass < road * 0.8);
});

test('steer turns the car and aim turns it toward a heading', () => {
  const { r } = freshRace(W1[0]);
  r.phase = 'race'; r.cars.length = 1;
  const p = r.cars[0]; R._place(r, p, 0.08 * r.g.L, 0); p.v = 8; const h0 = p.h; // mid start straight, clear of the walls
  for (let i = 0; i < 30; i++) { R.input(r, { steer: 1 }); R.stepRace(r, 1 / 60); }
  assert.ok(p.h > h0 + 0.3, 'steer right raises heading');
  const target = p.h - 1.2;
  for (let i = 0; i < 90; i++) { R.input(r, { aim: target }); R.stepRace(r, 1 / 60); }
  assert.ok(Math.abs(R.angDiff(target, p.h)) < 0.15, 'aim reached');
});

// one car alone at top speed on the start straight; step(inp) holds it in place and returns its yaw rate and the
// direction it moved that step
function heldCar(carId) {
  const { r } = freshRace(W1[0], 3, carId);
  r.phase = 'race'; r.cars.length = 1;
  const p = r.cars[0], x0 = p.x, z0 = p.z, v = p.stats.speed;
  p.v = v;
  const step = inp => {
    p.x = x0; p.z = z0; p.v = v; const h0 = p.h;
    R.input(r, inp); R.stepRace(r, 1 / 60);
    return { yaw: R.angDiff(p.h, h0) * 60, moved: Math.atan2(p.z - z0, p.x - x0) };
  };
  return { r, p, step };
}

test('steering has weight: the turn builds over a moment and carries on briefly after letting go', () => {
  const { p, step } = heldCar();
  const first = step({ steer: 1 }).yaw;
  assert.ok(first > 0 && first < 0.5 * p.stats.grip, 'first-step yaw ' + first);
  let yaw = first;
  for (let i = 0; i < 40; i++) yaw = step({ steer: 1 }).yaw;
  assert.ok(yaw > 0.9 * p.stats.grip, 'settled yaw ' + yaw);
  const after = step({ steer: 0 }).yaw;
  assert.ok(after > 0.3 * p.stats.grip, 'yaw just after letting go ' + after);
  for (let i = 0; i < 40; i++) yaw = step({ steer: 0 }).yaw;
  assert.ok(Math.abs(yaw) < 0.05, 'yaw a moment later ' + yaw);
});

test('in a turn the car slides a little wide of where it points, and lines up again on the straight', () => {
  const { p, step } = heldCar();
  let m;
  for (let i = 0; i < 40; i++) m = step({ steer: 1 });
  const slip = R.angDiff(p.h, m.moved);
  assert.ok(slip > 0.05 && slip < 0.4, 'slip angle in a right turn ' + slip);
  for (let i = 0; i < 60; i++) m = step({ steer: 0 });
  assert.ok(Math.abs(R.angDiff(p.h, m.moved)) < 0.01, 'slip on the straight ' + R.angDiff(p.h, m.moved));
});

test('heavy cars wind into a turn more slowly than light ones', () => {
  const wind = id => { const { p, step } = heldCar(id); let y = 0; for (let i = 0; i < 4; i++) y = step({ steer: 1 }).yaw; return y / p.stats.grip; };
  assert.ok(R.CARS.rumble.base.weight > R.CARS.hopper.base.weight);
  assert.ok(wind('rumble') < wind('hopper') * 0.9, 'rumble ' + wind('rumble') + ' hopper ' + wind('hopper'));
});

test('the body leans out of a turn, squats under throttle, dips on landing and the front wheels steer', () => {
  const { r, p, step } = heldCar();
  for (let i = 0; i < 40; i++) step({ steer: 1 });
  // roll + is the driver's right side going down: a right turn leans the body left
  assert.ok(p.roll < -0.03, 'roll in a right turn ' + p.roll);
  assert.ok(p.wheel > 0.5, 'front wheels in a right turn ' + p.wheel);
  for (let i = 0; i < 90; i++) step({ steer: 0 });
  assert.ok(Math.abs(p.roll) < 0.01 && Math.abs(p.wheel) < 0.05, 'settled ' + p.roll + ' ' + p.wheel);
  // pull away from a stop: the nose lifts (pitch +)
  p.v = 0;
  for (let i = 0; i < 6; i++) { R.input(r, { steer: 0 }); R.stepRace(r, 1 / 60); }
  assert.ok(p.pitch > 0.02, 'pitch pulling away ' + p.pitch);
  // a landing compresses the springs
  p.air = true; p.y = 0.05; p.vy = -6;
  for (let i = 0; i < 4 && p.air; i++) { R.input(r, { steer: 0 }); R.stepRace(r, 1 / 60); }
  assert.ok(!p.air);
  R.input(r, { steer: 0 }); R.stepRace(r, 1 / 60);
  assert.ok(p.dip > 0.03, 'dip after landing ' + p.dip);
});

test('in a drift the front wheels counter-steer', () => {
  const { r, p, keep } = startDrift();
  for (let i = 0; i < 30; i++) { keep(); R.input(r, { steer: 0, drift: true }); R.stepRace(r, 1 / 60); }
  assert.ok(p.wheel < -0.2, 'wheels in a right-hand drift ' + p.wheel);
});

test('a boost pad raises speed above top speed', () => {
  const { r } = freshRace(W1[0]);
  r.phase = 'race';
  const p = r.cars[0], top = R.carStats(r.s, p.carId).speed;
  const pad = r.g.pads[0];
  R._place(r, p, pad.s - 1, pad.off); p.v = top;
  for (let i = 0; i < 20; i++) { R.input(r, { steer: 0, aim: R.headingAt(r.g, p.s) }); R.stepRace(r, 1 / 60); }
  assert.ok(p.boostT > 0, 'boosting');
  for (let i = 0; i < 20; i++) { R.input(r, { aim: R.headingAt(r.g, p.s) }); R.stepRace(r, 1 / 60); }
  assert.ok(p.v > top * 1.1, 'speed ' + p.v + ' top ' + top);
});

test('a ramp launches the car; a trick in the air boosts on landing', () => {
  const id = W1.find(t => R.track(t).ramps.length);
  const { r } = freshRace(id);
  r.phase = 'race';
  const p = r.cars[0], ramp = r.g.ramps[0];
  R._place(r, p, ramp.s - 3, 0); p.v = R.carStats(r.s, p.carId).speed;
  let air = false, tricked = false, landed = false;
  for (let i = 0; i < 240 && !landed; i++) {
    const inp = { aim: R.headingAt(r.g, p.s) };
    if (p.air && !tricked) { inp.drift = true; tricked = true; }
    R.input(r, inp); R.stepRace(r, 1 / 60);
    if (p.air) air = true; else if (air) landed = true;
  }
  assert.ok(air, 'went airborne'); assert.ok(landed, 'landed');
  assert.ok(p.boostT > 0, 'trick boost on landing');
});

test('falling short into a jump gap puts the car back on the road past it', () => {
  const g = W1.map(R.track).find(t => t.ramps.some(m => m.gap > 0));
  assert.ok(g, 'some world-1 track has a gap jump');
  const id = W1.find(t => R.track(t) === g);
  const { r } = freshRace(id);
  r.phase = 'race';
  const p = r.cars[0], ramp = r.g.ramps.find(m => m.gap > 0);
  R._place(r, p, ramp.s - 0.5, 0); p.v = 3;
  let fell = false;
  // crawl up the ramp at 3 cells/s so the jump falls short
  for (let i = 0; i < 300; i++) { if (!p.air && !fell) p.v = Math.min(p.v, 3); R.input(r, { aim: R.headingAt(r.g, p.s) }); R.stepRace(r, 1 / 60); if (p.fallT > 0) fell = true; }
  assert.ok(fell, 'fell in');
  const ahead = ((p.s - ramp.s) % r.g.L + r.g.L) % r.g.L;
  assert.ok(ahead > ramp.len + ramp.gap && ahead < 40, 'put back past the gap, s ahead ' + ahead);
});

test('walls keep cars near the road', () => {
  const { r } = freshRace(W1[0]);
  r.phase = 'race';
  const p = r.cars[0]; p.v = 10;
  p.h += Math.PI / 2; // drive straight off the side
  for (let i = 0; i < 180; i++) { R.input(r, { steer: 0 }); R.stepRace(r, 1 / 60); }
  const q = r.g.query(p.x, p.z);
  assert.ok(Math.abs(q.d) <= q.hw + R.RUNOFF + 0.6, 'offset ' + q.d);
});

test('drifting charges and releases a mini-boost', () => {
  const { r } = freshRace(W1[0]);
  r.phase = 'race';
  const p = r.cars[0], x0 = p.x, z0 = p.z;
  for (let i = 0; i < 90; i++) { p.x = x0; p.z = z0; p.v = 10; R.input(r, { steer: 1, drift: true }); R.stepRace(r, 1 / 60); }
  assert.ok(p.drift > 0.6, 'charge ' + p.drift);
  R.input(r, { steer: 0, drift: false }); R.stepRace(r, 1 / 60);
  assert.ok(p.boostT > 0);
});

test('a race has six racers and a countdown, then finishes with every car placed', () => {
  const { r } = freshRace(W1[0]);
  assert.equal(r.cars.length, 6);
  assert.equal(r.phase, 'count');
  R.stepRace(r, 1);
  assert.equal(r.cars[0].v, 0, 'no moving in the countdown');
  drive(r, 'clean');
  assert.ok(r.cars[0].done);
  assert.equal(new Set(r.cars.map(c => c.place)).size, 6);
});

test('stock-car races take 2-3 minutes on every world-1 track', () => {
  for (const id of W1) {
    const { r } = freshRace(id, 11);
    const t = drive(r, 'clean');
    console.log(`  ${id}: ${t.toFixed(1)} s, place ${r.cars[0].place}`);
    assert.ok(t >= 120 && t <= 180, id + ' took ' + t);
  }
});

test('a clean drive in the stock car wins world 1; a sloppy one still can', () => {
  for (const id of W1) {
    let wins = 0, sloppyWins = 0;
    for (const seed of [1, 2, 3, 4]) {
      const a = freshRace(id, seed); drive(a.r, 'clean'); if (a.r.cars[0].place === 1) wins++;
      const b = freshRace(id, seed); drive(b.r, 'sloppy'); if (b.r.cars[0].place === 1) sloppyWins++;
    }
    console.log(`  ${id}: clean wins ${wins}/4, sloppy wins ${sloppyWins}/4`);
    assert.ok(wins >= 4, id + ' clean wins ' + wins);
    assert.ok(sloppyWins >= 1, id + ' sloppy wins ' + sloppyWins);
  }
});

test('the AI is not a walkover: rivals stay close to a clean driver', () => {
  const { r } = freshRace(W1[0], 5);
  drive(r, 'clean');
  const second = r.cars.find(c => c.place === 2);
  assert.ok(second.finishT - r.cars[0].finishT < 20, 'gap ' + (second.finishT - r.cars[0].finishT));
});

test('item boxes are rare, respawn and give one held item', () => {
  for (const id of W1) { const n = R.track(id).boxes.length; assert.ok(n >= 3 && n <= 8, id + ' boxes ' + n); }
  const { r } = freshRace(W1[0]);
  r.phase = 'race'; r.cars.length = 1; // rivals would take the boxes too
  const p = r.cars[0], b = r.g.boxes[0];
  R._place(r, p, b.s - 1.5, b.off); p.v = 8;
  for (let i = 0; i < 30; i++) { R.input(r, { aim: R.headingAt(r.g, p.s) }); R.stepRace(r, 1 / 60); }
  assert.ok(p.item, 'got an item');
  assert.ok(r.boxes[0].t > 0, 'box is gone for a while');
  const held = p.item;
  const b2 = r.g.boxes[1]; R._place(r, p, b2.s - 1.5, b2.off);
  for (let i = 0; i < 30; i++) { R.input(r, { aim: R.headingAt(r.g, p.s) }); R.stepRace(r, 1 / 60); }
  assert.equal(p.item, held, 'one item at a time');
  R._place(r, p, b.s + r.g.L / 2, 0); R.input(r, { steer: 0 });
  for (let i = 0; i < 60 * 10.2; i++) R.stepRace(r, 1 / 60);
  assert.equal(r.boxes[0].t, 0, 'box respawned');
});

test('item odds favour the back of the pack; the homing item is rare', () => {
  const rng = R.rng(4); const front = {}, back = {};
  for (let i = 0; i < 4000; i++) { const a = R.rollItem(rng, 1, 6, false), b = R.rollItem(rng, 6, 6, false); front[a] = (front[a] || 0) + 1; back[b] = (back[b] || 0) + 1; }
  assert.ok(!front.bee, 'leader never gets the homing bee');
  assert.ok((back.bee || 0) / 4000 < 0.2 && back.bee > 0);
  assert.ok((back.turbo || 0) > (front.turbo || 0));
});

test('items: turbo boosts, goo slows, a shield blocks one hit, the bee hits the car ahead', () => {
  const { r } = freshRace(W1[0]);
  r.phase = 'race';
  const [p, a] = r.cars;
  p.item = 'turbo'; R.input(r, { item: true }); R.stepRace(r, 1 / 60);
  assert.ok(p.boostT > 0 && !p.item);
  R.hit(r, a, 'goo'); assert.ok(a.slowT > 0);
  a.slowT = 0; a.shieldT = 5; R.hit(r, a, 'goo'); assert.equal(a.slowT, 0); assert.equal(a.shieldT, 0);
  // the bee: put a rival just ahead and fire
  R._place(r, p, 20, 0); R._place(r, a, 30, 0); p.v = a.v = 0;
  for (const c of r.cars.slice(2)) R._place(r, c, 100, 0);
  R.input(r, {}); R.stepRace(r, 1 / 60);
  p.item = 'bee'; R.input(r, { item: true });
  for (let i = 0; i < 240 && !a.slowT; i++) { R.stepRace(r, 1 / 60); R.input(r, {}); }
  assert.ok(a.slowT > 0, 'bee hit the car ahead');
});

test('armor shortens slowdowns', () => {
  const { s, r } = freshRace(W1[0]);
  const p = r.cars[0];
  R.hit(r, p, 'goo'); const t0 = p.slowT;
  s.cars[s.car].up.armor = 3; p.stats = R.carStats(s, p.carId); p.slowT = 0;
  R.hit(r, p, 'goo'); assert.ok(p.slowT < t0 * 0.8);
});

test('coins on the track are picked up and paid with the place money', () => {
  const { s, r } = freshRace(W1[0], 2);
  const before = s.coins;
  drive(r, 'clean');
  assert.ok(r.cars[0].coins > 0, 'picked coins');
  const res = R.finishRace(s, r);
  assert.equal(s.coins, before + res.coins);
  assert.ok(res.coins >= R.PLACE_PAY[0] + r.cars[0].coins - 1);
  assert.ok(res.parts[0] > 0, 'world 1 pays bolts');
});

test('a top-3 finish unlocks the next track; a podium on all three opens world 2', () => {
  const s = R.newState(1);
  assert.ok(R.trackUnlocked(s, W1[0])); assert.ok(!R.trackUnlocked(s, W1[1]));
  R._record(s, W1[0], 4, 150); assert.ok(!R.trackUnlocked(s, W1[1]));
  R._record(s, W1[0], 3, 145); assert.ok(R.trackUnlocked(s, W1[1]));
  R._record(s, W1[0], 1, 140);
  assert.ok(!R.worldUnlocked(s, 1));
  R._record(s, W1[1], 2, 140); R._record(s, W1[2], 3, 140);
  assert.ok(R.worldUnlocked(s, 1));
  assert.equal(s.best[W1[0]], 1, 'best place kept');
  R._record(s, W1[0], 5, 160); assert.equal(s.best[W1[0]], 1, 'a worse place never replaces it');
});

test('cars: six starter cars plus faster ones to unlock, one owned at start, buy with coins and parts', () => {
  const ids = Object.keys(R.CARS);
  assert.equal(ids.filter(i => !R.CARS[i].unlock).length, 6);
  assert.ok(ids.length >= 7);
  const perks = new Set(ids.map(id => R.CARS[id].perk));
  assert.ok(perks.size >= 4);
  const s = R.newState(1);
  assert.deepEqual([...s.owned], [R.START_CAR]);
  const id = ids.find(i => i !== R.START_CAR);
  assert.ok(!R.buyCar(s, id), 'cannot afford');
  const c = R.CARS[id].cost; s.coins = c.coins; s.parts = c.parts.slice();
  assert.ok(R.buyCar(s, id));
  assert.ok(s.owned.includes(id)); assert.equal(s.coins, 0);
  assert.ok(R.selectCar(s, id)); assert.equal(s.car, id);
});

test('upgrades: per car, cost rises, capped per car, change stats', () => {
  const s = R.newState(1); s.coins = 1e9; s.parts = [1e6, 1e6, 1e6, 1e6, 1e6];
  const id = s.car, base = R.carStats(s, id);
  const c0 = R.upgradeCost(s, id, 'engine'); assert.ok(R.buyUpgrade(s, id, 'engine'));
  const c1 = R.upgradeCost(s, id, 'engine'); assert.ok(c1.coins > c0.coins);
  assert.ok(R.carStats(s, id).speed > base.speed);
  for (let i = 0; i < 50; i++) R.buyUpgrade(s, id, 'engine');
  assert.equal(s.cars[id].up.engine, R.CARS[id].caps.engine);
  assert.equal(R.upgradeCost(s, id, 'engine'), null);
  assert.ok(R.buyUpgrade(s, id, 'tires')); assert.ok(R.carStats(s, id).grip > base.grip);
  // a second car keeps its own levels
  const other = Object.keys(R.CARS).find(i => i !== id); s.owned.push(other); s.cars[other] = R._newCar(other);
  assert.equal(s.cars[other].up.engine, 0);
});

test('higher upgrade levels need higher-tier parts', () => {
  const s = R.newState(1);
  const lo = R.upgradeCost(s, s.car, 'engine');
  assert.equal(lo.parts.slice(1).reduce((a, b) => a + b, 0), 0, 'level 1 is bolts only');
  s.cars[s.car].up.engine = 3;
  assert.ok(R.upgradeCost(s, s.car, 'engine').parts[1] > 0, 'level 4 needs gears');
});

test('parts swap: trade three of a tier up for one of the next, or one down for two of the tier below', () => {
  const s = R.newState(1);
  s.parts = [7, 0, 0, 0, 0];
  assert.ok(R.tradeParts(s, 0, 1));
  assert.deepEqual([...s.parts], [4, 1, 0, 0, 0]);
  assert.ok(R.tradeParts(s, 0, 1));
  assert.ok(!R.tradeParts(s, 0, 1), 'one bolt is not enough to trade up');
  assert.deepEqual([...s.parts], [1, 2, 0, 0, 0]);
  assert.ok(R.tradeParts(s, 1, 0));
  assert.deepEqual([...s.parts], [3, 1, 0, 0, 0]);
  assert.ok(!R.tradeParts(s, 0, 2), 'only next-door tiers trade');
  assert.ok(!R.tradeParts(s, 3, 2), 'nothing to trade down');
  assert.ok(!R.tradeParts(s, 4, 5) && !R.tradeParts(s, 0, -1), 'no tier past the ends');
  assert.ok(R.PART_UP > R.PART_DOWN, 'a round trip loses parts, so swapping is never a profit');
});

test('every part tier can be earned on a track that has races: farming any one tier reaches any upgrade', () => {
  const s = R.newState(1);
  s.parts = [3 * 3 * 3 * 3, 0, 0, 0, 0];
  for (let t = 0; t < 4; t++) while (R.tradeParts(s, t, t + 1));
  assert.equal(s.parts[4], 1, '81 bolts make one crystal');
});

test('customisation: buy a cosmetic once, equip it per car', () => {
  const s = R.newState(1); s.coins = 10000;
  const slots = Object.keys(R.LOOKS);
  for (const k of ['paint', 'trim', 'wheels', 'spoiler', 'exhaust', 'horn', 'trail']) assert.ok(slots.includes(k), k);
  const opt = R.LOOKS.wheels[2].id;
  assert.ok(!R.equip(s, s.car, 'wheels', opt), 'not owned yet');
  assert.ok(R.buyLook(s, 'wheels', opt));
  assert.ok(R.equip(s, s.car, 'wheels', opt));
  assert.equal(s.cars[s.car].look.wheels, opt);
});

test('save round trip', () => {
  const s = R.newState(7); s.coins = 123; R._record(s, W1[0], 1, 130.5);
  s.cars[s.car].up.boost = 2;
  const t = R.deserialize(R.serialize(s));
  assert.equal(t.coins, 123); assert.equal(t.best[W1[0]], 1); assert.equal(t.cars[t.car].up.boost, 2);
  assert.equal(R.deserialize('nonsense'), null);
});

test('races are deterministic for a seed', () => {
  const a = freshRace(W1[1], 9), b = freshRace(W1[1], 9);
  drive(a.r, 'clean'); drive(b.r, 'clean');
  assert.deepEqual(a.r.cars.map(c => c.finishT), b.r.cars.map(c => c.finishT));
});

test('every car can finish every world-1 track', () => {
  for (const carId of Object.keys(R.CARS)) {
    const { r } = freshRace(W1[2], 3, carId === R.START_CAR ? null : carId);
    const t = drive(r, 'clean');
    assert.ok(r.cars[0].done && t < 220, carId + ' ' + t);
  }
});

test('an item press is kept until a logic step uses it, even on a short frame', () => {
  const { r } = freshRace(W1[0]);
  r.phase = 'race';
  const p = r.cars[0]; p.item = 'turbo';
  R.input(r, { item: true }); R.stepRace(r, 1 / 240); // too short for a fixed step
  R.input(r, {}); R.stepRace(r, 1 / 60);
  assert.equal(p.item, null, 'item used');
  assert.ok(p.boostT > 0);
});

test('lap counter: lap 1 after the start line, then one lap event per lap crossed', () => {
  const { r } = freshRace('meadow');
  const p = r.cars[0], laps = [];
  while (!p.done && r.t < 400) {
    R.input(r, R.botInput(r, p, 'clean')); R.stepRace(r, 1 / 20);
    r.events.forEach(e => { if (e.type === 'lap' && e.car === 0) laps.push(e.lap); }); r.events.length = 0;
    if (r.t > 2 && r.t < 3) assert.equal(p.lap, 1, 'still on lap 1 just after the start');
  }
  assert.deepEqual(laps, [2, 3]);
});

test('faster cars unlock by winning races, cost only bolts and gears, and are faster than every starter', () => {
  const starters = Object.keys(R.CARS).filter(i => !R.CARS[i].unlock), locked = Object.keys(R.CARS).filter(i => R.CARS[i].unlock);
  const top = Math.max(...starters.map(i => R.CARS[i].base.speed));
  for (const id of locked) {
    const K = R.CARS[id];
    assert.ok(K.base.speed > top, id + ' is faster');
    assert.deepEqual([...K.cost.parts.slice(2)], [0, 0, 0], id + ' costs only bolts and gears');
    for (const k of R.UP_KEYS) assert.ok(K.caps[k] >= 0, id + ' cap ' + k);
    const s = R.newState(1); s.coins = 1e9; s.parts = [1e6, 1e6, 1e6, 1e6, 1e6];
    assert.ok(!R.carUnlocked(s, id)); assert.ok(R.carLockReason(s, id)); assert.ok(!R.buyCar(s, id), 'locked');
    for (const t of R.WORLDS[0].tracks) s.best[t] = 1;
    assert.ok(R.carUnlocked(s, id)); assert.ok(R.buyCar(s, id));
  }
  for (const id of starters) assert.ok(R.carUnlocked(R.newState(1), id));
  // the fastest car opens last
  const s = R.newState(1); s.best[R.WORLDS[0].tracks[0]] = 1; s.best[R.WORLDS[0].tracks[1]] = 1;
  assert.ok(locked.some(id => R.carUnlocked(s, id)) && locked.some(id => !R.carUnlocked(s, id)));
});

test('rivals only drive starter cars', () => {
  for (let seed = 1; seed < 30; seed++) { const s = R.newState(seed); s.races = seed; const r = R.startRace(s, 'meadow'); for (const c of r.cars.slice(1)) assert.ok(!R.CARS[c.carId].unlock, c.carId); }
});

test('every car has a cap for every upgrade, and a new car starts at level 0 on all of them', () => {
  assert.ok(R.UP_KEYS.includes('turbo') && R.UP_KEYS.includes('glider'));
  for (const id of Object.keys(R.CARS)) { const c = R._newCar(id); for (const k of R.UP_KEYS) { assert.equal(c.up[k], 0); assert.ok(R.CARS[id].caps[k] > 0, id + ' ' + k); } }
});

test('turbo upgrade: faster pick-up and a boost off the start line', () => {
  const s = R.newState(1); s.coins = 1e9; s.parts = [1e6, 1e6, 1e6, 1e6, 1e6];
  const id = s.car, base = R.carStats(s, id);
  for (let i = 0; i < 3; i++) assert.ok(R.buyUpgrade(s, id, 'turbo'));
  const up = R.carStats(s, id);
  assert.ok(up.accel > base.accel); assert.equal(up.speed, base.speed);
  assert.ok(up.launch > 0 && base.launch === 0);
  const r = R.startRace(s, 'meadow');
  while (r.phase === 'count') { R.input(r, {}); R.stepRace(r, 1 / 60); }
  R.input(r, {}); R.stepRace(r, 1 / 60);
  assert.ok(r.cars[0].boostT > 0, 'launch boost at GO');
});

// seconds in the air off the first ramp of a track, driving straight
function airTime(level) {
  const s = R.newState(1); s.cars[s.car].up.glider = level;
  const r = R.startRace(s, 'meadow', { noAI: true }), p = r.cars[0], m = r.g.ramps[0];
  R._place(r, p, m.s - 6, 0); r.phase = 'race'; r.cd = 0; p.v = p.stats.speed;
  let t = 0, flying = false;
  for (let i = 0; i < 600; i++) {
    R.input(r, { aim: R.headingAt(r.g, p.s) }); R.stepRace(r, 1 / 60);
    if (p.air) { flying = true; t += 1 / 60; } else if (flying) break;
  }
  return t;
}
test('glider upgrade: longer air time off ramps, none at level 0', () => {
  const t0 = airTime(0), t3 = airTime(3);
  assert.ok(t0 > 0.2, 'jumps at level 0: ' + t0);
  assert.ok(t3 > t0 * 1.3, 'glider stays up longer: ' + t0 + ' vs ' + t3);
  assert.equal(R.statsFor(R.START_CAR).glide, 0);
});

test('old saves without the new upgrades load at level 0', () => {
  const s = R.newState(1); const raw = JSON.parse(R.serialize(s));
  for (const id in raw.cars) { delete raw.cars[id].up.turbo; delete raw.cars[id].up.glider; }
  const back = R.deserialize(JSON.stringify(raw));
  assert.equal(back.cars[back.car].up.turbo, 0); assert.equal(back.cars[back.car].up.glider, 0);
});

test('glider pays off: a clean drive with wings beats the same drive without', () => {
  for (const t of ['creek', 'windmill']) {
    const time = lv => { const s = R.newState(3); s.cars[s.car].up.glider = lv; const r = R.startRace(s, t, { noAI: true }), p = r.cars[0];
      while (!p.done && r.t < 400) { R.input(r, R.botInput(r, p, 'clean')); R.stepRace(r, 1 / 20); } return p.finishT; };
    assert.ok(time(4) < time(0) - 0.5, t);
  }
});

test('a win that opens a faster car says so', () => {
  const s = R.newState(1); s.best.meadow = 1;
  const r = R.startRace(s, 'creek'); r.cars[0].place = 1; r.cars[0].finishT = 100;
  const res = R.finishRace(s, r);
  assert.ok(res.unlocked.some(u => u.includes(R.CARS.bolt.name)), JSON.stringify(res.unlocked));
});

test('pressing drift on the ground hops at once; the drift starts on landing in the direction steered', () => {
  const { r } = freshRace(W1[0]);
  r.phase = 'race';
  const p = r.cars[0]; p.v = 10;
  R.input(r, { steer: 0, drift: true }); R.stepRace(r, 1 / 60);
  assert.ok(p.hopT > 0, 'hop started'); assert.equal(p.driftDir, 0, 'no drift in the hop');
  let top = 0;
  // steer left during the hop: the drift goes left once the wheels are down
  while (p.hopT > 0) { R.input(r, { steer: -1, drift: true }); R.stepRace(r, 1 / 60); top = Math.max(top, p.hopY); assert.equal(p.driftDir, 0); }
  assert.ok(top > 0.1, 'hop height ' + top);
  assert.equal(p.hopY, 0);
  R.input(r, { steer: -1, drift: true }); R.stepRace(r, 1 / 60);
  assert.equal(p.driftDir, -1);
  // holding drift does not hop again
  for (let i = 0; i < 30; i++) { R.input(r, { steer: -1, drift: true }); R.stepRace(r, 1 / 60); assert.equal(p.hopT, 0); }
});

test('the drift button never brakes: a hop without steering is only a hop', () => {
  const a = freshRace(W1[0]).r, b = freshRace(W1[0]).r;
  a.phase = b.phase = 'race'; a.cars[0].v = b.cars[0].v = 6;
  for (let i = 0; i < 40; i++) {
    R.input(a, { steer: 0, drift: true }); R.stepRace(a, 1 / 60);
    R.input(b, { steer: 0 }); R.stepRace(b, 1 / 60);
    assert.equal(a.cars[0].driftDir, 0);
  }
  assert.ok(Math.abs(a.cars[0].v - b.cars[0].v) < 1e-9, a.cars[0].v + ' vs ' + b.cars[0].v);
});

test('a drift keeps its direction through short counter-steers and turns no harder than plain driving', () => {
  const { r } = freshRace(W1[0]);
  r.phase = 'race';
  const p = r.cars[0]; p.v = 10;
  const x0 = p.x, z0 = p.z, keep = () => { p.x = x0; p.z = z0; p.v = 10; }; // stay on the grid, clear of the walls
  let n = 0;
  while (!p.driftDir && n < 120) { keep(); R.input(r, { steer: 1, drift: true }); R.stepRace(r, 1 / 60); n++; }
  assert.equal(p.driftDir, 1);
  // counter-steering widens the drift but does not turn the car the other way or end the drift
  for (let i = 0; i < 30; i++) {
    const h0 = p.h; keep();
    R.input(r, { steer: -1, drift: true }); R.stepRace(r, 1 / 60);
    assert.equal(p.driftDir, 1); assert.ok(p.h - h0 >= 0, 'turned against the drift');
  }
  // letting go of the stick keeps the drift going
  for (let i = 0; i < 10; i++) { keep(); R.input(r, { steer: 0, drift: true }); R.stepRace(r, 1 / 60); assert.equal(p.driftDir, 1); }
  // steering into the drift turns at most a little faster than full lock on the ground
  const h0 = p.h; keep();
  R.input(r, { steer: 1, drift: true }); R.stepRace(r, 1 / 60);
  const rate = (p.h - h0) * 60;
  assert.ok(rate <= p.stats.grip * 1.2, 'drift turn rate ' + rate + ' vs grip ' + p.stats.grip);
});

test('steering through the hop turns the car only a little', () => {
  const { r } = freshRace(W1[0]);
  r.phase = 'race'; r.cars.length = 1;
  const p = r.cars[0]; p.v = p.stats.speed;
  R.input(r, { steer: 0, drift: true }); R.stepRace(r, 1 / 60);
  const h0 = p.h;
  while (p.hopT > 0) { R.input(r, { steer: 1, drift: true }); R.stepRace(r, 1 / 60); }
  assert.ok(p.h - h0 > 0 && p.h - h0 < 0.15, 'turned ' + (p.h - h0) + ' rad in the hop');
});

test('a stock-car drift arc fits the world-1 bends: wide against, about a bend neutral, tight into', () => {
  const radius = steer => {
    const { r, p } = startDrift(), v = p.stats.speed, x0 = p.x, z0 = p.z;
    const hold = () => { p.x = x0; p.z = z0; p.v = v; };
    for (let i = 0; i < 30; i++) { hold(); R.input(r, { steer, drift: true }); R.stepRace(r, 1 / 60); }
    hold(); const h0 = p.h;
    R.input(r, { steer, drift: true }); R.stepRace(r, 1 / 60);
    return v / ((p.h - h0) * 60);
  };
  const wide = radius(-1), neutral = radius(0), tight = radius(1);
  assert.ok(wide >= 500, 'against ' + wide); // full counter-steer holds a straight line
  assert.ok(neutral >= 20 && neutral <= 25, 'neutral ' + neutral);
  assert.ok(tight >= 10 && tight <= 12.5, 'into ' + tight);
});

test('holding full counter-steer flips a drift and keeps its charge; pulses do not', () => {
  const { r, p, keep } = startDrift();
  for (let i = 0; i < 60; i++) { keep(); R.input(r, { steer: 1, drift: true }); R.stepRace(r, 1 / 60); }
  // pulsing the key against the drift (0.5 s on, 0.1 s off) never flips it
  for (let k = 0; k < 4; k++) {
    for (let i = 0; i < 30; i++) { keep(); R.input(r, { steer: -1, drift: true }); R.stepRace(r, 1 / 60); assert.equal(p.driftDir, 1); }
    for (let i = 0; i < 6; i++) { keep(); R.input(r, { steer: 0, drift: true }); R.stepRace(r, 1 / 60); assert.equal(p.driftDir, 1); }
  }
  // holding it for 0.7 s flips the drift; the charge carries over and the drift sound plays again
  const c0 = p.drift; r.events.length = 0;
  let n = 0;
  while (p.driftDir === 1 && n < 120) { keep(); R.input(r, { steer: -1, drift: true }); R.stepRace(r, 1 / 60); n++; }
  assert.equal(p.driftDir, -1);
  assert.ok(n >= 40 && n <= 44, 'flipped after ' + n + ' steps');
  assert.ok(p.drift >= c0, 'charge ' + p.drift + ' kept from ' + c0);
  assert.ok(r.events.some(e => e.type === 'drift' && e.car === 0), 'drift event on the flip');
  assert.ok(!r.events.some(e => e.type === 'boost'), 'no boost paid on the flip');
  // the same stick is now into the new drift: it turns left
  for (let i = 0; i < 30; i++) { keep(); R.input(r, { steer: -1, drift: true }); R.stepRace(r, 1 / 60); }
  const h0 = p.h; keep(); R.input(r, { steer: -1, drift: true }); R.stepRace(r, 1 / 60);
  assert.ok(p.h < h0, 'turns with the new drift');
});

// start a right-hand drift on the start straight; keep() holds the car in place at a fixed speed, clear of the walls.
// The rivals are left out so no bump moves the car.
function startDrift() {
  const { r } = freshRace(W1[0]);
  r.phase = 'race'; r.cars.length = 1;
  const p = r.cars[0], x0 = p.x, z0 = p.z, keep = () => { p.x = x0; p.z = z0; p.v = 10; };
  for (let n = 0; !p.driftDir && n < 120; n++) { keep(); R.input(r, { steer: 1, drift: true }); R.stepRace(r, 1 / 60); }
  assert.equal(p.driftDir, 1);
  return { r, p, keep, x0, z0 };
}

test('steering into a drift charges the boost faster than steering out of it', () => {
  const charge = steer => {
    const { r, p, keep } = startDrift();
    const c0 = p.drift;
    for (let i = 0; i < 40; i++) { keep(); R.input(r, { steer, drift: true }); R.stepRace(r, 1 / 60); }
    return p.drift - c0;
  };
  const tight = charge(1), wide = charge(-1);
  assert.ok(tight > wide * 1.4, 'tight ' + tight + ' wide ' + wide);
});

test('a drift boost has three tiers, each longer than the last', () => {
  assert.equal(R.DRIFT_TIERS.length, 3);
  const boosts = R.DRIFT_TIERS.map(t => {
    const { r, p, keep } = startDrift();
    const evs = [];
    while (p.drift < t + 0.05) { keep(); R.input(r, { steer: 1, drift: true }); R.stepRace(r, 1 / 60); }
    r.events.length = 0;
    R.input(r, { steer: 0, drift: false }); R.stepRace(r, 1 / 60);
    const e = r.events.find(x => x.type === 'boost' && x.from === 'drift');
    assert.ok(e, 'boost event at ' + t);
    return { boostT: p.boostT, tier: e.tier };
  });
  assert.equal(boosts.map(b => b.tier).join(), '1,2,3');
  assert.ok(boosts[0].boostT < boosts[1].boostT && boosts[1].boostT < boosts[2].boostT, JSON.stringify(boosts));
});

test('a drift slides the car outward', () => {
  const { r, p, keep, x0, z0 } = startDrift();
  for (let i = 0; i < 20; i++) { keep(); R.input(r, { steer: 0, drift: true }); R.stepRace(r, 1 / 60); }
  keep(); const h0 = p.h;
  R.input(r, { steer: 0, drift: true }); R.stepRace(r, 1 / 60);
  // + is the driver's right, the inside of a right-hand drift
  const side = (p.x - x0) * -Math.sin(h0) + (p.z - z0) * Math.cos(h0);
  assert.ok(side < -0.005, 'sideways ' + side);
});

test('on/off steering (keys and buttons) eases in to full lock instead of snapping', () => {
  const { r } = freshRace(W1[0]);
  r.phase = 'race';
  const p = r.cars[0]; p.v = 8;
  R.input(r, { steer: 1, ease: true }); R.stepRace(r, 1 / 60);
  assert.ok(p.steerOut > 0 && p.steerOut < 0.1, 'first step ' + p.steerOut);
  let n = 1;
  while (p.steerOut < 1 && n < 60) { R.input(r, { steer: 1, ease: true }); R.stepRace(r, 1 / 60); n++; }
  assert.equal(p.steerOut, 1);
  assert.ok(n >= 15 && n <= 24, 'frames to full lock ' + n);
  // the stick and the bots steer directly
  R.input(r, { steer: -0.6 }); R.stepRace(r, 1 / 60);
  assert.equal(p.steerOut, -0.6);
});

test('the stock car feels quick from the first race: over 11 cells/s, and 10 cells/s within 1.6 s of GO', () => {
  const { r } = freshRace(W1[0]);
  r.phase = 'race'; r.cars.length = 1;
  const p = r.cars[0];
  assert.ok(p.stats.speed >= 11, 'top ' + p.stats.speed);
  let t = 0;
  while (p.v < 10 && t < 5) { R.input(r, { steer: 0 }); R.stepRace(r, 1 / 60); t += 1 / 60; }
  assert.ok(t <= 1.6, 'took ' + t.toFixed(2) + ' s to reach 10');
});

// a plain flat oval with a long straight heading +x from the start, for handling checks
R.TRACKS.flattest = { name: 'Flat Test', world: 0, laps: 3, hw: 3.6, scale: 1, pts: [[20, 20], [140, 20], [200, 60], [140, 100], [20, 100], [-40, 60]], pads: [], ramps: [], boxes: [], coins: [] };
// heading change (degrees) from holding a steering key for tap seconds at top speed on a straight, 1.2 s later
function tapTurn(tap) {
  const { r } = freshRace('flattest');
  r.phase = 'race'; r.cars.length = 1;
  const p = r.cars[0];
  for (let i = 0; i < 240; i++) { R.input(r, {}); R.stepRace(r, 1 / 60); }
  p.h = p.vh = 0; p.yawV = 0;
  for (let t = 0; t < 1.2; t += 1 / 60) { R.input(r, t < tap ? { steer: 1, ease: true } : {}); R.stepRace(r, 1 / 60); }
  return R.angDiff(p.h, 0) * 180 / Math.PI;
}

test('steering is calm: a quick key tap nudges the car a few degrees, holding the key still turns hard', () => {
  assert.ok(tapTurn(0.1) < 2.5, '0.1 s tap ' + tapTurn(0.1));
  assert.ok(tapTurn(0.2) < 9, '0.2 s tap ' + tapTurn(0.2));
  assert.ok(tapTurn(0.5) > 35, '0.5 s hold ' + tapTurn(0.5));
});

test('small stick moves turn gently, full lock keeps the full turn', () => {
  const yawAt = steer => { const { p, step } = heldCar(); let y = 0; for (let i = 0; i < 60; i++) y = step({ steer }).yaw; return y / p.stats.grip; };
  assert.ok(yawAt(0.3) < 0.2, 'yaw at 0.3 stick ' + yawAt(0.3));
  assert.ok(yawAt(0.6) < 0.45, 'yaw at 0.6 stick ' + yawAt(0.6));
  assert.ok(yawAt(1) > 0.9, 'yaw at full lock ' + yawAt(1));
});

test('letting go of a full-lock turn stops it quickly: the car carries on only a few degrees', () => {
  const { p, step } = heldCar();
  for (let i = 0; i < 60; i++) step({ steer: 1 });
  const h0 = p.h;
  for (let i = 0; i < 60; i++) step({ steer: 0 });
  const carry = R.angDiff(p.h, h0) * 180 / Math.PI;
  assert.ok(carry > 0 && carry < 8, 'heading carried on ' + carry + ' degrees');
});

test('counter-steering out of a turn reverses the yaw quickly', () => {
  const { p, step } = heldCar();
  for (let i = 0; i < 60; i++) step({ steer: 1 });
  let yaw = 0;
  for (let i = 0; i < 6; i++) yaw = step({ steer: -1 }).yaw;
  assert.ok(yaw < 0, 'yaw 0.1 s into a counter-steer ' + yaw);
});

// ---------- elevation ----------
// a long oval with a steep short climb onto a plateau whose far edge drops away (a crest), then a long ramp down
R.TRACKS.hilltest = {
  name: 'Hill Test', world: 0, laps: 3, hw: 3.6, scale: 1,
  pts: [[20, 20], [140, 20], [200, 60], [140, 100], [20, 100], [-40, 60]],
  elev: [[0, 0], [0.06, 0], [0.12, 4], [0.2, 4], [0.215, 0], [0.5, 0], [0.75, 3], [0.95, 0]],
  pads: [], ramps: [], boxes: [], coins: []
};
function hillCar() {
  const s = R.newState(3), r = R.startRace(s, 'hilltest');
  r.phase = 'race'; r.cars.length = 1;
  const p = r.cars[0]; R._place(r, p, 0, 0); p.prog = 0; p.v = p.stats.speed;
  return { r, p, g: r.g };
}

test('elevation: the ground follows the keys, flat tracks stay at 0', () => {
  const g = R.track('hilltest');
  assert.ok(Math.abs(R.groundAt(g, 0.16 * g.L) - 4) < 1e-6, 'plateau ' + R.groundAt(g, 0.16 * g.L));
  assert.ok(Math.abs(R.groundAt(g, 0.4 * g.L)) < 1e-6);
  const mid = R.groundAt(g, 0.85 * g.L);
  assert.ok(mid > 0.5 && mid < 3, 'half way down ' + mid);
  const m = R.track('flattest');
  for (let s = 0; s < m.L; s += 7) assert.equal(R.groundAt(m, s), 0);
});

test('elevation: a car climbs with the road, flies off a sharp crest at speed and lands', () => {
  const { r, p, g } = hillCar();
  let maxGap = 0, flew = false, landed = false, jumped = false;
  for (let i = 0; i < 60 * 14; i++) {
    R.input(r, { aim: R.headingAt(g, p.s + 4) }); R.stepRace(r, 1 / 60);
    const u = p.s / g.L;
    if (u > 0.07 && u < 0.11) maxGap = Math.max(maxGap, Math.abs(p.y));
    if (p.air && u > 0.19 && u < 0.3) flew = true;
    if (flew && !p.air) landed = true;
    if (r.events.some(e => e.type === 'jump' && e.car === 0)) jumped = true;
    r.events.length = 0;
    assert.ok(Math.abs(p.gy - R.groundAt(g, p.s)) < 1e-6, 'gy is the ground under the car');
  }
  assert.ok(maxGap < 0.05, 'stays on the road going up, gap ' + maxGap);
  assert.ok(flew && landed && jumped, 'flew ' + flew + ' landed ' + landed + ' jump event ' + jumped);
});

test('elevation: a gentle slope never launches the car, and climbing is slower than descending', () => {
  const { r, p, g } = hillCar();
  R._place(r, p, 0.5 * g.L, 0); p.v = p.stats.speed * 1.4;
  let up = 0, nu = 0, down = 0, nd = 0;
  for (let i = 0; i < 60 * 16; i++) {
    R.input(r, { aim: R.headingAt(g, p.s + 4) }); R.stepRace(r, 1 / 60);
    const u = p.s / g.L;
    assert.ok(!p.air || u < 0.5 || u > 0.97, 'airborne on a gentle slope at u ' + u);
    if (u > 0.62 && u < 0.7) { up += p.v; nu++; }
    if (u > 0.8 && u < 0.88) { down += p.v; nd++; }
  }
  assert.ok(nu && nd, 'reached both slopes');
  assert.ok(down / nd > up / nu + 0.3, 'up ' + (up / nu) + ' down ' + (down / nd));
});

test('elevation: a trick off a crest boosts on landing', () => {
  const { r, p, g } = hillCar();
  let boosted = false, pressed = false;
  for (let i = 0; i < 60 * 14 && !boosted; i++) {
    const drift = p.air && !pressed; if (drift) pressed = true;
    R.input(r, { aim: R.headingAt(g, p.s + 4), drift }); R.stepRace(r, 1 / 60);
    if (r.events.some(e => e.type === 'boost' && e.from === 'trick')) boosted = true;
    r.events.length = 0;
  }
  assert.ok(boosted);
});

// ---------- hazards ----------
R.TRACKS.hazardtest = {
  name: 'Hazard Test', world: 0, laps: 3, hw: 3.6, scale: 1,
  pts: [[20, 20], [140, 20], [200, 60], [140, 100], [20, 100], [-40, 60]],
  hazards: [{ u: 0.1, kind: 'bale', period: 4 }, { u: 0.5, kind: 'sheep', n: 3 }],
  pads: [], ramps: [], boxes: [], coins: []
};

test('hazards cross the road and back, the same at the same race time', () => {
  const s = R.newState(3), r = R.startRace(s, 'hazardtest'), g = r.g;
  assert.equal(g.hazards.length, 4, 'a bale and a flock of three sheep');
  let lo = 1e9, hi = -1e9;
  for (let t = 0; t < 8; t += 0.1) { r.t = t; const h = R.hazardAt(r, 0); lo = Math.min(lo, h.d); hi = Math.max(hi, h.d); }
  assert.ok(lo < -g.hw + 0.5 && hi > g.hw - 0.5, 'sweeps the road ' + lo + '..' + hi);
  r.t = 2.3; const a = R.hazardAt(r, 1); r.t = 2.3; const b = R.hazardAt(r, 1);
  assert.deepEqual([a.x, a.z], [b.x, b.z]);
  const q = g.query(a.x, a.z);
  assert.ok(Math.abs(R.angDiff(0, 0)) < 1e-9 && Math.abs(q.s - g.hazards[1].s) < 1.5, 'stays on its stretch');
});

test('running into a hazard slows the car; a shield blocks it', () => {
  for (const shield of [false, true]) {
    const s = R.newState(3), r = R.startRace(s, 'hazardtest'), g = r.g;
    r.phase = 'race'; r.cars.length = 1;
    const p = r.cars[0];
    r.t = 1; const h = R.hazardAt(r, 0);
    R._place(r, p, h.s - 0.3, h.d); p.v = p.stats.speed; if (shield) p.shieldT = 5;
    r.events.length = 0;
    r.t = 1 - 1 / 60; R.input(r, {}); R.stepRace(r, 1 / 60);
    const types = r.events.map(e => e.type);
    if (shield) { assert.ok(types.includes('blocked'), types.join()); assert.ok(p.v > p.stats.speed * 0.9); }
    else { assert.ok(types.includes('hit'), types.join()); assert.ok(p.v < p.stats.speed * 0.8, 'v ' + p.v); assert.ok(p.slowT > 0); }
  }
});

test('the clean bot steers round hazards; rivals mostly do', () => {
  const s = R.newState(5), r = R.startRace(s, 'hazardtest');
  const hits = [0, 0, 0, 0, 0, 0];
  while (!r.cars[0].done && r.t < 200) {
    R.input(r, R.botInput(r, r.cars[0], 'clean')); R.stepRace(r, 1 / 20);
    for (const e of r.events) if (e.type === 'hit' && e.kind === 'hazard') hits[e.car]++;
    r.events.length = 0;
  }
  assert.ok(r.cars[0].done, 'finished');
  assert.ok(hits[0] === 0, 'the clean bot hit ' + hits[0]);
  const rivals = hits.slice(1).reduce((a, b) => a + b, 0);
  assert.ok(rivals >= 1 && rivals <= 12, 'rivals mostly dodge but bonk now and then: ' + rivals);
});

test('the starter is a motorbike with the stock stats; older saves get it free and keep their car', () => {
  assert.ok(R.CARS[R.START_CAR].model.bike, 'START_CAR is a motorbike');
  assert.ok(!R.CARS[R.START_CAR].unlock);
  const old = R.newState(1); old.owned = ['pip']; old.car = 'pip'; old.cars = { pip: R._newCar('pip') };
  const s = R.deserialize(R.serialize(old));
  assert.ok(s.owned.includes(R.START_CAR) && s.owned.includes('pip'));
  assert.equal(s.car, 'pip');
});

test('treasure chests: the middle crate of each row is gold, gives a strong item and coins, and comes back slower', () => {
  for (const id of W1) {
    const g = R.track(id);
    assert.ok(g.boxes.some(b => b.gold) && g.boxes.some(b => !b.gold), id);
  }
  const rng = R.rng(9), got = {};
  for (let i = 0; i < 3000; i++) { const k = R.rollItem(rng, 3, 6, false, true); got[k] = (got[k] || 0) + 1; }
  assert.ok(!got.goo && !got.magnet, 'no weak items from a chest');
  assert.ok(got.turbo3 > 0, 'chests can hold the triple turbo');
  const { r } = freshRace(W1[0]);
  r.phase = 'race'; r.cars.length = 1;
  const p = r.cars[0], bi = r.g.boxes.findIndex(b => b.gold), b = r.g.boxes[bi];
  R._place(r, p, b.s - 1.5, b.off); p.v = 8;
  for (let i = 0; i < 30; i++) { R.input(r, { aim: R.headingAt(r.g, p.s) }); R.stepRace(r, 1 / 60); }
  assert.ok(p.item && !['goo', 'magnet'].includes(p.item), 'strong item ' + p.item);
  assert.ok(p.coins >= R.CHEST_COINS, 'chest coins');
  assert.ok(r.boxes[bi].t > R.BOX_RESPAWN, 'gold comes back slower');
  assert.ok(r.events.some(e => e.type === 'box' && e.gold));
});

test('the triple turbo boosts three times before it is used up', () => {
  const { r } = freshRace(W1[0]);
  r.phase = 'race'; r.cars.length = 1;
  const p = r.cars[0];
  p.item = 'turbo3'; p.itemN = 3;
  for (let k = 3; k >= 1; k--) {
    p.boostT = 0;
    R.input(r, { item: true }); R.stepRace(r, 1 / 60); R.input(r, {});
    assert.ok(p.boostT > 0, 'boost ' + k);
    assert.equal(p.item, k > 1 ? 'turbo3' : null);
    assert.equal(p.itemN, k - 1);
  }
  assert.ok(R.ITEMS.turbo3 && R.ITEM_KEYS.includes('turbo3'));
});

test('places start from the grid order (the player starts 2nd), and the countdown shows it', () => {
  const { r } = freshRace(W1[0]);
  assert.equal(r.cars[0].place, 2, 'player on the 2nd grid slot');
  assert.deepEqual([...r.cars.map(c => c.place)].sort(), [1, 2, 3, 4, 5, 6]);
  // the place each car starts in is the order of the grid along the road
  const byProg = r.cars.slice().sort((a, b) => b.prog - a.prog).map(c => c.i);
  assert.deepEqual([...byProg], [...r.cars.slice().sort((a, b) => a.place - b.place).map(c => c.i)]);
  while (r.phase === 'count') { R.stepRace(r, 1 / 60); assert.equal(r.cars[0].place, 2, 'still 2nd in the countdown'); }
});

test('a crate is only used up when a car takes an item from it; a full-handed car leaves it (and a chest) for others', () => {
  for (const gold of [false, true]) {
    const { r } = freshRace(W1[0]);
    r.phase = 'race'; r.cars.length = 1;
    const p = r.cars[0], bi = r.g.boxes.findIndex(b => !!b.gold === gold), b = r.g.boxes[bi];
    p.item = 'shield'; p.rollT = 0; p.itemDelay = 99; p.coins = 0;
    R._place(r, p, b.s - 1.5, b.off); p.v = 8;
    for (let i = 0; i < 30; i++) { R.input(r, { aim: R.headingAt(r.g, p.s) }); R.stepRace(r, 1 / 60); }
    const name = gold ? 'chest' : 'crate';
    assert.equal(r.boxes[bi].t, 0, name + ' still there');
    assert.equal(p.item, 'shield', name + ': kept its item');
    assert.equal(p.coins, 0, name + ': no chest coins without taking it');
    assert.equal(r.events.filter(e => e.type === 'boxEmpty').length, 1, name + ': one bump sound for the pass, not one a frame');
    // empty-handed, the same crate gives an item and goes
    p.item = null; p.itemN = 0;
    R._place(r, p, b.s - 1.5, b.off); p.v = 8;
    for (let i = 0; i < 30; i++) { R.input(r, { aim: R.headingAt(r.g, p.s) }); R.stepRace(r, 1 / 60); }
    assert.ok(p.item && r.boxes[bi].t > 0, name + ' taken');
  }
});

test('when the player finishes, the rest of the field is finished at its real pace', () => {
  // the estimate the race gives each rival against the time it really takes to drive on
  for (const id of [W1[0], R.WORLDS[2].tracks[0], R.WORLDS[4].tracks[2]]) {
    const run = () => {
      const s = R.newState(5), r = R.startRace(s, id), p = r.cars[0];
      while (r.t < 30) { R.input(r, R.botInput(r, p, 'clean')); R.stepRace(r, 1 / 60); }
      return r;
    };
    const a = run(), L = a.g.L;
    a.cars[0].prog = a.laps * L + 0.01; R.stepRace(a, 1 / 60); // the player crosses the line
    assert.equal(a.phase, 'done');
    // the same race with the rivals driving on to the line
    const b = run();
    b.phase = 'done'; b.cars.forEach(c => { c.done = true; });
    const fin = {}; let t = b.t;
    while (t < 900 && Object.keys(fin).length < 5) { R.stepRace(b, 1 / 60); t += 1 / 60; b.cars.forEach(c => { if (c.i && !fin[c.i] && c.prog >= b.laps * L) fin[c.i] = t; }); }
    for (const c of a.cars.slice(1)) {
      const est = c.finishT - a.t, real = fin[c.i] - b.t;
      assert.ok(Math.abs(est / real - 1) < 0.08, `${id} rival ${c.i}: estimated ${est.toFixed(1)} s to go, really ${real.toFixed(1)}`);
    }
  }
});

// steering help: a race with the stick let go, or swung at random, for each level; seconds off the road and finish
function assistRun(trackId, assist, mode) {
  const s = R.newState(3); assert.ok(R.setAssist(s, assist));
  const r = R.startRace(s, trackId), p = r.cars[0];
  let off = 0;
  while (!p.done && r.t < 400) {
    const w = Math.sin(r.t * 0.7);
    R.input(r, mode === 'idle' ? {} : { steer: w > 0.3 ? 1 : w < -0.3 ? -1 : 0, ease: true });
    R.stepRace(r, 1 / 20);
    if (r.phase === 'race' && Math.abs(p.d || 0) > r.g.hw) off += 1 / 20;
  }
  return { done: p.done, off, place: p.place };
}
test('steering help: Off leaves the road with no steering; Helper and Auto finish world 1 on the road, idle or swinging the stick', () => {
  assert.equal(R.ASSIST.length, 3);
  assert.ok(assistRun('meadow', 0, 'idle').off > 60, 'no help, no steering: off the road');
  for (const id of W1) for (const a of [1, 2]) for (const mode of ['idle', 'wiggle']) {
    const o = assistRun(id, a, mode);
    assert.ok(o.done, `${id} ${R.ASSIST[a]} ${mode} finishes`);
    assert.ok(o.off < 3, `${id} ${R.ASSIST[a]} ${mode}: ${o.off.toFixed(1)} s off the road`);
  }
});
test('steering help: Auto moves across the road with the stick; the setting saves and rivals never get it', () => {
  const s = R.newState(3); R.setAssist(s, 2);
  const r = R.startRace(s, 'meadow'), p = r.cars[0];
  while (r.phase !== 'race') R.stepRace(r, 1 / 20);
  while (r.t < 8) { R.input(r, {}); R.stepRace(r, 1 / 20); }
  const d0 = p.d;
  assert.ok(d0 > 1, 'it keeps the lane it started in (the grid slot on the right) ' + d0.toFixed(2));
  for (let i = 0; i < 40; i++) { R.input(r, { steer: -1, ease: true }); R.stepRace(r, 1 / 20); }
  assert.ok(d0 - p.d > 3, 'held left for 2 s crosses the road ' + (d0 - p.d).toFixed(2));
  assert.ok(Math.abs(p.d) < r.g.hw - 1, 'but stays off the edge');
  assert.ok(r.cars.slice(1).every(c => !c.assist));
  assert.equal(R.deserialize(R.serialize(s)).assist, 2);
  assert.equal(R.deserialize(R.serialize(R.newState(1))).assist, 0);
  assert.equal(R.setAssist(s, 3), false); assert.equal(R.setAssist(s, 1.5), false); assert.equal(s.assist, 2);
});
test('steering help: Helper still lets a player race (the sloppy bot wins world 1 with it on)', () => {
  for (const id of W1) {
    const s = R.newState(3); R.setAssist(s, 1);
    const r = R.startRace(s, id); drive(r, 'sloppy');
    assert.equal(r.cars[0].place, 1, id);
  }
});
