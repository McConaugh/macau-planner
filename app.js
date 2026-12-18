'use strict';
const $ = id => document.getElementById(id);
const ic = k => '<svg class="ic" aria-hidden="true"><use href="#ic-' + k + '"/></svg>';
const time = n => String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0');
const minutes = s => s.split(':').reduce((a, n) => 60 * a + Number(n), 0);

const lang = 'zh';
const L = v => (v && typeof v === 'object') ? (v[lang] || v.zh || v.en || '') : (v ?? '');

let manifest = null, city = null, ctx = null;
let mode = 'advanced', must = new Set(), cfg = null, result = null, kind = 'paid';
let generation = 0, worker = null, timer, toastTimer, first = true;

const isAdv = () => mode === 'advanced';
const tagNames = p => (p.tagIdx || []).map(ti => L(city.tags[ti]?.name)).join(' · ');
const pointByIdx = i => ctx.points[i];
const pointLabel = i => {
  const p = ctx.points[i];
  return i < ctx.N ? p.id : L(p.name);
};

function flash(msg) {
  $('toast').textContent = msg;
  $('toast').classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('on'), 2400);
}

function renderCityUI(c) {
  city = c;
  ctx = Planner.prepare(c);
  const d = c.defaults || {};

  // Labels & currency & disclaimer
  $('enterLabel').textContent = L(c.labels?.start) || '起点';
  $('exitLabel').textContent = L(c.labels?.end) || '终点';
  $('currency').textContent = c.currency || 'MOP';
  $('disclaimer').textContent = L(c.notes?.disclaimer) || '仅计算全团交通费，不含门票和餐饮。';
  $('maptitleText').textContent = L(c.name) + ' · 路线示意图';

  // Terminals dropdowns
  const termOpts = c.terminals.map(t => '<option value="' + t.id + '">' + L(t.name) + '</option>').join('');
  $('enter').innerHTML = termOpts;
  $('exit').innerHTML = termOpts;
  $('enter').value = d.start || c.terminals[0]?.id || '';
  $('exit').value = d.end || c.terminals[c.terminals.length - 1]?.id || '';

  // Inputs defaults
  mode = d.mode || 'advanced';
  $('people').value = d.people ?? 2;
  $('budget').value = d.budget ?? 120;
  $('from').value = d.from || '09:00';
  $('to').value = d.to || '21:00';
  $('walk').value = d.walk ?? 120;
  must = new Set(d.must || []);

  // Must-visit buttons
  $('choices').classList.toggle('dense', ctx.N > 15);
  $('choices').innerHTML = ctx.places.map(p =>
    '<button type="button" title="' + p.id + ' · ' + L(p.name) + '｜' + tagNames(p) +
    '" aria-label="' + p.id + ' ' + L(p.name) + ' ' + tagNames(p) +
    '" data-pick="' + p.id + '">' + p.id + ic('check') + '</button>'
  ).join('');

  // Tag preference sliders
  const defW = d.weights || [];
  $('sliders').innerHTML = c.tags.map((tag, i) =>
    '<label class="weight c' + (i % 4) + '">' + ic(tag.icon || 'culture') +
    '<span>' + L(tag.name) + '</span>' +
    '<input type="range" min="0" max="100" step="1" value="' + (defW[i] ?? 50) + '" id="w' + i + '">' +
    '<output id="o' + i + '" for="w' + i + '"></output></label>'
  ).join('');

  // Map background: Macau illustration vs auto-generated schematic canvas
  const isIllus = c.map?.type === 'illustration';
  $('bg-illustration').hidden = !isIllus;
  $('bg-plain').hidden = isIllus;
  if (!isIllus) renderPlainBg(c);

  zoom(1);
  first = true;
}

