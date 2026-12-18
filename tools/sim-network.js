'use strict';
// Simulated transport network shared by the Macau demo dataset and the synthetic test cities.
// It reproduces the original planner formulas exactly, but emits fares instead of group costs,
// so the solver can price any group size. Output rows follow the city JSON "legs" format:
//   [from, to, mode, minutes, walkMinutes, fare, per, transfers]
// per = "person" (fare x people), "vehicle" (fare x ceil(people / capacity)) or "free".

const SIM_MODES = [
  { id: 'walk', name: { zh: '步行', en: 'Walk' }, icon: 'walk' },
  { id: 'bus', name: { zh: '公交', en: 'Bus' }, icon: 'bus' },
  { id: 'rail', name: { zh: '轻轨', en: 'Light rail' }, icon: 'rail' },
  { id: 'taxi', name: { zh: '打车', en: 'Taxi' }, icon: 'taxi', capacity: 4 },
  { id: 'shuttle', name: { zh: '发财车', en: 'Free shuttle' }, icon: 'bus' }
];

// points: [{id, x, y, area, rail, shuttle}] where shuttle is the id of the partner point (or null).
function simulatedLegs(points) {
  const rows = [];
  for (const s of points) {
    for (const d of points) {
      if (s === d) continue;
      const cross = s.area !== d.area;
      const km = Math.hypot(s.x - d.x, s.y - d.y) * 0.0083 + (cross ? 1.5 : 0);
      const ceil5 = v => 5 * Math.ceil(v / 5), walk = ceil5(km * 60 / 4.5);
      if (!cross && walk <= 30) rows.push([s.id, d.id, 'walk', walk, walk, 0, 'free', 0]);
      if (km > 1.1) {
        const transfer = (cross && km > 5.6) || (!cross && km > 2.75);
        rows.push([s.id, d.id, 'bus', ceil5(10 + km * 3 + (transfer ? 15 : 0)), transfer ? 10 : 5, 6, 'person', transfer ? 1 : 0]);
        if (s.rail && d.rail) rows.push([s.id, d.id, 'rail', ceil5(7 + km * 1.9), 5, km < 2 ? 6 : km < 4 ? 8 : 12, 'person', 0]);
        rows.push([s.id, d.id, 'taxi', ceil5(4 + km * 2.4), 0, 21 + 2 * Math.ceil(Math.max(0, km * 1000 - 1600) / 220), 'vehicle', 0]);
      }
      if (s.shuttle === d.id || d.shuttle === s.id) rows.push([s.id, d.id, 'shuttle', ceil5(22 + km * 3), 5, 0, 'free', 0]);
    }
  }
  return rows;
}

module.exports = { SIM_MODES, simulatedLegs };
