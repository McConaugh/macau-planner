'use strict';
// City-agnostic Macau / Day-Trip Planner solver.
// Supports any city JSON (schema 1) with arbitrary number of spots, terminals, tags, modes and meals.
// Automatically selects:
//   - Exact bitmask DP with Pareto-frontier dominance pruning when N <= exactLimit (default 15)
//   - Dinkelbach + multi-start greedy insertion + local search heuristic when N > exactLimit
// Works in Browser (window.Planner), Web Worker (onmessage), and Node.js (module.exports).

const Planner = (() => {
  const DEFAULT_EXACT_LIMIT = 15;
  const EPS = 1e-9;

  function toMin(v) {
    if (typeof v === 'number') return v;
    const [h, m] = String(v).split(':').map(Number);
    return h * 60 + m;
  }

  function prepare(city) {
    const places = city.places.map((p, idx) => ({
      ...p,
      idx,
      openMin: toMin(p.open),
      closeMin: toMin(p.close),
      stay: Number(p.stay)
    }));
    const N = places.length;
    const terminals = city.terminals.map((t, idx) => ({
      ...t,
      idx: N + idx,
      openMin: 0,
      closeMin: 1440,
      stay: 0,
      tags: []
    }));
    const points = places.concat(terminals);
    const P = points.length;

    const idToIdx = new Map();
    points.forEach(pt => idToIdx.set(pt.id, pt.idx));

    const tagToIdx = new Map();
    city.tags.forEach((t, i) => tagToIdx.set(t.id, i));
    places.forEach(p => {
      p.tagIdx = (p.tags || []).map(id => tagToIdx.get(id)).filter(i => i !== undefined);
    });

    const modeToIdx = new Map();
    city.modes.forEach((m, i) => modeToIdx.set(m.id, i));

    const meals = (city.meals || []).map((m, i) => ({
      id: m.id,
      name: m.name,
      idx: i,
      open: toMin(m.window[0]),
      close: toMin(m.window[1]),
      dur: Number(m.duration)
    }));

    const adj = Array.from({ length: P }, () => Array.from({ length: P }, () => []));
    for (const row of (city.legs || [])) {
      const [fromId, toId, modeId, min, walk, fare, per, transfers] = row;
      const u = idToIdx.get(fromId), v = idToIdx.get(toId);
      const modeIdx = modeToIdx.get(modeId);
      if (u === undefined || v === undefined || modeIdx === undefined) continue;
      const modeDef = city.modes[modeIdx];
      adj[u][v].push({
        mode: modeIdx,
        modeId,
        min: Number(min),
        walk: Number(walk),
        fare: Number(fare),
        per: per || 'free',
        capacity: modeDef.capacity || 4,
        transfer: Number(transfers || 0)
      });
    }

    return { city, places, terminals, points, N, P, idToIdx, tagToIdx, modeToIdx, meals, adj };
  }

  function buildRoad(ctx, people) {
    const { P, adj } = ctx;
    const road = Array.from({ length: P }, () => Array.from({ length: P }, () => []));
    for (let u = 0; u < P; u++) {
      for (let v = 0; v < P; v++) {
        if (u === v) {
          road[u][v] = [{ mode: 0, modeId: ctx.city.modes[0]?.id || 'walk', min: 0, walk: 0, cost: 0, transfer: 0 }];
          continue;
        }
        const legs = [];
        for (const e of adj[u][v]) {
          let cost = 0;
          if (e.per === 'person') cost = e.fare * people;
          else if (e.per === 'vehicle') cost = e.fare * Math.ceil(people / e.capacity);
          cost = Math.round(cost * 100) / 100;
          legs.push({ mode: e.mode, modeId: e.modeId, min: e.min, walk: e.walk, cost, transfer: e.transfer });
        }
        road[u][v] = legs;
      }
    }
    return road;
  }

  function normalizeConfig(ctx, cfg) {
    const adv = cfg.mode === 'advanced';
    const resolveIdx = v => (typeof v === 'number' ? v : ctx.idToIdx.get(v));
    const start = resolveIdx(cfg.start);
    const end = resolveIdx(cfg.end);
    const from = toMin(cfg.from);
    const to = toMin(cfg.to);
    const people = Math.max(1, Math.floor(Number(cfg.people) || 1));
    const limit = Number(cfg.budget);
    const maxWalk = adv && cfg.walk != null ? Number(cfg.walk) : Infinity;

    const mustArr = (cfg.must || []).map(resolveIdx).filter(i => i !== undefined && i >= 0 && i < ctx.N);
    const mustSet = new Set(mustArr);

    const rawW = (cfg.weights || []).map(Number);
    const sum = rawW.reduce((a, b) => a + b, 0);
    const weight = sum > 0 ? rawW : ctx.city.tags.map(() => 1);
    const total = sum > 0 ? sum : Math.max(1, ctx.city.tags.length);

    // Scale factor 60 keeps 1..6-tag averages exact integers
    const SCALE = 60;
    const interest = ctx.places.map(p => {
      if (!p.tagIdx.length) return 0;
      const s = p.tagIdx.reduce((acc, ti) => acc + (weight[ti] || 0), 0);
      return (s * SCALE) / p.tagIdx.length;
    });

    const meals = adv ? ctx.meals : [];
    const M = meals.length;
    const remMealDur = new Array(M + 1).fill(0);
    for (let i = M - 1; i >= 0; i--) remMealDur[i] = remMealDur[i + 1] + meals[i].dur;

    const totalMustDur = [...mustSet].reduce((s, i) => s + ctx.places[i].stay, 0);
    const road = buildRoad(ctx, people);

    return {
      adv, start, end, from, to, people, limit, maxWalk,
      mustSet, totalMustDur, weight, total, SCALE, interest,
      meals, M, remMealDur, road,
      solverPref: cfg.solver || 'auto',
      exactLimit: cfg.exactLimit ?? DEFAULT_EXACT_LIMIT
    };
  }

  function makeRanker() {
    return function rank(u, v, what) {
      if (!v) return true;
      if (what === 'paid') {
        const cmp = u.value * v.cost - v.value * u.cost;
        if (Math.abs(cmp) > EPS) return cmp > 0;
      }
      if (u.count !== v.count) return u.count > v.count;
      if (what === 'most' && Math.abs(u.cost - v.cost) > EPS) return u.cost < v.cost;
      if (Math.abs(u.score - v.score) > EPS) return u.score > v.score;
      if (u.walk !== v.walk) return u.walk < v.walk;
      if (u.time !== v.time) return u.time < v.time;
      return u.transfers < v.transfers;
    };
  }

  function buildItinerary(ctx, pcfg, a) {
    if (!a) return null;
    const events = [];
    const items = [];
    function appendRide(prevTime, prevAt, r, at) {
      if (r.min > 0) {
        events.push({
          kind: 'ride',
          at,
          atId: ctx.points[at].id,
          origin: prevAt,
          originId: ctx.points[prevAt].id,
          start: prevTime,
          end: prevTime + r.min,
          cost: r.cost,
          walk: r.walk,
          mode: r.mode,
          modeId: r.modeId,
          transfer: r.transfer > 0,
          transfers: r.transfer
        });
      }
    }
    for (let s = a.state; s.prev; s = s.prev) items.push(s);
    items.reverse();
    for (const el of items) {
      appendRide(el.prev.time, el.prev.at, el.r, el.at);
      const arrive = el.prev.time + el.r.min;
      if (arrive < el.begin) {
        events.push({
          kind: 'wait',
          start: arrive,
          end: el.begin,
          at: el.at,
          atId: ctx.points[el.at].id,
          cost: 0,
          walk: 0
        });
      }
      events.push({
        kind: el.kind,
        mealIdx: el.mealIdx,
        at: el.at,
        atId: ctx.points[el.at].id,
        start: el.begin,
        end: el.time,
        cost: 0,
        walk: 0
      });
    }
    appendRide(a.state.time, a.state.at, a.r, pcfg.end);
    const denom = pcfg.SCALE * pcfg.total;
    return {
      events,
      count: a.count,
      visited: a.visited,
      cost: Math.round(a.cost * 100) / 100,
      walk: a.walk,
      arrive: a.time,
      transfers: a.transfers,
      affinity: a.score / denom,
      value: a.value / denom
    };
  }

  // ---------------------------------------------------------------------------
  // Exact Solver: Bitmask DP with Pareto-frontier pruning (supports N <= 30)
  // ---------------------------------------------------------------------------
  function solveExact(ctx, pcfg) {
    const { N, P, places } = ctx;
    const {
      adv, start, end, from, to, limit, maxWalk,
      mustSet, totalMustDur, total, SCALE, interest,
      meals, M, remMealDur, road
    } = pcfg;

    let needMask = 0;
    for (const i of mustSet) needMask |= (1 << i);

    const rank = makeRanker();
    const answer = { paid: null, free: null, most: null };

    function maskToIds(m) {
      const ids = [];
      for (let i = 0; i < N; i++) if (m & (1 << i)) ids.push(places[i].id);
      return ids;
    }

    function finish(state, meta, mask, loc) {
      for (const r of road[loc][end]) {
        const cost = state.cost + r.cost;
        const time = state.time + r.min;
        const walk = state.walk + r.walk;
        if (time > to || cost > limit + EPS || walk > maxWalk) continue;
        const value = meta.count * SCALE * total + (adv ? 2 * meta.score : 0);
        const out = {
          count: meta.count,
          score: meta.score,
          value,
          cost,
          time,
          walk,
          transfers: state.transfers + r.transfer,
          r,
          state,
          visited: null,
          mask
        };
        const kind = cost === 0 ? 'free' : 'paid';
        if (rank(out, answer[kind], kind)) answer[kind] = out;
        if (rank(out, answer.most, 'most')) answer.most = out;
      }
    }

    const phaseSlots = M + 1;
    const strideMask = P * phaseSlots;

    // layer maps integer key -> { front: [...], count, score, remMust }
    let layer = new Map([
      [start, {
        front: [{ cost: 0, walk: 0, time: from, at: start, transfers: 0 }],
        count: 0,
        score: 0,
        remMust: totalMustDur
      }]
    ]);

    for (let depth = 0; layer.size && depth <= N + M; depth++) {
      const next = new Map();
      for (const [key, entry] of layer) {
        const i = key % P;
        const tmp = Math.floor(key / P);
        const phase = tmp % phaseSlots;
        const m = Math.floor(tmp / phaseSlots);

        if (m && (m & needMask) === needMask && phase === M) {
          for (const q of entry.front) finish(q, entry, m, i);
        }

        for (let j = 0; j < N; j++) {
          const place = places[j];
          const bit = 1 << j;
          for (let meal = 0; meal <= 1; meal++) {
            if (meal) {
              if (phase >= M || !place.meal) continue;
            } else {
              if (m & bit) continue;
            }

            const mm = meal ? m : (m | bit);
            const pp = phase + meal;
            const dur = meal ? meals[phase].dur : place.stay;
            const open = meal ? Math.max(place.openMin, meals[phase].open) : place.openMin;
            const remMustNext = (!meal && mustSet.has(j)) ? (entry.remMust - place.stay) : entry.remMust;

            let close = Math.min(to - remMustNext - remMealDur[pp], place.closeMin);
            if (meal) close = Math.min(close, meals[phase].close);
            if (pp < M) close = Math.min(close, meals[pp].close - meals[pp].dur);
            if (open + dur > close) continue;

            const k = mm * strideMask + pp * P + j;
            let dest = next.get(k);

            for (const q of entry.front) {
              if (q.time + dur > close) continue;
              routeLoop: for (const r of road[i][j]) {
                const cost = q.cost + r.cost;
                const walk = q.walk + r.walk;
                if (cost > limit + EPS || walk > maxWalk) continue;
                const begin = Math.max(q.time + r.min, open);
                const time = begin + dur;
                if (time > close) continue;
                const transfers = q.transfers + r.transfer;

                if (!dest) {
                  dest = {
                    front: [],
                    count: entry.count + (meal ? 0 : 1),
                    score: entry.score + (meal ? 0 : interest[j]),
                    remMust: remMustNext
                  };
                  next.set(k, dest);
                }
                const bucket = dest.front;
                for (let h = bucket.length - 1; h >= 0; h--) {
                  const a = bucket[h];
                  if ((a.cost === 0) !== (cost === 0)) continue;
                  if (a.cost <= cost + EPS && a.time <= time && a.walk <= walk &&
                      (a.cost < cost - EPS || a.walk < walk || a.transfers <= transfers)) {
                    continue routeLoop;
                  }
                  if (cost <= a.cost + EPS && time <= a.time && walk <= a.walk &&
                      (cost < a.cost - EPS || walk < a.walk || transfers <= a.transfers)) {
                    bucket[h] = bucket[bucket.length - 1];
                    bucket.pop();
                  }
                }
                bucket.push({
                  time, cost, walk, transfers, at: j, r, prev: q, begin,
                  kind: meal ? meals[phase].id : 'visit',
                  mealIdx: meal ? phase : -1
                });
              }
            }
          }
        }
      }
      layer = next;
    }

    for (const key of ['paid', 'free', 'most']) {
      if (answer[key]) answer[key].visited = maskToIds(answer[key].mask);
    }
    return {
      paid: buildItinerary(ctx, pcfg, answer.paid),
      free: buildItinerary(ctx, pcfg, answer.free),
      most: buildItinerary(ctx, pcfg, answer.most)
    };
  }

  // ---------------------------------------------------------------------------
  // Heuristic Solver: Dinkelbach + Multi-Start Greedy Insertion + Local Search
  // Scales cleanly to arbitrary N (e.g. N = 20..200) in milliseconds.
  // ---------------------------------------------------------------------------
  function solveHeuristic(ctx, pcfg) {
    const { N, places } = ctx;
    const {
      adv, start, end, from, to, limit, maxWalk,
      mustSet, total, SCALE, interest,
      meals, M, road
    } = pcfg;

    const rank = makeRanker();
    const answer = { paid: null, free: null, most: null };

    // Fast 1D Pareto-front DP along a fixed stop sequence to pick optimal transport modes.
    // seq: [{ at, kind: 'visit'|mealId, mealIdx: -1|0..M-1 }, ...]
    // modeFilter: 'all' | 'free'
    function evaluateSeq(seq, modeFilter = 'all') {
      let count = 0, score = 0;
      const visitedSet = new Set();
      let mealCount = 0;
      for (const s of seq) {
        if (s.kind === 'visit') {
          if (visitedSet.has(s.at)) return null;
          visitedSet.add(s.at);
          count++;
          score += interest[s.at];
        } else {
          if (s.mealIdx !== mealCount) return null;
          mealCount++;
        }
      }
      if (count === 0) return null;
      for (const req of mustSet) if (!visitedSet.has(req)) return null;
      if (mealCount !== M) return null;

      let front = [{ cost: 0, walk: 0, time: from, at: start, transfers: 0 }];
      for (let step = 0; step < seq.length; step++) {
        const s = seq[step];
        const place = places[s.at];
        const isMeal = s.kind !== 'visit';
        const dur = isMeal ? meals[s.mealIdx].dur : place.stay;
        const open = isMeal ? Math.max(place.openMin, meals[s.mealIdx].open) : place.openMin;
        const close = isMeal ? Math.min(place.closeMin, meals[s.mealIdx].close, to) : Math.min(place.closeMin, to);
        if (open + dur > close) return null;

        const next = [];
        for (const q of front) {
          if (q.time + dur > close) continue;
          const legs = road[q.at][s.at];
          routeLoop: for (let li = 0; li < legs.length; li++) {
            const r = legs[li];
            if (modeFilter === 'free' && r.cost > 0) continue;
            const cost = q.cost + r.cost;
            const walk = q.walk + r.walk;
            if (cost > limit + EPS || walk > maxWalk) continue;
            const begin = Math.max(q.time + r.min, open);
            const time = begin + dur;
            if (time > close) continue;
            const transfers = q.transfers + r.transfer;

            for (let h = next.length - 1; h >= 0; h--) {
              const a = next[h];
              if ((a.cost === 0) !== (cost === 0)) continue;
              if (a.cost <= cost + EPS && a.time <= time && a.walk <= walk &&
                  (a.cost < cost - EPS || a.walk < walk || a.transfers <= transfers)) {
                continue routeLoop;
              }
              if (cost <= a.cost + EPS && time <= a.time && walk <= a.walk &&
                  (cost < a.cost - EPS || walk < a.walk || transfers <= a.transfers)) {
                next[h] = next[next.length - 1];
                next.pop();
              }
            }
            next.push({ time, cost, walk, transfers, at: s.at, r, prev: q, begin, kind: s.kind, mealIdx: s.mealIdx });
          }
        }
        if (!next.length) return null;
        // Cap frontier size per step to guarantee speed on huge sequences
        if (next.length > 24) {
          next.sort((a, b) => a.cost - b.cost || a.time - b.time || a.walk - b.walk);
          next.length = 24;
        }
        front = next;
      }

      const value = count * SCALE * total + (adv ? 2 * score : 0);
      const visitedIds = [...visitedSet].map(i => places[i].id);
      let bestPaid = null, bestFree = null, bestMost = null;

      for (const q of front) {
        for (const r of road[q.at][end]) {
          if (modeFilter === 'free' && r.cost > 0) continue;
          const cost = q.cost + r.cost;
          const time = q.time + r.min;
          const walk = q.walk + r.walk;
          if (time > to || cost > limit + EPS || walk > maxWalk) continue;
          const out = {
            count, score, value, cost, time, walk,
            transfers: q.transfers + r.transfer,
            r, state: q, visited: visitedIds
          };
          if (cost === 0) {
            if (rank(out, bestFree, 'free')) bestFree = out;
            if (rank(out, answer.free, 'free')) answer.free = out;
          } else {
            if (rank(out, bestPaid, 'paid')) bestPaid = out;
            if (rank(out, answer.paid, 'paid')) answer.paid = out;
          }
          if (rank(out, bestMost, 'most')) bestMost = out;
          if (rank(out, answer.most, 'most')) answer.most = out;
        }
      }
      if (!bestMost) return null;
      return { paid: bestPaid, free: bestFree, most: bestMost };
    }

    // Check feasibility of a partial sequence (ignoring mustSet/meal completeness, used while building seeds)
    function minFinishPartial(seq, modeFilter = 'all') {
      let front = [{ cost: 0, walk: 0, time: from, at: start, transfers: 0 }];
      for (const s of seq) {
        const place = places[s.at];
        const isMeal = s.kind !== 'visit';
        const dur = isMeal ? meals[s.mealIdx].dur : place.stay;
        const open = isMeal ? Math.max(place.openMin, meals[s.mealIdx].open) : place.openMin;
        const close = isMeal ? Math.min(place.closeMin, meals[s.mealIdx].close, to) : Math.min(place.closeMin, to);
        if (open + dur > close) return null;
        const next = [];
        for (const q of front) {
          if (q.time + dur > close) continue;
          for (const r of road[q.at][s.at]) {
            if (modeFilter === 'free' && r.cost > 0) continue;
            const cost = q.cost + r.cost, walk = q.walk + r.walk;
            if (cost > limit + EPS || walk > maxWalk) continue;
            const begin = Math.max(q.time + r.min, open), time = begin + dur;
            if (time > close) continue;
            next.push({ time, cost, walk, at: s.at });
          }
        }
        if (!next.length) return null;
        next.sort((a, b) => a.time - b.time || a.cost - b.cost);
        // Keep earliest + cheapest few
        const pruned = [next[0]];
        for (let i = 1; i < next.length && pruned.length < 10; i++) {
          const prev = pruned[pruned.length - 1];
          if (next[i].cost < prev.cost - EPS || next[i].walk < prev.walk) pruned.push(next[i]);
        }
        front = pruned;
      }
      let best = null;
      for (const q of front) {
        for (const r of road[q.at][end]) {
          if (modeFilter === 'free' && r.cost > 0) continue;
          const cost = q.cost + r.cost, time = q.time + r.min, walk = q.walk + r.walk;
          if (time > to || cost > limit + EPS || walk > maxWalk) continue;
          if (!best || cost < best.cost - EPS || (Math.abs(cost - best.cost) <= EPS && time < best.time)) {
            best = { cost, time, walk };
          }
        }
      }
      return best;
    }

    // Precompute cheapest / fastest leg estimates for fast candidate ordering
    const minCost = Array.from({ length: ctx.P }, (_, u) =>
      Array.from({ length: ctx.P }, (_, v) => {
        let best = Infinity;
        for (const r of road[u][v]) if (r.cost < best) best = r.cost;
        return best;
      })
    );
    const mealSpots = places.filter(p => p.meal).map(p => p.idx);

    // Build feasible base sequences containing all must-visits + required meals
    function buildBaseSequences(modeFilter = 'all') {
      const mustList = [...mustSet];
      const seeds = [];
      const orderings = [
        [...mustList].sort((a, b) => places[a].closeMin - places[b].closeMin),
        [...mustList].sort((a, b) => minCost[start][a] - minCost[start][b]),
        [...mustList].sort((a, b) => places[a].openMin - places[b].openMin)
      ];

      // Pick candidate meal hosts (prefer must spots that support meals, then cheapest from start/end)
      const mealCandidates = mealSpots.slice().sort((a, b) => {
        const ma = mustSet.has(a) ? 0 : 1, mb = mustSet.has(b) ? 0 : 1;
        if (ma !== mb) return ma - mb;
        return (minCost[start][a] + minCost[a][end]) - (minCost[start][b] + minCost[b][end]);
      }).slice(0, Math.min(8, mealSpots.length));

      // Build meal-spot assignments to diversify seeds (crucial when meals drive cross-zone cost)
      const mealAssignments = [];
      if (M === 0) {
        mealAssignments.push([]);
      } else if (M === 1) {
        for (const s0 of mealCandidates.slice(0, 5)) mealAssignments.push([s0]);
      } else {
        // Prefer same-spot or low-transfer pairs across zones
        const pairs = [];
        for (const s0 of mealCandidates.slice(0, 6)) {
          for (const s1 of mealCandidates.slice(0, 6)) {
            const c = minCost[start][s0] + minCost[s0][s1] + minCost[s1][end];
            pairs.push({ spots: [s0, s1], c });
          }
        }
        pairs.sort((a, b) => a.c - b.c);
        for (const p of pairs.slice(0, 8)) {
          const arr = p.spots.slice();
          while (arr.length < M) arr.push(p.spots[p.spots.length - 1]);
          mealAssignments.push(arr);
        }
      }

      const seenSeedKey = new Set();
      for (const ord of orderings) {
        let mustSeq = [];
        let okMust = true;
        for (const idx of ord) {
          let bestPos = -1, bestScore = Infinity;
          for (let pos = 0; pos <= mustSeq.length; pos++) {
            const cand = mustSeq.slice(0, pos).concat([{ at: idx, kind: 'visit', mealIdx: -1 }], mustSeq.slice(pos));
            const res = minFinishPartial(cand, modeFilter);
            if (res) {
              const sc = res.cost * 10 + res.time * 0.1;
              if (sc < bestScore) { bestScore = sc; bestPos = pos; }
            }
          }
          if (bestPos < 0) { okMust = false; break; }
          mustSeq.splice(bestPos, 0, { at: idx, kind: 'visit', mealIdx: -1 });
        }
        if (!okMust) continue;

        for (const mAssign of mealAssignments) {
          let seq = mustSeq.slice();
          let ok = true;
          for (let mi = 0; mi < M && ok; mi++) {
            const spot = mAssign[mi];
            let bestCand = null, bestScore = Infinity;
            const minPos = mi === 0 ? 0 : (seq.findIndex(x => x.mealIdx === mi - 1) + 1);
            for (let pos = minPos; pos <= seq.length; pos++) {
              const cand = seq.slice(0, pos).concat([{ at: spot, kind: meals[mi].id, mealIdx: mi }], seq.slice(pos));
              const res = minFinishPartial(cand, modeFilter);
              if (res) {
                const sc = res.cost * 10 + res.time * 0.1;
                if (sc < bestScore) { bestScore = sc; bestCand = cand; }
              }
            }
            if (!bestCand) ok = false;
            else seq = bestCand;
          }
          if (!ok) continue;

          if (mustList.length === 0) {
            const candidates = places.map(p => p.idx)
              .sort((a, b) => (minCost[start][a] + minCost[a][end]) - (minCost[start][b] + minCost[b][end]))
              .slice(0, Math.min(8, N));
            for (const c of candidates) {
              for (let pos = 0; pos <= seq.length; pos++) {
                const cand = seq.slice(0, pos).concat([{ at: c, kind: 'visit', mealIdx: -1 }], seq.slice(pos));
                const key = cand.map(x => x.kind + ':' + x.at).join(',');
                if (!seenSeedKey.has(key) && evaluateSeq(cand, modeFilter)) {
                  seenSeedKey.add(key);
                  seeds.push(cand);
                  break;
                }
              }
              if (seeds.length >= 8) break;
            }
          } else {
            const key = seq.map(x => x.kind + ':' + x.at).join(',');
            if (!seenSeedKey.has(key) && evaluateSeq(seq, modeFilter)) {
              seenSeedKey.add(key);
              seeds.push(seq);
            }
          }
          if (seeds.length >= 10) break;
        }
        if (seeds.length >= 10) break;
      }
      // Sort seeds by lowest initial cost so Dinkelbach starts from cheap feasible backbones
      seeds.sort((a, b) => {
        const ea = evaluateSeq(a, modeFilter)?.most, eb = evaluateSeq(b, modeFilter)?.most;
        return (ea ? ea.cost : Infinity) - (eb ? eb.cost : Infinity);
      });
      return seeds;
    }

    // Objective score helper for a given optimization mode:
    //   obj === 'dinkelbach': value - lambda * cost (for paid solutions, cost > 0)
    //   obj === 'ratio':      value / cost (for paid solutions)
    //   obj === 'most':       count * 1e6 - cost * 100 + score / 1e4
    //   obj === 'free':       count * 1e6 + score / 1e4 - time * 0.01
    function scoreOutcome(ev, obj, lambda) {
      if (!ev) return -Infinity;
      if (obj === 'free') {
        const f = ev.free;
        return f ? (f.count * 1e6 + f.score * 1e-4 - f.walk * 1e-5 - f.time * 1e-6) : -Infinity;
      }
      if (obj === 'most') {
        const m = ev.most;
        return m ? (m.count * 1e6 - m.cost * 100 + m.score * 1e-4 - m.time * 1e-6) : -Infinity;
      }
      const p = ev.paid;
      if (!p) return -Infinity;
      if (obj === 'dinkelbach') return p.value - lambda * p.cost;
      return p.value / p.cost;
    }

    // Greedy insertion + local search (insert / remove / swap / relocate / meal-rehost)
    function optimizeFrom(initSeq, obj, lambda, modeFilter = 'all') {
      let seq = initSeq.slice();
      let curEv = evaluateSeq(seq, modeFilter);
      let curScore = scoreOutcome(curEv, obj, lambda);
      if (!curEv) return { seq, ev: null, score: -Infinity };

      const visited = new Set(seq.filter(s => s.kind === 'visit').map(s => s.at));

      // Run up to 3 outer passes: greedy insert -> local search (which may free time/cost for more inserts)
      for (let pass = 0; pass < 3; pass++) {
        let passImproved = false;

        // Phase 1: Greedy insertion while it improves the objective
        for (let round = 0; round < N; round++) {
          let bestSeq = null, bestEv = null, bestSc = curScore, bestAdded = -1;
          for (let j = 0; j < N; j++) {
            if (visited.has(j)) continue;
            for (let pos = 0; pos <= seq.length; pos++) {
              const cand = seq.slice(0, pos).concat([{ at: j, kind: 'visit', mealIdx: -1 }], seq.slice(pos));
              const ev = evaluateSeq(cand, modeFilter);
              if (!ev) continue;
              const sc = scoreOutcome(ev, obj, lambda);
              if (sc > bestSc + EPS) {
                bestSc = sc; bestSeq = cand; bestEv = ev; bestAdded = j;
              }
            }
          }
          if (bestAdded < 0) break;
          seq = bestSeq; curEv = bestEv; curScore = bestSc;
          visited.add(bestAdded);
          passImproved = true;
        }

        // Phase 2: Local search (joint meal move+rehost, relocate, remove, swap)
        let improved = true;
        let iter = 0;
        while (improved && iter < 14) {
          improved = false;
          iter++;

          // 2a. Jointly move & re-host a meal (prioritizing co-location with already-visited meal spots)
          if (M > 0) {
            const mealOrder = mealSpots.slice().sort((a, b) => (visited.has(b) ? 1 : 0) - (visited.has(a) ? 1 : 0));
            for (let i = 0; i < seq.length; i++) {
              if (seq[i].kind === 'visit') continue;
              const mealItem = seq[i];
              const rest = seq.slice(0, i).concat(seq.slice(i + 1));
              const lo = mealItem.mealIdx === 0 ? 0 : (rest.findIndex(x => x.mealIdx === mealItem.mealIdx - 1) + 1);
              const nextIdx = rest.findIndex(x => x.mealIdx === mealItem.mealIdx + 1);
              const hi = nextIdx < 0 ? rest.length : nextIdx;
              for (const spot of mealOrder) {
                for (let pos = lo; pos <= hi; pos++) {
                  if (pos === i && spot === mealItem.at) continue;
                  const cand = rest.slice(0, pos).concat([{ ...mealItem, at: spot }], rest.slice(pos));
                  const ev = evaluateSeq(cand, modeFilter);
                  if (!ev) continue;
                  const sc = scoreOutcome(ev, obj, lambda);
                  if (sc > curScore + EPS) {
                    seq = cand; curEv = ev; curScore = sc; improved = true; passImproved = true;
                    break;
                  }
                }
                if (improved) break;
              }
              if (improved) break;
            }
            if (improved) continue;
          }

          // 2b. Relocate a stop to another position
          for (let i = 0; i < seq.length; i++) {
            const item = seq[i];
            const rest = seq.slice(0, i).concat(seq.slice(i + 1));
            for (let pos = 0; pos <= rest.length; pos++) {
              if (pos === i) continue;
              const cand = rest.slice(0, pos).concat([item], rest.slice(pos));
              const ev = evaluateSeq(cand, modeFilter);
              if (!ev) continue;
              const sc = scoreOutcome(ev, obj, lambda);
              if (sc > curScore + EPS) {
                seq = cand; curEv = ev; curScore = sc; improved = true; passImproved = true;
                break;
              }
            }
            if (improved) break;
          }
          if (improved) continue;

          // 2c. Remove a non-must visit (helpful for ratio / Dinkelbach)
          if (obj === 'ratio' || obj === 'dinkelbach') {
            for (let i = 0; i < seq.length; i++) {
              if (seq[i].kind !== 'visit' || mustSet.has(seq[i].at)) continue;
              const cand = seq.slice(0, i).concat(seq.slice(i + 1));
              const ev = evaluateSeq(cand, modeFilter);
              if (!ev) continue;
              const sc = scoreOutcome(ev, obj, lambda);
              if (sc > curScore + EPS) {
                visited.delete(seq[i].at);
                seq = cand; curEv = ev; curScore = sc; improved = true; passImproved = true;
                break;
              }
            }
            if (improved) continue;
          }

          // 2d. Swap a visited non-must spot with an unvisited spot
          for (let i = 0; i < seq.length; i++) {
            if (seq[i].kind !== 'visit' || mustSet.has(seq[i].at)) continue;
            const oldAt = seq[i].at;
            for (let j = 0; j < N; j++) {
              if (visited.has(j)) continue;
              const cand = seq.slice();
              cand[i] = { at: j, kind: 'visit', mealIdx: -1 };
              const ev = evaluateSeq(cand, modeFilter);
              if (!ev) continue;
              const sc = scoreOutcome(ev, obj, lambda);
              if (sc > curScore + EPS) {
                visited.delete(oldAt);
                visited.add(j);
                seq = cand; curEv = ev; curScore = sc; improved = true; passImproved = true;
                break;
              }
            }
            if (improved) break;
          }
        }
        if (!passImproved) break;
      }

      return { seq, ev: curEv, score: curScore };
    }

    // 1. Build base seeds
    const allSeeds = buildBaseSequences('all');
    const freeSeeds = buildBaseSequences('free');

    // 2. Optimize "most" (maximize count) and collect strong full routes as extra seeds
    const mostSeqs = [];
    for (const seed of allSeeds.slice(0, 4)) {
      const res = optimizeFrom(seed, 'most', 0, 'all');
      if (res.ev) mostSeqs.push(res.seq);
    }

    // 3. Optimize "paid" via Dinkelbach's fractional programming
    let lambda = answer.paid ? (answer.paid.value / answer.paid.cost) : 0;
    const paidSeeds = allSeeds.slice(0, 6).concat(mostSeqs.slice(0, 2));
    for (let dIter = 0; dIter < 5; dIter++) {
      let improvedRatio = false;
      for (const seed of paidSeeds) {
        const res = optimizeFrom(seed, 'dinkelbach', lambda, 'all');
        if (res.ev && res.ev.paid) {
          const r = res.ev.paid.value / res.ev.paid.cost;
          if (r > lambda + EPS) {
            lambda = r;
            improvedRatio = true;
          }
        }
      }
      if (!improvedRatio) break;
    }

    // Also run direct ratio optimization from top seeds to catch sharp low-cost optima
    for (const seed of paidSeeds.slice(0, 6)) {
      optimizeFrom(seed, 'ratio', 0, 'all');
    }

    // 4. Optimize "free" strictly on zero-cost legs
    for (const seed of freeSeeds.slice(0, 3)) {
      optimizeFrom(seed, 'free', 0, 'free');
    }

    return {
      paid: buildItinerary(ctx, pcfg, answer.paid),
      free: buildItinerary(ctx, pcfg, answer.free),
      most: buildItinerary(ctx, pcfg, answer.most)
    };
  }

  function solve(city, cfg) {
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const ctx = prepare(city);
    const pcfg = normalizeConfig(ctx, cfg);

    let algorithm;
    if (pcfg.solverPref === 'exact') algorithm = 'exact';
    else if (pcfg.solverPref === 'heuristic') algorithm = 'heuristic';
    else algorithm = ctx.N <= pcfg.exactLimit ? 'exact' : 'heuristic';

    const res = algorithm === 'exact' ? solveExact(ctx, pcfg) : solveHeuristic(ctx, pcfg);
    const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();

    return {
      ...res,
      meta: {
        algorithm,
        n: ctx.N,
        exactLimit: pcfg.exactLimit,
        ms: Math.round((t1 - t0) * 100) / 100
      }
    };
  }

  return { solve, prepare, toMin, DEFAULT_EXACT_LIMIT };
})();

if (typeof module !== 'undefined') module.exports = Planner;
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  self.onmessage = e => {
    const { city, cfg } = e.data;
    self.postMessage(Planner.solve(city, cfg));
  };
}