function renderPlainBg(c) {
  // Subtle grid + area bands for arbitrary cities
  let svg = '<rect width="1000" height="510" fill="#f3f7f6"/>';
  for (let x = 100; x < 1000; x += 100) svg += '<line x1="' + x + '" y1="0" x2="' + x + '" y2="510" stroke="#e2ecea" stroke-width="1"/>';
  for (let y = 85; y < 510; y += 85) svg += '<line x1="0" y1="' + y + '" x2="1000" y2="' + y + '" stroke="#e2ecea" stroke-width="1"/>';
  if ((c.areas || []).length >= 2) {
    // Group places by area and draw subtle area labels at centroids
    svg += '<line x1="500" y1="20" x2="500" y2="490" stroke="#cde0dc" stroke-width="2" stroke-dasharray="8 6"/>';
    c.areas.forEach(ar => {
      const pts = ctx.places.filter(p => p.area === ar.id);
      if (!pts.length) return;
      const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
      const cy = Math.min(485, Math.max(36, pts.reduce((s, p) => s + p.y, 0) / pts.length));
      svg += '<text x="' + Math.round(cx) + '" y="' + Math.round(cy) + '" text-anchor="middle" font-size="22" font-weight="650" fill="#8ca9a5" opacity=".45" letter-spacing="4">' + L(ar.name) + '</text>';
    });
  }
  $('bg-plain').innerHTML = svg;
}

function sync() {
  if (!city) return;
  for (let j = 0; j < city.tags.length; j++) {
    const w = $('w' + j);
    if (!w) continue;
    w.style.setProperty('--fill', w.value + '%');
    $('o' + j).textContent = w.value;
  }
  $('basic').setAttribute('aria-pressed', !isAdv());
  $('advanced').setAttribute('aria-pressed', isAdv());
  $('prefhint').textContent = isAdv() ? '权重越高越优先' : '仅用于同分排序';
  $('mcount').textContent = '已选 ' + must.size + ' / ' + ctx.N;
  $('clear').disabled = !must.size;
  document.querySelectorAll('[data-pick]').forEach(b => b.setAttribute('aria-pressed', must.has(b.dataset.pick)));
  $('duration').textContent = ($('from').value || '--:--') + ' – ' + ($('to').value || '--:--');
  $('timing').querySelector('summary span').textContent = isAdv() ? '时间与步行' : '出行时间';
  $('walkLabel').hidden = !isAdv();
  $('walk').disabled = !isAdv();
  if (isAdv() && city.meals?.length) {
    $('timingnote').textContent = city.meals.map(m => L(m.name) + ' ' + m.duration + ' 分钟（' + m.window[0] + '–' + m.window[1] + '）').join('，') + '，均安排在可餐休景点。';
  } else {
    $('timingnote').textContent = '基础版只安排游览和交通，不安排餐休，不限制累计步行时间。';
  }
  $('less').disabled = +$('people').value <= 1;
  $('more').disabled = +$('people').value >= 50;
}

function read() {
  if (!city) return null;
  const a = {
    mode,
    start: $('enter').value,
    end: $('exit').value,
    people: +$('people').value,
    budget: +$('budget').value,
    must: [...must],
    weights: city.tags.map((_, i) => +$('w' + i).value),
    from: minutes($('from').value),
    to: minutes($('to').value),
    walk: isAdv() ? +$('walk').value : 1440
  };
  const cur = city.currency || 'MOP';
  const err = !$('people').validity.valid ? '人数请填写 1 至 50 的整数。'
    : !$('budget').validity.valid ? '全团预算应在 0 到 999999 ' + cur + ' 之间，最多两位小数。'
    : !$('from').value || !$('to').value || a.from >= a.to ? '请在同一天内安排出发时间和较晚的抵达时间。'
    : !$('walk').validity.valid ? '步行上限请填写 0 至 1440 之间的整数分钟。' : '';
  $('invalid').textContent = err;
  $('invalid').hidden = !err;
  return err ? null : a;
}

