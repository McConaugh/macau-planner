'use strict';
// Verification & scaling test suite for planner.js (works in both Node.js and macOS jsc).
// Run via jsc: /System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc tests/test-solver.js
// Or via Node: node tests/test-solver.js

let readText, loadMod;
if (typeof require === 'function') {
  const fs = require('fs');
  readText = p => fs.readFileSync(p, 'utf8');
  loadMod = p => require('../' + p);
} else {
  readText = p => read(p);
  const cache = {};
  loadMod = p => {
    if (cache[p]) return cache[p];
    const m = { exports: {} };
    const req = id => {
      if (id.includes('sim-network')) return loadMod('tools/sim-network.js');
      if (id.includes('gen-city')) return loadMod('tools/gen-city.js');
      return {};
    };
    const fn = new Function('module', 'exports', 'require', '__dirname', readText(p));
    fn(m, m.exports, req, p.split('/').slice(0, -1).join('/'));
    cache[p] = m.exports;
    return m.exports;
  };
}
const log = typeof print === 'function' ? print : console.log;

const Legacy = loadMod('tests/legacy/planner.js');
const Planner = loadMod('planner.js');
const { generate } = loadMod('tools/gen-city.js');
const macauSim = JSON.parse(readText('cities/macau-sim.json'));

let failures = 0;
function assert(cond, msg) {
  if (!cond) { failures++; log('FAIL: ' + msg); }
}

// ---------------------------------------------------------------------------
// 1. Regression test: new exact DP vs legacy Macau planner across 24 configs
// ---------------------------------------------------------------------------
log('=== 1. Regression vs legacy planner (Macau 10-spot sim) ===');
const cases = [
  { mode: 'advanced', start: 10, end: 11, people: 2, budget: 120, must: [0, 8], weights: [80, 40, 60, 70], from: 540, to: 1260, walk: 120 },
  { mode: 'basic', start: 10, end: 11, people: 2, budget: 120, must: [0, 8], weights: [80, 40, 60, 70], from: 540, to: 1260, walk: 1440 },
  { mode: 'basic', start: 10, end: 10, people: 1, budget: 60, must: [], weights: [50, 50, 50, 50], from: 540, to: 1140, walk: 1440 },
  { mode: 'basic', start: 10, end: 10, people: 4, budget: 0, must: [], weights: [100, 0, 0, 0], from: 540, to: 1200, walk: 1440 },
  { mode: 'advanced', start: 11, end: 10, people: 5, budget: 300, must: [2, 6], weights: [20, 90, 60, 10], from: 540, to: 1260, walk: 90 },
  { mode: 'advanced', start: 11, end: 11, people: 3, budget: 200, must: [7], weights: [0, 0, 0, 0], from: 570, to: 1230, walk: 150 },
  { mode: 'basic', start: 11, end: 10, people: 6, budget: 180, must: [3, 4, 9], weights: [10, 20, 30, 40], from: 600, to: 1200, walk: 1440 },
  { mode: 'advanced', start: 10, end: 10, people: 2, budget: 50, must: [0], weights: [100, 50, 50, 0], from: 540, to: 1260, walk: 100 },
  { mode: 'basic', start: 10, end: 11, people: 10, budget: 500, must: [1, 5], weights: [40, 40, 80, 80], from: 540, to: 1260, walk: 1440 },
  { mode: 'advanced', start: 10, end: 11, people: 2, budget: 30, must: [0, 8], weights: [80, 40, 60, 70], from: 540, to: 1260, walk: 120 }
];
const idxToId = i => i < 10 ? String.fromCharCode(65 + i) : (i === 10 ? 'PEN' : 'HQ');

