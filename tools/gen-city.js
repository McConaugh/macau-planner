'use strict';
// Generates a synthetic city with n spots on the simulated network, for scaling tests and demos.
// Usage: node tools/gen-city.js <n> [seed] [outfile]
// Also usable as a module: require('./gen-city').generate(n, seed)
const fs = require('fs');
const path = require('path');
const { SIM_MODES, simulatedLegs } = require('./sim-network');

function mulberry32(a) {
  return () => {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
const H = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
const codeOf = i => i < 26 ? String.fromCharCode(65 + i) : String.fromCharCode(64 + Math.floor(i / 26)) + String.fromCharCode(65 + i % 26);
const TAGS = ['culture', 'shopping', 'life', 'fun'];

function generate(n, seed = 1) {
  const rnd = mulberry32(seed * 9973 + n);
  const pick = (lo, hi, step = 1) => lo + step * Math.floor(rnd() * ((hi - lo) / step + 1));
  const pts = [];
  // Spread spots over the 1000 x 510 map, keeping a minimum spacing that shrinks as n grows.
  let gap = Math.max(28, Math.min(70, 300 / Math.sqrt(n)));
  while (pts.length < n) {
    let tries = 0, x, y;
    do { x = pick(70, 930); y = pick(40, 470); tries++; }
    while (tries < 400 && pts.some(p => Math.hypot(p.x - x, p.y - y) < gap));
    if (tries >= 400) { gap *= 0.9; continue; }
    pts.push({ x, y });
  }
  const places = pts.map(({ x, y }, i) => {
    const k = rnd() < 0.55 ? 1 : rnd() < 0.75 ? 2 : 3;
    const tags = [...TAGS].sort(() => rnd() - 0.5).slice(0, k);
    const open = pick(480, 600, 30), close = pick(1020, 1320, 30);
    return {
      id: codeOf(i), name: { zh: '景点 ' + codeOf(i), en: 'Spot ' + codeOf(i) },
      area: x < 500 ? 'west' : 'east', tags, stay: pick(40, 90, 5), open: H(open), close: H(close),
      meal: tags.includes('life'), rail: rnd() < 0.3, shuttle: null, x, y
    };
  });
  const terminals = [
    { id: 'W', name: { zh: '西站', en: 'West Station' }, area: 'west', rail: true, shuttle: null, x: 60, y: 255 },
    { id: 'E', name: { zh: '东站', en: 'East Station' }, area: 'east', rail: true, shuttle: null, x: 940, y: 255 }
  ];
  // One free shuttle from each station to its nearest spot, like the casino shuttles in Macau.
  for (const t of terminals) {
    const near = places.filter(p => p.area === t.area).sort((a, b) => Math.hypot(a.x - t.x, a.y - t.y) - Math.hypot(b.x - t.x, b.y - t.y))[0];
    if (near) near.shuttle = t.id;
  }
  const must = places.slice(0, 2).map(p => p.id);
  return {
    schema: 1,
    id: 'synthetic-' + n + (seed === 1 ? '' : '-s' + seed),
    name: { zh: '虚拟城市（' + n + ' 个景点）', en: 'Synthetic city (' + n + ' spots)' },
    simulated: true,
    currency: 'MOP',
    labels: { start: { zh: '出发车站', en: 'Start' }, end: { zh: '结束车站', en: 'End' } },
    tags: [
      { id: 'culture', name: { zh: '人文', en: 'Culture' }, icon: 'culture' },
      { id: 'shopping', name: { zh: '商业', en: 'Shopping' }, icon: 'bag' },
      { id: 'life', name: { zh: '生活', en: 'Local life' }, icon: 'cup' },
      { id: 'fun', name: { zh: '娱乐', en: 'Fun' }, icon: 'game' }
    ],
    areas: [{ id: 'west', name: { zh: '西区', en: 'West' } }, { id: 'east', name: { zh: '东区', en: 'East' } }],
    modes: SIM_MODES,
    meals: [
      { id: 'lunch', name: { zh: '午餐与午休', en: 'Lunch & rest' }, window: ['11:30', '14:00'], duration: 75 },
      { id: 'dinner', name: { zh: '晚餐', en: 'Dinner' }, window: ['17:30', '20:00'], duration: 45 }
    ],
    places: places.map(({ rail, shuttle, ...p }) => p),
    terminals: terminals.map(({ rail, shuttle, ...t }) => t),
    legs: simulatedLegs(places.concat(terminals)),
    defaults: {
      mode: 'advanced', start: 'W', end: 'E', people: 2, budget: 120,
      from: '09:00', to: '21:00', walk: 120, must, weights: [80, 40, 60, 70]
    },
    map: { type: 'plain', bend: 0.13, crossAreaBend: 0.04 },
    notes: {
      disclaimer: {
        zh: '随机生成的虚拟城市，用于测试求解器在大规模景点下的表现。交通规则与澳门模拟数据相同。',
        en: 'A randomly generated city for testing the solver at scale. Transport rules match the simulated Macau data.'
      },
      rules: {
        zh: '<h3>虚拟城市</h3><p>景点位置、标签、开放时间和游览时长随机生成，交通规则（步行、公交、轻轨、打车、免费接驳）与澳门模拟数据相同。用于演示景点数量较多时自动切换为启发式算法。</p>',
        en: '<h3>Synthetic city</h3><p>Spot positions, tags, hours and durations are random; transport rules match the simulated Macau data. Used to show the automatic switch to the heuristic solver.</p>'
      }
    }
  };
}

if (require.main === module) {
  const n = +process.argv[2] || 30, seed = +process.argv[3] || 1;
  const city = generate(n, seed);
  const out = process.argv[4] || path.join(__dirname, '..', 'cities', city.id + '.json');
  fs.writeFileSync(out, JSON.stringify(city, null, 1) + '\n');
  console.log('wrote', out, '-', n, 'places,', city.legs.length, 'legs');
}
module.exports = { generate, mulberry32 };