function schedule(delay = 165, manual = false) {
  if (!city) return;
  sync();
  clearTimeout(timer);
  if (worker) { worker.terminate(); worker = null; }
  const id = ++generation, newcfg = read();
  $('export').disabled = true;
  $('result').classList.remove('updating');
  if (!newcfg) {
    $('plan').querySelector('span').textContent = '生成行程';
    $('summary').setAttribute('aria-busy', 'false');
    result = null; cfg = null; draw(null);
    $('summary').innerHTML = '<div class="busy">请先修正行程设置中的输入。</div>';
    return;
  }
  cfg = newcfg; result = null;
  $('result').classList.add('updating');
  $('plan').querySelector('span').textContent = '正在计算…';
  $('summary').setAttribute('aria-busy', 'true');
  if (first) { draw(null); first = false; }
  timer = setTimeout(() => {
    let done = false;
    function receive(data) {
      if (id !== generation || done) return;
      done = true;
      if (worker) { worker.terminate(); worker = null; }
      result = data;
      kind = data.paid ? 'paid' : data.free ? 'free' : 'most';
      $('result').classList.remove('updating');
      $('plan').querySelector('span').textContent = '生成行程';
      $('summary').setAttribute('aria-busy', 'false');
      show();
      if (manual) {
        if (matchMedia('(max-width:900px)').matches) $('result').scrollIntoView({ behavior: 'smooth', block: 'start' });
        else flash(data.most ? '已根据当前条件生成行程' : '当前条件下没有可行路线');
      }
    }
    function local() {
      if (id !== generation || done) return;
      try { receive(Planner.solve(city, newcfg)); }
      catch (e) {
        $('summary').innerHTML = '<div class="busy">计算未完成，请重置行程设置后重试。</div>';
        $('result').classList.remove('updating');
        $('plan').querySelector('span').textContent = '重新生成';
        console.error(e);
      }
    }
    try {
      if (!window.Worker || location.protocol === 'file:') { local(); return; }
      worker = new Worker('planner.js');
      worker.onmessage = e => receive(e.data);
      worker.onerror = e => { e.preventDefault(); local(); };
      worker.postMessage({ city, cfg: newcfg });
    } catch { local(); }
  }, delay);
}

function toggle(spotId) {
  if (must.has(spotId)) must.delete(spotId);
  else must.add(spotId);
  schedule(40);
}

$('form').addEventListener('submit', e => { e.preventDefault(); schedule(0, true); });
$('form').addEventListener('input', e => { if (e.target.id !== 'city') schedule(); });
$('city').addEventListener('change', e => loadCity(e.target.value));
$('choices').onclick = e => { const b = e.target.closest('[data-pick]'); if (b) toggle(b.dataset.pick); };
['basic', 'advanced'].forEach(k => $(k).onclick = () => { if (mode !== k) { mode = k; schedule(0); } });
$('more').onclick = () => { $('people').value = Math.min(50, Math.max(1, Math.floor(+$('people').value) + 1)); schedule(50); };
$('less').onclick = () => { $('people').value = Math.max(1, Math.min(50, Math.ceil(+$('people').value) - 1)); schedule(50); };
$('swap').onclick = () => { const prev = $('enter').value; $('enter').value = $('exit').value; $('exit').value = prev; schedule(0); };
$('reset').onclick = () => { if (!city) return; renderCityUI(city); $('timing').open = false; schedule(0); flash('已恢复默认设置'); };
$('clear').onclick = () => { must.clear(); schedule(0); };