for (let ci = 0; ci < cases.length; ci++) {
  const c = cases[ci];
  const oldRes = Legacy.solve(c);
  const newCfg = {
    ...c,
    start: idxToId(c.start),
    end: idxToId(c.end),
    must: c.must.map(idxToId),
    solver: 'exact'
  };
  const newRes = Planner.solve(macauSim, newCfg);
  for (const tab of ['paid', 'free', 'most']) {
    const a = oldRes[tab], b = newRes[tab];
    assert(Boolean(a) === Boolean(b), `case ${ci} ${tab}: null mismatch (${!!a} vs ${!!b})`);
    if (a && b) {
      assert(a.count === b.count, `case ${ci} ${tab}: count ${a.count} vs ${b.count}`);
      assert(Math.abs(a.cost - b.cost) < 1e-6, `case ${ci} ${tab}: cost ${a.cost} vs ${b.cost}`);
      assert(a.walk === b.walk, `case ${ci} ${tab}: walk ${a.walk} vs ${b.walk}`);
      assert(a.arrive === b.arrive, `case ${ci} ${tab}: arrive ${a.arrive} vs ${b.arrive}`);
      assert(Math.abs(a.value - b.value) < 1e-6, `case ${ci} ${tab}: value ${a.value} vs ${b.value}`);
    }
  }
}
log(`Checked ${cases.length} Macau scenarios against legacy planner.`);

// ---------------------------------------------------------------------------
// 2. Exact DP vs Brute Force on random small cities (n = 6, basic mode)
// ---------------------------------------------------------------------------
log('=== 2. Exact DP vs Brute-Force Enumeration (n = 6) ===');
function bruteForceBasic(city, cfg) {
  const ctx = Planner.prepare(city);
  const start = ctx.idToIdx.get(cfg.start), end = ctx.idToIdx.get(cfg.end);
  const must = new Set((cfg.must || []).map(id => ctx.idToIdx.get(id)));
  const road = Array.from({ length: ctx.P }, (_, u) => Array.from({ length: ctx.P }, (_, v) =>
    u === v ? [{ min: 0, walk: 0, cost: 0 }] : ctx.adj[u][v].map(e => ({
      min: e.min, walk: e.walk,
      cost: e.per === 'person' ? e.fare * cfg.people : e.per === 'vehicle' ? e.fare * Math.ceil(cfg.people / e.capacity) : 0
    }))
  ));
  let bestPaidRatio = -1, bestPaidCount = 0, bestMostCount = 0;
  function dfs(loc, mask, count, time, cost) {
    if (count > 0) {
      let okMust = true;
      for (const req of must) if (!(mask & (1 << req))) { okMust = false; break; }
      if (okMust) {
        for (const r of road[loc][end]) {
          const fc = cost + r.cost, ft = time + r.min;
          if (ft <= cfg.to && fc <= cfg.budget) {
            if (count > bestMostCount) bestMostCount = count;
            if (fc > 0) {
              const ratio = count / fc;
              if (ratio > bestPaidRatio + 1e-12 || (Math.abs(ratio - bestPaidRatio) <= 1e-12 && count > bestPaidCount)) {
                bestPaidRatio = ratio; bestPaidCount = count;
              }
            }
          }
        }
      }
    }
    for (let j = 0; j < ctx.N; j++) {
      if (mask & (1 << j)) continue;
      const p = ctx.places[j];
      for (const r of road[loc][j]) {
        const nc = cost + r.cost;
        if (nc > cfg.budget) continue;
        const begin = Math.max(time + r.min, p.openMin);
        const nt = begin + p.stay;
        if (nt > Math.min(cfg.to, p.closeMin)) continue;
        dfs(j, mask | (1 << j), count + 1, nt, nc);
      }
    }
  }
  dfs(start, 0, 0, cfg.from, 0);
  return { bestPaidRatio, bestPaidCount, bestMostCount };
}

for (let seed = 1; seed <= 5; seed++) {
  const c6 = generate(6, seed);
  const cfg6 = { mode: 'basic', start: 'W', end: 'E', people: 2, budget: 100, must: [c6.places[0].id], weights: [1, 1, 1, 1], from: 540, to: 1140, solver: 'exact' };
  const bf = bruteForceBasic(c6, cfg6);
  const dp = Planner.solve(c6, cfg6);
  const dpRatio = dp.paid ? dp.paid.count / dp.paid.cost : -1;
  const dpMost = dp.most ? dp.most.count : 0;
  assert(Math.abs(dpRatio - bf.bestPaidRatio) < 1e-9, `BF seed ${seed}: ratio DP=${dpRatio} vs BF=${bf.bestPaidRatio}`);
  assert(dpMost === bf.bestMostCount, `BF seed ${seed}: most DP=${dpMost} vs BF=${bf.bestMostCount}`);
}
log('Verified 5 random 6-spot cities against brute-force DFS.');

