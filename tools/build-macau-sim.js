'use strict';
// Builds cities/macau-sim.json: the original 10-spot simulated Macau scenario, moved out of the code.
// Usage: node tools/build-macau-sim.js
const fs = require('fs');
const path = require('path');
const { SIM_MODES, simulatedLegs } = require('./sim-network');

const H = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
// Same table as the original planner.js:
//   x    y    tags                         stay open close rail  shuttle  zh / en
const table = [
  [215, 131, ['culture'], 55, 540, 1080, false, null, '历史遗迹', 'Historic Ruins'],
  [370, 192, ['shopping', 'life'], 50, 540, 1290, false, null, '老城商街', 'Old Town Street'],
  [157, 280, ['culture', 'life'], 60, 480, 1200, false, null, '葡式街区', 'Portuguese Quarter'],
  [318, 361, ['fun', 'shopping'], 70, 600, 1290, true, 'PEN', '观光塔', 'Observation Tower'],
  [440, 300, ['culture', 'fun'], 55, 600, 1170, true, null, '海滨展馆', 'Waterfront Gallery'],
  [626, 172, ['culture', 'life'], 55, 540, 1230, false, null, '花园村落', 'Garden Village'],
  [790, 119, ['shopping', 'life', 'culture'], 70, 600, 1260, false, null, '市集街区', 'Market Quarter'],
  [865, 251, ['shopping', 'fun'], 60, 600, 1320, true, 'HQ', '综合商城', 'Resort Mall'],
  [676, 292, ['fun'], 65, 600, 1320, true, null, '主题乐园', 'Theme Park'],
  [788, 387, ['life', 'fun'], 50, 600, 1260, false, null, '滨水餐区', 'Waterfront Dining']
];

const places = table.map(([x, y, tags, stay, open, close, rail, shuttle, zh, en], i) => ({
  id: String.fromCharCode(65 + i),
  name: { zh, en },
  area: i < 5 ? 'peninsula' : 'taipa',
  tags, stay, open: H(open), close: H(close),
  meal: tags.includes('life'),
  rail, shuttle, x, y
}));
const terminals = [
  { id: 'PEN', name: { zh: '半岛口岸', en: 'Peninsula Border' }, area: 'peninsula', rail: false, shuttle: null, x: 91, y: 157 },
  { id: 'HQ', name: { zh: '横琴口岸', en: 'Hengqin Border' }, area: 'taipa', rail: true, shuttle: null, x: 605, y: 425 }
];

const city = {
  schema: 1,
  id: 'macau-sim',
  name: { zh: '澳门（模拟数据）', en: 'Macau (simulated)' },
  simulated: true,
  currency: 'MOP',
  labels: { start: { zh: '进入口岸', en: 'Entry' }, end: { zh: '离开口岸', en: 'Exit' } },
  tags: [
    { id: 'culture', name: { zh: '人文', en: 'Culture' }, icon: 'culture' },
    { id: 'shopping', name: { zh: '商业', en: 'Shopping' }, icon: 'bag' },
    { id: 'life', name: { zh: '生活', en: 'Local life' }, icon: 'cup' },
    { id: 'fun', name: { zh: '娱乐', en: 'Fun' }, icon: 'game' }
  ],
  areas: [
    { id: 'peninsula', name: { zh: '澳门半岛', en: 'Macau Peninsula' } },
    { id: 'taipa', name: { zh: '氹仔及路氹', en: 'Taipa & Cotai' } }
  ],
  modes: SIM_MODES,
  meals: [
    { id: 'lunch', name: { zh: '午餐与午休', en: 'Lunch & rest' }, window: ['11:30', '14:00'], duration: 75 },
    { id: 'dinner', name: { zh: '晚餐', en: 'Dinner' }, window: ['17:30', '20:00'], duration: 45 }
  ],
  places: places.map(({ rail, shuttle, ...p }) => p),
  terminals: terminals.map(({ rail, shuttle, ...t }) => t),
  legs: simulatedLegs(places.concat(terminals)),
  defaults: {
    mode: 'advanced', start: 'PEN', end: 'HQ', people: 2, budget: 120,
    from: '09:00', to: '21:00', walk: 120, must: ['A', 'I'], weights: [80, 40, 60, 70]
  },
  map: { type: 'illustration', bend: 0.13, crossAreaBend: 0.04, bends: { 'F>I': -0.21, 'H>HQ': -0.79, 'HQ>H': 0.79 } },
  notes: {
    disclaimer: {
      zh: '景点、路网、班次与费用均为模拟数据。仅计算全团交通费，不含门票和餐饮。',
      en: 'Spots, network, schedules and fares are simulated. Only group transport cost is counted.'
    },
    rules: {
      zh: '<h3>出行规则</h3><p>半岛口岸合并青茂与拱北。进阶版在生活类景点安排午餐和午休（11:30–14:00 内连续 75 分钟）以及晚餐（17:30–20:00 内 45 分钟）。可调整出发和最晚抵达时间。</p><h3>模拟交通</h3><p>步行免费，单段限 30 分钟。公交每人 6 澳门元，模拟一次换乘不加价。轻轨限部分点，每人 6–12 元。打车每车按 4 人估算，首 1.6 公里 21 元，其后每 220 米加 2 元，不足向上取整。发财车限半岛口岸与 D、横琴口岸与 H 双向往返，免费且已计候车时间。分段费用为全团合计。</p><p>本数据采用抽象位置和预设时长，未接入实际地图、实时票价或班次。</p>',
      en: '<h3>Rules</h3><p>Lunch and rest (75 min within 11:30–14:00) and dinner (45 min within 17:30–20:00) are held at local-life spots in the advanced mode.</p><h3>Simulated transport</h3><p>Walking is free and limited to 30 min per leg. Bus MOP 6 per person. Light rail MOP 6–12 per person at some stops. Taxi: 4 people per car, MOP 21 for the first 1.6 km plus MOP 2 per 220 m. Free shuttles run between the Peninsula border and D, and between Hengqin and H.</p>'
    }
  }
};

const out = path.join(__dirname, '..', 'cities', 'macau-sim.json');
fs.writeFileSync(out, JSON.stringify(city, null, 1) + '\n');
console.log('wrote', out, '-', city.places.length, 'places,', city.legs.length, 'legs');