function draw(route) {
  if (!city || !ctx) return;
  let parts = '', markup = '', used = new Set(), onlyMeal = new Set();
  const bendCfg = city.map || {};
  if (route) {
    for (const e of route.events) {
      if (e.kind === 'visit') used.add(e.at);
      if (e.kind !== 'visit' && e.kind !== 'ride' && e.kind !== 'wait') onlyMeal.add(e.at);
      if (e.kind !== 'ride') continue;
      const a = pointByIdx(e.origin), b = pointByIdx(e.at), dx = b.x - a.x, dy = b.y - a.y;
      const pairKey = a.id + '>' + b.id;
      let bend = bendCfg.bends?.[pairKey] ?? (a.area !== b.area ? (bendCfg.crossAreaBend ?? 0.04) : (bendCfg.bend ?? 0.13));
      const x = (a.x + b.x) / 2 - dy * bend, y = (a.y + b.y) / 2 + dx * bend;
      const mx = (a.x + 2 * x + b.x) / 4, my = (a.y + 2 * y + b.y) / 4;
      const line = 'M' + a.x + ' ' + a.y + ' Q' + x + ' ' + y + ' ' + b.x + ' ' + b.y;
      const isWalk = e.modeId === 'walk';
      parts += '<g class="tripline"><path d="' + line + '" stroke="white" stroke-width="10"/><path d="' + line + '" stroke="#07887b" stroke-width="5.4" ' + (isWalk ? 'stroke-dasharray="7 7"' : '') + '/><path d="M-6-5L1 0l-7 5" transform="translate(' + mx + ' ' + my + ') rotate(' + Math.atan2(dy, dx) * 180 / Math.PI + ')" stroke="#fff" stroke-width="6"/><path d="M-6-5L1 0l-7 5" transform="translate(' + mx + ' ' + my + ') rotate(' + Math.atan2(dy, dx) * 180 / Math.PI + ')" stroke="#087f73" stroke-width="3.8"/></g>';
    }
  }
  $('lines').innerHTML = parts;
  const compact = ctx.N > 15;
  const rPlate = compact ? 15 : 20, rHit = compact ? 22 : 27, tyText = compact ? 5.5 : 7;
  ctx.places.forEach(p => {
    const sel = must.has(p.id), hit = used.has(p.idx) || onlyMeal.has(p.idx), lab = sel ? '必去' : hit ? '已规划' : '可选';
    markup += '<g class="pin ' + (compact ? 'compact ' : '') + (sel ? 'req' : hit ? 'hit' : '') + '" transform="translate(' + p.x + ' ' + p.y + ')" data-spot="' + p.idx + '" role="button" tabindex="0" aria-label="查看' + p.id + ' ' + L(p.name) + '，' + lab + '"><title>' + p.id + ' · ' + L(p.name) + ' / ' + tagNames(p) + '</title><circle r="' + rHit + '" fill="transparent"/><circle class="plate" r="' + rPlate + '"/><text y="' + tyText + '">' + p.id + '</text></g>';
  });
  ctx.terminals.forEach(t => {
    const a = $('enter').value === t.id, b = $('exit').value === t.id;
    const cap = a && b ? '起终' : a ? '起' : b ? '终' : '';
    const title = L(t.name);
    const baseW = Math.max(82, title.length * 22 + 24);
    const badgeW = cap.length === 2 ? 44 : cap ? 32 : 0;
    const w = baseW + badgeW;
    const badge = cap ? '<rect x="' + (-w / 2 + 5) + '" y="-15" rx="7" width="' + (badgeW - 4) + '" height="30" fill="' + (a ? '#098e80' : '#f27b47') + '"/><text x="' + (-w / 2 + 5 + (badgeW - 4) / 2) + '" y="6" font-size="16">' + cap + '</text>' : '';
    markup += '<g transform="translate(' + t.x + ' ' + t.y + ')" class="port"><rect x="' + (-w / 2) + '" y="-20" width="' + w + '" height="40" rx="11" fill="' + (cap ? '#173e4b' : '#667b82') + '"/>' + badge + '<text x="' + (badgeW / 2) + '" y="6.5" font-size="18">' + title + '</text></g>';
  });
  $('marks').innerHTML = markup;
}