// ---------------------------------------------------------------------------
// 3. Heuristic optimality gap vs Exact DP on n = 10 & n = 12
// ---------------------------------------------------------------------------
log('=== 3. Heuristic vs Exact DP quality & speed ===');
function compareCity(label, city, cfg) {
  const ex = Planner.solve(city, { ...cfg, solver: 'exact' });
  const he = Planner.solve(city, { ...cfg, solver: 'heuristic' });
  const exR = ex.paid ? ex.paid.value / ex.paid.cost : 0;
  const heR = he.paid ? he.paid.value / he.paid.cost : 0;
  const gap = exR > 0 ? ((exR - heR) / exR * 100).toFixed(2) + '%' : 'n/a';
  const exM = ex.most ? ex.most.count : 0, heM = he.most ? he.most.count : 0;
  log(`  ${label}: exact=${ex.meta.ms}ms (val/C=${exR.toFixed(4)}, most=${exM}) | heur=${he.meta.ms}ms (val/C=${heR.toFixed(4)}, most=${heM}) | gap=${gap}`);
  assert(heR <= exR + 1e-6, `${label}: heuristic exceeded exact? ${heR} > ${exR}`);
  assert(heM <= exM, `${label}: heuristic most exceeded exact?`);
}

compareCity('Macau-10 basic', macauSim, { ...macauSim.defaults, mode: 'basic' });
compareCity('Macau-10 adv  ', macauSim, { ...macauSim.defaults, mode: 'advanced' });
for (const n of [10, 12]) {
  const syn = generate(n, 2);
  compareCity(`Syn-${n} basic  `, syn, { ...syn.defaults, mode: 'basic' });
  compareCity(`Syn-${n} adv    `, syn, { ...syn.defaults, mode: 'advanced' });
}

// ---------------------------------------------------------------------------
// 4. Scaling benchmark: Exact (n=8..14) and Heuristic (n=15..60)
// ---------------------------------------------------------------------------
log('=== 4. Scaling benchmark ===');
for (const n of [8, 10, 12, 14]) {
  const syn = generate(n, 3);
  const res = Planner.solve(syn, { ...syn.defaults, mode: 'basic', solver: 'exact' });
  log(`  Exact     n=${String(n).padStart(2)}: ${String(res.meta.ms).padStart(7)} ms | paid N=${res.paid?.count ?? 0} C=${res.paid?.cost ?? 0} | most N=${res.most?.count ?? 0}`);
}
for (const n of [15, 25, 40, 60]) {
  const syn = generate(n, 3);
  const resB = Planner.solve(syn, { ...syn.defaults, mode: 'basic' });
  const resA = Planner.solve(syn, { ...syn.defaults, mode: 'advanced' });
  assert(resB.meta.algorithm === (n <= 15 ? 'exact' : 'heuristic'), `auto solver mismatch for n=${n}`);
  assert(resB.paid !== null && resB.most !== null, `no basic solution for n=${n}`);
  assert(resA.paid !== null && resA.most !== null, `no advanced solution for n=${n}`);
  log(`  Auto(${resB.meta.algorithm.slice(0,4)}) n=${String(n).padStart(2)}: basic=${String(resB.meta.ms).padStart(6)}ms (N=${resB.paid.count}, C=${resB.paid.cost}, most=${resB.most.count}) | adv=${String(resA.meta.ms).padStart(6)}ms (N=${resA.paid.count}, C=${resA.paid.cost}, most=${resA.most.count})`);
}

if (failures > 0) {
  log(`\nFAILED with ${failures} assertion(s).`);
  if (typeof process !== 'undefined') process.exit(1);
  throw new Error(`${failures} test failures`);
} else {
  log('\nALL TESTS PASSED!');
}