let scale = 1, tx = 0, ty = 0, drag;
function zoom(z) {
  scale = Math.max(1, Math.min(z, 2.8));
  const rect = $('map').getBoundingClientRect();
  tx = Math.min((scale - 1) * rect.width / 2, Math.max(-(scale - 1) * rect.width / 2, tx));
  ty = Math.min((scale - 1) * rect.height / 2, Math.max(-(scale - 1) * rect.height / 2, ty));
  if (scale === 1) tx = ty = 0;
  $('mapinner').style.transform = 'translate(' + tx + 'px,' + ty + 'px) scale(' + scale + ')';
  $('map').classList.toggle('zooming', scale > 1);
  document.querySelector('[data-zoom=in]').disabled = scale >= 2.8;
  document.querySelector('[data-zoom=out]').disabled = scale <= 1;
}
document.querySelectorAll('[data-zoom]').forEach(b => b.onclick = () => zoom(b.dataset.zoom === 'fit' ? 1 : scale + (b.dataset.zoom === 'in' ? 0.45 : -0.45)));
$('mapinner').onpointerdown = e => { if (scale === 1 || e.target.closest('.pin')) return; drag = { x: e.clientX - tx, y: e.clientY - ty }; $('mapinner').setPointerCapture(e.pointerId); };
$('mapinner').onpointermove = e => { if (!drag) return; tx = e.clientX - drag.x; ty = e.clientY - drag.y; zoom(scale); };
$('mapinner').onlostpointercapture = () => drag = null;
window.addEventListener('resize', () => zoom(scale));
$('marks').onclick = e => { const p = e.target.closest('[data-spot]'); if (p) openPlace(+p.dataset.spot); };
$('marks').onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.target.closest('[data-spot]')?.dispatchEvent(new MouseEvent('click', { bubbles: true })); } };

function desc(e) {
  if (e.kind === 'ride') {
    const m = city.modes[e.mode];
    return (m ? L(m.name) : e.modeId) + (e.transfer ? '（换乘 ' + (e.transfers || 1) + ' 次）' : '') + ' · ' + (e.end - e.start) + ' 分钟';
  }
  if (e.kind === 'wait') return '等候';
  if (e.kind === 'visit') return '游览 ' + pointLabel(e.at);
  const meal = city.meals?.[e.mealIdx];
  return meal ? L(meal.name) : e.kind;
}

function timeline(r) {
  const startIdx = ctx.idToIdx.get(cfg.start), endIdx = ctx.idToIdx.get(cfg.end);
  const cur = city.currency || 'MOP';
  let list = '<div class="event terminal"><time>' + time(cfg.from) + '</time><b>起</b><strong>' + pointLabel(startIdx) + '</strong><small>出发</small></div>';
  for (const e of r.events) {
    const p = pointByIdx(e.at);
    if (e.kind === 'ride') {
      const mIcon = city.modes[e.mode]?.icon || 'bus';
      list += '<div class="leg"><span>' + ic(mIcon) + desc(e) + '</span><small>' + (e.cost ? e.cost + ' ' + cur : '免费') + '</small></div>';
    } else if (e.kind === 'visit') {
      list += '<div class="event stop"><time>' + time(e.start) + '</time><b class="' + (must.has(p.id) ? 'req' : '') + '">' + p.id + '</b><div><strong>' + L(p.name) + '</strong><small>' + tagNames(p) + '</small></div><span>' + p.stay + ' 分钟</span></div>';
    } else {
      list += '<div class="event meal"><time>' + time(e.start) + '</time><b>' + ic(e.kind === 'wait' ? 'clock' : 'cup') + '</b><div>' + p.id + ' · ' + desc(e) + '</div><span>' + (e.end - e.start) + ' 分钟</span></div>';
    }
  }
  return list + '<div class="event terminal"><time>' + time(r.arrive) + '</time><b>终</b><strong>' + pointLabel(endIdx) + '</strong><small>抵达</small></div>';
}

function show() {
  const r = result[kind];
  draw(r);
  $('export').disabled = !r;
  const meta = result.meta || {};
  const badge = meta.algorithm === 'heuristic'
    ? '<span class="solverbadge heur" title="景点超过 ' + (meta.exactLimit || 15) + ' 个，自动启用 Dinkelbach + 局部搜索启发式">启发式近似解 · ' + meta.ms + ' ms</span>'
    : '<span class="solverbadge" title="景点不超过 ' + (meta.exactLimit || 15) + ' 个，使用状压动态规划求全局最优">精确最优解 · ' + meta.ms + ' ms</span>';

  if (!r) {
    let why = '可尝试减少必去景点、增加交通预算或延长行程。';
    const mealDur = isAdv() ? (city.meals || []).reduce((s, m) => s + m.duration, 0) : 0;
    const mustIdx = cfg.must.map(id => ctx.idToIdx.get(id)).filter(i => i !== undefined);
    if (isAdv() && city.meals?.length && (cfg.from > ctx.meals[0].close - ctx.meals[0].dur || cfg.to < ctx.meals[ctx.meals.length - 1].open + ctx.meals[ctx.meals.length - 1].dur)) {
      why = '进阶版需在餐休窗口内完成用餐安排，请调整出发或抵达时间。';
    } else if (mustIdx.some(i => Math.max(ctx.places[i].openMin, cfg.from) + ctx.places[i].stay > Math.min(cfg.to, ctx.places[i].closeMin))) {
      why = '有必去景点的开放时段与行程不匹配。请从景点图鉴核对开放时间。';
    } else if (mustIdx.reduce((s, i) => s + ctx.places[i].stay, 0) + mealDur > cfg.to - cfg.from) {
      why = '仅游览和餐休时长就已超出可用时间，请减少必去景点或延长行程。';
    }
    $('summary').innerHTML = '<div class="empty">' + ic('route') + '<h2>没有满足全部条件的行程</h2><p>' + why + '</p><button class="outlined" id="fix">调整设置</button></div>';
    $('fix').onclick = () => $('form').scrollIntoView({ behavior: 'smooth' });
    return;
  }

  const cur = city.currency || 'MOP';
  const switches = [['paid', isAdv() ? '偏好优先' : '最高 N/C'], ['most', '景点最多'], ['free', '免费路线']]
    .filter(([k]) => result[k])
    .map(([k, n]) => '<button data-view="' + k + '" aria-pressed="' + (k === kind) + '">' + n + '</button>').join('');
  const stats = [
    ['pin', '游览景点', r.count, '个'],
    ['wallet', '交通总费', r.cost, cur],
    ['clock', '行程时长', Math.floor((r.arrive - cfg.from) / 60) + '<small>时</small>' + String((r.arrive - cfg.from) % 60).padStart(2, '0'), '分'],
    ['chart', 'N/C', r.cost ? (r.count / r.cost).toFixed(3) : '—', '']
  ];
  let note = kind === 'most'
    ? '在当前条件下优先游览更多景点，同数量时先选费用更低的路线。'
    : !r.cost
      ? '全程交通免费，N/C 无定义。此方案按游览景点数排序。'
      : isAdv()
        ? '偏好加权值 / 交通费为 ' + (r.value / r.cost).toFixed(3) + '（进阶版扩展目标，非原题纯 N/C），上方 N/C 按实际景点数量计算。'
        : '按全团交通费计算 N/C，同分时优先景点更多、偏好更高的路线。';
  if (!r.cost && kind === 'most') note += ' 交通免费，N/C 无定义。';

  $('summary').innerHTML =
    '<div class="headline top"><h2>行程方案' + badge + '</h2><div class="tabs">' + switches + '</div></div>' +
    '<div class="metrics">' + stats.map(([i, label, v, u]) => '<div><span>' + ic(i) + label + '</span><b>' + v + (u ? '<small>' + u + '</small>' : '') + '</b></div>').join('') + '</div>' +
    '<div class="statnote">' + ic('info') + '<span>' + note + '</span></div>' +
    '<div class="headline routehead"><h3>详细行程 <small>步行 ' + r.walk + ' 分钟</small></h3><button id="copy" class="subtle">' + ic('copy') + '复制行程</button></div>' +
    '<div class="timeline">' + timeline(r) + '</div>';
  $('copy').onclick = copyTrip;
  document.querySelectorAll('[data-view]').forEach(b => b.onclick = () => { if (!result) return; kind = b.dataset.view; show(); });
}

function dialog(title, body) {
  $('dialogtitle').textContent = title;
  $('content').innerHTML = body;
  if (!$('dialog').open) $('dialog').showModal();
  $('dialog').scrollTop = 0;
}
$('shut').onclick = () => $('dialog').close();
$('dialog').onclick = e => {
  const rect = $('dialog').getBoundingClientRect();
  if (e.target === $('dialog') && (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom)) $('dialog').close();
};

function placeCard(p) {
  return '<div class="place"><b>' + p.id + '</b><div><strong>' + L(p.name) + '</strong><span>' + tagNames(p) + '</span><small>' + time(p.openMin) + '–' + time(p.closeMin) + ' · 游览 ' + p.stay + ' 分钟</small></div><button data-add="' + p.id + '" aria-pressed="' + must.has(p.id) + '">' + (must.has(p.id) ? '已选中' : '+ 必去') + '</button></div>';
}

function openPlace(idx) {
  const p = ctx.places[idx];
  const areaObj = (city.areas || []).find(a => a.id === p.area);
  const modesHere = new Set();
  for (const row of ctx.adj[idx]) for (const e of row) modesHere.add(e.modeId);
  const extras = [
    areaObj ? L(areaObj.name) : '',
    p.meal ? '可安排用餐与休息' : '仅安排游览',
    modesHere.has('rail') ? '有轻轨接驳' : '',
    modesHere.has('shuttle') ? '有免费接驳车' : ''
  ].filter(Boolean).join(' · ');
  dialog('景点 ' + p.id, placeCard(p) + '<p>' + extras + '</p><button class="outlined" id="all">查看全部景点</button>');
  $('all').onclick = catalog;
}

$('content').onclick = e => {
  const b = e.target.closest('[data-add]');
  if (!b) return;
  const spotId = b.dataset.add;
  toggle(spotId);
  b.textContent = must.has(spotId) ? '已选中' : '+ 必去';
  b.setAttribute('aria-pressed', must.has(spotId));
};

function catalog() {
  if (!city) return;
  let body = '<p>当前数据集共 ' + ctx.N + ' 个景点，点击右侧按钮可设为必去。</p>';
  const areas = city.areas || [];
  if (areas.length) {
    for (const ar of areas) {
      const list = ctx.places.filter(p => p.area === ar.id);
      if (list.length) body += '<h3>' + L(ar.name) + '（' + list.length + '）</h3>' + list.map(placeCard).join('');
    }
  } else {
    body += ctx.places.map(placeCard).join('');
  }
  dialog('景点图鉴 · ' + L(city.name), body);
}
$('catalog').onclick = catalog;

const explain = '<h3>偏好权重如何生效</h3><p>每种权重可设为 0–100，系统会除以权重总和。全部为 0 时各类等权。多标签景点取所含标签的平均权重，避免标签多就天然占优。</p><p>基础版在 N/C 相同且景点数相同时优先偏好分高的方案。进阶版把每个景点的价值设为 1 + 2 × 偏好分，以全程价值之和除以全团交通费排序（扩展目标，非原题纯 N/C），并仍单独显示实际 N/C。</p>';
$('explain').onclick = () => dialog('偏好权重', explain);
$('help').onclick = () => dialog('规划说明',
  '<h3>两个版本</h3><p>基础版在预算、开放时间、行程时段和必去点约束下，最大化 N/C（N 为游览的不同景点数量，C 为全团交通费）。进阶版额外考虑偏好加权、累计步行以及餐休约束。</p>' +
  explain +
  '<h3>双档求解算法（支持任意规模）</h3><p>求解器与城市数据完全解耦。当候选景点数 n ≤ ' + Planner.DEFAULT_EXACT_LIMIT + ' 时，使用状态压缩动态规划 + Pareto 前沿剪枝，求取全局精确最优解；当 n > ' + Planner.DEFAULT_EXACT_LIMIT + ' 时，自动切换为 Dinkelbach 分式规划 + 多起点贪心插入 + 局部搜索启发式，在百毫秒内输出高质量近似解。</p>' +
  '<p>若有免费路线（C = 0），则单独选出景点最多的一条，不计算 N/C 比值。</p>' +
  (L(city?.notes?.rules) || '')
);

function textTrip() {
  if (!result || !city) return '';
  const r = result[kind], cur = city.currency || 'MOP';
  const title = { paid: isAdv() ? '偏好优先' : '最高 N/C', most: '景点最多', free: '免费路线' }[kind];
  const startIdx = ctx.idToIdx.get(cfg.start), endIdx = ctx.idToIdx.get(cfg.end);
  const algoLabel = result.meta?.algorithm === 'heuristic' ? '启发式近似解' : '精确最优解';
  return [
    L(city.name) + ' · 一日游行程',
    (isAdv() ? '进阶版' : '基础版') + ' · ' + title + ' · ' + algoLabel + ' · ' + cfg.people + ' 人',
    pointLabel(startIdx) + ' → ' + pointLabel(endIdx) + ' ｜ ' + time(cfg.from) + '–' + time(r.arrive),
    '全团交通预算 ' + cfg.budget + ' ' + cur + ' ｜ 交通费 ' + r.cost + ' ' + cur + ' ｜ 步行 ' + r.walk + ' 分钟',
    '必去景点 ' + (cfg.must.join('、') || '无') + ' ｜ ' + city.tags.map((t, i) => L(t.name) + cfg.weights[i]).join(' '),
    '景点数 ' + r.count + ' ｜ N/C ' + (r.cost ? (r.count / r.cost).toFixed(4) : '无定义（免费）'),
    '',
    ...r.events.map(e => time(e.start) + '–' + time(e.end) + '  ' + (e.kind === 'ride' ? pointLabel(e.origin) + ' → ' + pointLabel(e.at) + '  ' + desc(e) + '  ' + e.cost + ' ' + cur : e.kind === 'visit' ? desc(e) + ' · ' + L(pointByIdx(e.at).name) : pointByIdx(e.at).id + ' · ' + desc(e))),
    time(r.arrive) + '  抵达' + pointLabel(endIdx),
    '',
    L(city.notes?.disclaimer) || ''
  ].join('\r\n');
}

async function copyTrip() {
  const text = textTrip();
  if (!text) return;
  try { await navigator.clipboard.writeText(text); flash('行程已复制'); }
  catch {
    dialog('复制行程', '<textarea readonly rows="14" aria-label="行程文本"></textarea>');
    const t = $('content').querySelector('textarea');
    t.value = text; t.select();
  }
}

$('export').onclick = () => {
  const val = textTrip();
  if (!val) return;
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob(['\uFEFF', val], { type: 'text/plain;charset=utf-8' }));
  link.download = (city?.id || 'trip') + '-' + (isAdv() ? 'advanced' : 'basic') + '.txt';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
};

async function loadCity(cityId) {
  const entry = manifest.cities.find(c => c.id === cityId) || manifest.cities[0];
  if (!entry) return;
  $('summary').innerHTML = '<div class="busy">正在加载城市数据…</div>';
  try {
    const res = await fetch(entry.file);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    $('city').value = entry.id;
    renderCityUI(data);
    schedule(0);
  } catch (e) {
    $('summary').innerHTML = '<div class="busy">加载城市数据失败（' + e.message + '）。请通过 HTTP 服务访问本页面。</div>';
    console.error(e);
  }
}

async function init() {
  try {
    const res = await fetch('cities/index.json');
    if (!res.ok) throw new Error('HTTP ' + res.status);
    manifest = await res.json();
    $('city').innerHTML = manifest.cities.map(c => '<option value="' + c.id + '">' + L(c.name) + '</option>').join('');
    await loadCity(manifest.default || manifest.cities[0].id);
  } catch (e) {
    $('summary').innerHTML = '<div class="busy">无法加载城市清单 cities/index.json：' + e.message + '</div>';
    console.error(e);
  }
}

init();
