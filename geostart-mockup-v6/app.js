const find = (selector) => document.querySelector(selector);
const canvas = find('#map-canvas');
const ctx = canvas.getContext('2d');
const stage = find('#map-stage');
const citySelect = find('#city');
const nicheSelect = find('#niche');
const address = find('#address');
const suggestions = find('#suggestions');
const report = find('#report');
const menu = find('#navigation');
const menuButton = find('#menu-button');
const info = find('#info');
const mapValue = find('#map-value');
const competitorToggle = find('#competitor-toggle');
const mapLoading = find('#map-loading');
const liveContainer = find('#live-map');
const dataMode = find('#data-mode');
const onlyPayback = find('#only-payback');
const mapMessage = find('#map-message');
const money = new Intl.NumberFormat('ru-RU', {maximumFractionDigits: 0});
const ramp = ['#f4323d', '#fa603b', '#ff8b2b', '#ffc337', '#edda38', '#9bd944', '#17cd4e'];
const lossColor = '#bc606d';
const noPaybackColor = '#939daa';
const outsideRamp = ramp.length;
const names = {method: 'Как считается оценка', sources: 'Источники данных', contacts: 'Контакты'};
const baseWidth = 1792;
const baseHeight = 1120;
const mobileViewport = window.matchMedia('(max-width: 650px)');
const touchMapMargin = 1.30;
const snapshotDate = '20.11.2026';
const maxSuggestions = 7;
const backgrounds = new Map();
const requests = new Map();
const nearbyByCity = new Map();
const pointers = new Map();
window.previewCities = {};
window.previewScenarios = {};
window.previewCompetitors = {};
window.previewAddresses = {};
window.previewNearby = {};
const view = {x: 0, y: 0, zoom: 1};
let metric = 'profit';
let showCompetitors = false;
let current;
let revision = 0;
let selected = null;
let candidate = null;
let paths = [];
let drag = null;
let pinch = null;
let results = [];
let active = -1;
let trigger = null;
let frameId;
let liveMap;
let liveCities;
let pointRevision = 0;
let searchRevision = 0;

function city() { return current?.geometry; }
function cells() { return current?.cells ?? []; }
function currency(value) { return `${money.format(value)} ₽`; }
function maximum() { return current[metric === 'profit' ? 'maxProfit' : 'maxRevenue']; }

function script(path) {
  if (!requests.has(path)) {
    requests.set(path, new Promise((resolve, reject) => {
      const node = document.createElement('script');
      node.src = `data/${path}.js`;
      node.onload = resolve;
      node.onerror = () => { requests.delete(path); reject(new Error(path)); };
      document.head.append(node);
    }));
  }
  return requests.get(path);
}

function background(key) {
  if (!backgrounds.has(key)) {
    const image = new Image();
    image.onload = redraw;
    image.src = `${key}.webp`;
    backgrounds.set(key, image);
  }
  return backgrounds.get(key);
}

function unpack(payload) {
  const bytes = Uint8Array.from(atob(payload), (letter) => letter.charCodeAt(0));
  const json = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(json).json();
}

async function nearbyCompetitors({city, niche, cellIndex}) {
  if (!nearbyByCity.has(city)) {
    nearbyByCity.set(city, script(`${city}-nearby`).then(() => unpack(window.previewNearby[city])).catch((error) => {
      nearbyByCity.delete(city);
      throw error;
    }));
  }
  const {tables, aliases} = await nearbyByCity.get(city);
  const {names, rows} = tables[aliases[niche] ?? niche];
  return rows[cellIndex].map(([id, distance_m]) => ({name: names[id], distance_m}));
}

async function loadSelection(keepPoint = false) {
  if (liveMap) return loadLiveSelection(keepPoint);
  const id = ++revision;
  const cityCode = citySelect.value;
  const nicheCode = nicheSelect.value;
  const point = keepPoint ? selected : null;
  mapLoading.hidden = false;
  mapLoading.textContent = 'Загружаем карту…';
  stage.setAttribute('aria-busy', 'true');
  closeSuggestions();
  closeReport();
  background(cityCode);
  try {
    await Promise.all([script(cityCode), script(`${cityCode}-${nicheCode}`), script(`${cityCode}-addresses`)]);
    if (id !== revision) return false;
    const [data, cellAddresses] = await Promise.all([
      unpack(window.previewScenarios[`${cityCode}:${nicheCode}`]),
      unpack(window.previewAddresses[cityCode]),
    ]);
    if (id !== revision) return false;
    if (cellAddresses.length !== data.cells.length) throw new Error('Не совпало количество адресов и ячеек');
    current = {
      ...data,
      cityCode,
      nicheCode,
      cellAddresses,
      geometry: window.previewCities[cityCode],
      cells: data.cells.map((row, i) => [...data.coordinates[i], 0, ...row]),
    };
    candidate = null;
    mapLoading.hidden = true;
    resetCamera();
    configureLayer();
    if (showCompetitors) script(`${cityCode}-competitors`).then(redraw).catch(() => competitorToggle.title = 'Слой конкурентов недоступен');
    if (point) choose(point.x, point.y, point.name);
    return true;
  } catch (error) {
    if (id !== revision) return false;
    mapLoading.textContent = 'Не удалось загрузить карту. Попробуйте выбрать город или нишу ещё раз.';
    console.error(error);
    return false;
  } finally {
    if (id === revision) stage.setAttribute('aria-busy', 'false');
  }
}

function showMapMessage(message = '') {
  mapMessage.textContent = message;
  mapMessage.hidden = !message;
}

async function loadLiveSelection(keepPoint) {
  const loadId = ++revision;
  const cityCode = citySelect.value;
  const nicheCode = nicheSelect.value;
  const point = keepPoint ? selected : null;
  closeSuggestions();
  closeReport();
  mapLoading.hidden = false;
  mapLoading.textContent = 'Загружаем карту…';
  stage.setAttribute('aria-busy', 'true');
  const [scores, places] = await Promise.allSettled([
    geostartApi.hexes(cityCode, nicheCode), geostartApi.competitors(cityCode, nicheCode),
  ]);
  if (loadId !== revision) return false;
  try {
    if (scores.status === 'rejected') throw scores.reason;
    const geometry = liveCities.get(cityCode);
    if (!geometry) throw new Error('В текущих данных нет выбранного города.');
    const items = scores.value.items;
    const populated = items.filter((cell) => cell.populated);
    const competitors = places.status === 'fulfilled' ? places.value : [];
    current = {cityCode, nicheCode, geometry, competitors,
      competitorsError: places.status === 'rejected' ? places.reason.message : '',
      maxProfit: Math.max(0, ...populated.map(({profit_p50}) => profit_p50)),
      maxRevenue: Math.max(0, ...populated.map(({revenue_p50}) => revenue_p50))};
    liveMap.setCity(geometry);
    liveMap.data(items, competitors);
    liveMap.paintCompetitors(showCompetitors);
    configureLayer();
    mapLoading.hidden = true;
    if (showCompetitors) showMapMessage(current.competitorsError);
    if (point) void chooseLive(point);
    return true;
  } catch (error) {
    mapLoading.textContent = error.message;
    return false;
  } finally {
    if (loadId === revision) stage.setAttribute('aria-busy', 'false');
  }
}

function rankCell(cell, mode, limit) {
  if (mode === 'payback') return cell[5] == null ? outsideRamp : Math.round((cell[3] - 1) * (ramp.length - 1) / 4);
  const amount = cell[mode === 'profit' ? 6 : 4];
  if (mode === 'profit' && amount < 0) return outsideRamp;
  const ratio = limit > 0 ? Math.max(0, Math.min(1, amount / limit)) : 0;
  return Math.min(ramp.length - 1, Math.floor(ratio * ramp.length));
}

function cellLabel(cell) {
  if (metric === 'payback') return cell[5] == null ? 'Не окупается' : `${money.format(cell[5])} мес.`;
  return currency(cell[metric === 'profit' ? 6 : 4]);
}

function configureLayer() {
  if (!current) return;
  const limit = maximum();
  if (liveMap) liveMap.paint(metric, limit, {ramp, lossColor, noPaybackColor}, onlyPayback.checked);
  else {
    const {hex} = city();
    paths = Array.from({length: ramp.length + 1}, () => new Path2D());
    for (const cell of cells()) {
      const [x, y] = cell;
      const path = paths[rankCell(cell, metric, limit)];
      hex.forEach(([dx, dy], index) => {
        const vertices = [x + dx * .98, y + dy * .98];
        if (index === 0) path.moveTo(...vertices);
        else path.lineTo(...vertices);
      });
      path.closePath();
    }
  }
  document.querySelectorAll('.legend-scale i').forEach((item, index) => {
    item.style.setProperty('--segment', ramp[index]);
  });
  find('#legend-title').textContent = {profit: 'Прибыль в месяц', revenue: 'Выручка в месяц', payback: 'Срок окупаемости'}[metric];
  find('#legend-low').textContent = metric === 'payback' ? '49+ мес.' : '0 ₽';
  find('#legend-mid').textContent = metric === 'payback' ? '25–36 мес.' : currency(Math.round(limit / 2));
  find('#legend-high').textContent = metric === 'payback' ? 'До 12 мес.' : currency(limit);
  find('#legend-extra').hidden = metric === 'revenue';
  find('#legend-extra').style.setProperty('--legend-other', metric === 'payback' ? noPaybackColor : lossColor);
  find('#legend-extra-text').textContent = metric === 'payback' ? 'Не окупается' : 'Убыток';
  const competitorCount = liveMap ? current.competitors.length : city().competitorCounts[current.nicheCode];
  competitorToggle.title = `Объектов на карте · ${money.format(competitorCount)}`;
  mapValue.hidden = true;
  redraw();
}

function transform() {
  const {clientWidth: width, clientHeight: height} = stage;
  const margin = mobileViewport.matches ? touchMapMargin : 1;
  const scale = Math.max(width / baseWidth, height / baseHeight) * margin * view.zoom;
  return {width, height, scale, x: (width - baseWidth * scale) / 2 + view.x, y: (height - baseHeight * scale) / 2 + view.y};
}

function draw() {
  const {width, height, scale, x, y} = transform();
  if (!width || !height || !current) return;
  const ratio = Math.min(devicePixelRatio, 2);
  if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
  }
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.fillStyle = '#eceff0';
  ctx.fillRect(0, 0, width, height);
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  const image = background(current.cityCode);
  if (image.complete && image.naturalWidth) {
    ctx.drawImage(image, 0, 0, baseWidth, baseHeight);
    ctx.fillStyle = '#f4f7fa30';
    ctx.fillRect(0, 0, baseWidth, baseHeight);
  }
  for (const outline of city().outline) {
    ctx.beginPath();
    outline.forEach(([px, py], index) => index ? ctx.lineTo(px, py) : ctx.moveTo(px, py));
    ctx.lineWidth = 1 / scale;
    ctx.strokeStyle = '#8592a7';
    ctx.setLineDash([4 / scale, 4 / scale]);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  paths.forEach((path, index) => {
    ctx.globalAlpha = index === outsideRamp ? (metric === 'profit' ? .46 : .44) : (index === 0 || index === ramp.length - 1 ? .92 : .81);
    ctx.fillStyle = index === outsideRamp ? (metric === 'payback' ? noPaybackColor : lossColor) : ramp[index];
    ctx.fill(path);
  });
  ctx.globalAlpha = 1;
  if (showCompetitors) {
    ctx.fillStyle = '#263861';
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = .65 / scale;
    const radius = (view.zoom > 1.65 ? 2.65 : 1.35) / scale;
    ctx.globalAlpha = .70;
    for (const [px, py] of window.previewCompetitors[current.cityCode]?.[current.nicheCode] ?? []) {
      ctx.beginPath();
      ctx.arc(px, py, radius, 0, Math.PI * 2);
      ctx.fill();
      if (view.zoom > 1.65) ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const [px,py,label] of city().places) {
    const isCity = label === city().name;
    if ((selected && Math.hypot(px - selected.x, py - selected.y) * scale < (isCity ? 52 : 32)) || (!isCity && width < 500 && scale < .57)) continue;
    ctx.font = `${isCity ? 700 : 600} ${(isCity ? 17 : 12) / scale}px "Segoe UI", sans-serif`;
    ctx.lineWidth = (isCity ? 5 : 3) / scale;
    ctx.strokeStyle = '#f8fafbea';
    ctx.strokeText(label, px, py);
    ctx.fillStyle = isCity ? '#213255' : '#394767';
    ctx.fillText(label, px, py);
  }
  if (candidate) {
    ctx.beginPath();
    ctx.strokeStyle = '#f7fbff';
    ctx.lineWidth = 1.8 / scale;
    ctx.arc(candidate[0], candidate[1], 5.5 / scale, 0, Math.PI * 2);
    ctx.stroke();
  }
  if (selected) {
    ctx.beginPath();
    ctx.fillStyle = '#1c2f58';
    ctx.arc(selected.x, selected.y, 12 / scale, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.fillStyle = '#3a6ce4';
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 3 / scale;
    ctx.arc(selected.x, selected.y, 7 / scale, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
}

function redraw() {
  if (!liveMap && !frameId) frameId = requestAnimationFrame(() => { frameId = 0; draw(); });
}

function closest(x, y, limit) {
  let distance = limit ** 2;
  let best = null;
  for (const cell of cells()) {
    const square = (cell[0] - x) ** 2 + (cell[1] - y) ** 2;
    if (square >= distance) continue;
    best = cell;
    distance = square;
  }
  return best;
}

function modelPoint(clientX, clientY) {
  const rect = stage.getBoundingClientRect();
  const {x, y, scale} = transform();
  return [(clientX - rect.left - x) / scale, (clientY - rect.top - y) / scale];
}

function choose(x,y,name,focusReport = true) {
  if (!current || !mapLoading.hidden) return;
  const cell = closest(x, y, name ? 100 : 15);
  if (!cell) return;
  if (!name) {
    const landmark = city().addresses.find(([, px, py]) => Math.hypot(x - px, y - py) < 11 && closest(px, py, 100) === cell);
    if (landmark) [name, x, y] = landmark;
  }
  selected = {x: name ? x : cell[0], y: name ? y : cell[1], name};
  const cellIndex = cells().indexOf(cell);
  const [cellAddress, distance] = current.cellAddresses[cellIndex];
  reportView.open({name: name || cellAddress, detailAddress: name, addressDistance: name ? null : distance,
    city: current.cityCode, cityName: city().name, niche: current.nicheCode, cellIndex,
    nicheName: nicheSelect.selectedOptions[0].textContent, revenue: cell[4], payback: cell[5], profit: cell[6],
    detail: cellReport(cell), snapshotDate}, focusReport);
  mapValue.hidden = true;
  if (mobileViewport.matches) {
    const bounds = stage.getBoundingClientRect();
    const visible = Math.min(bounds.height, Math.max(0, report.getBoundingClientRect().top - bounds.top));
    const fraction = bounds.height ? Math.max(.06, visible / (2 * bounds.height)) : .22;
    centerPoint(selected.x, selected.y, .5, fraction, 1.32);
  }
  keepMapInFrame();
  redraw();
}

async function chooseLive({lat, lon, name}, focusReport = true) {
  if (!current || !mapLoading.hidden) return;
  const pointId = ++pointRevision;
  const {cityCode, nicheCode} = current;
  const reportPoint = {city: cityCode, niche: nicheCode, lat, lon};
  const narrow = mobileViewport.matches;
  selected = {lat, lon, name};
  liveMap.setSelected(selected, narrow ? undefined : [-Math.min(190, stage.clientWidth / 6), 0]);
  showMapMessage('Загружаем отчёт и финансовую модель…');
  const result = await reportView.fetchLive(reportPoint);
  if (pointId !== pointRevision) return;
  if (!result.detail && !result.economics) {
    showMapMessage(result.errors.join(' '));
    return;
  }
  showMapMessage();
  const addressName = name || result.detail?.location.address;
  selected.name = addressName;
  reportView.open({...result, point: reportPoint, name: addressName, city: cityCode, cityName: city().name,
    niche: nicheCode, nicheName: nicheSelect.selectedOptions[0].textContent}, focusReport);
  if (narrow) liveMap.setSelected(selected, [0, -stage.clientHeight / 4]);
}

function cellReport(cell) {
  const [p10, p90, rent, payroll, cogs, taxes, other, total, capex, risk, nearby, residents, workers, stops, metro] = cell.slice(7);
  return {
    origin: 'map',
    revenue_month: {p10, p50: cell[4], p90},
    costs_month: {rent, payroll, cogs, taxes, other, total},
    profit_month_p50: cell[6], payback_months_p50: cell[5], capex_rub_p50: capex,
    risk_level: ['low', 'medium', 'high'][risk],
    factors: [], competitors: [], assumptions: [],
    signals: [['Жителей в ячейке', residents, 'чел.'], ['Рабочих мест в ячейке', workers, 'мест'],
      ['Остановок в ячейке', stops, ''], ['До метро', metro, 'м']].filter(([, value]) => value != null),
    nearby,
  };
}

function closeReport() {
  pointRevision += 1;
  selected = null;
  liveMap?.setSelected(null);
  showMapMessage();
  reportView.close();
  redraw();
}

function centerPoint(x, y, fractionX, fractionY, minZoom) {
  view.zoom = Math.max(view.zoom, minZoom);
  const map = transform();
  view.x += map.width * fractionX - (map.x + x * map.scale);
  view.y += map.height * fractionY - (map.y + y * map.scale);
  keepMapInFrame();
  redraw();
}

function resetCamera() { Object.assign(view, {x: 0, y: 0, zoom: 1}); redraw(); }

function keepMapInFrame() {
  const {width, height, scale} = transform();
  const dx = Math.max(0, (baseWidth * scale - width) / 2);
  const dy = Math.max(0, (baseHeight * scale - height) / 2);
  view.x = Math.max(-dx, Math.min(dx, view.x));
  view.y = Math.max(-dy, Math.min(dy, view.y));
}

function zoom(delta, px, py, nextX = px, nextY = py) {
  const {width, height} = transform();
  const before = view.zoom;
  view.zoom = Math.min(3, Math.max(1, before * delta));
  if (px != null && py != null) {
    const factor = view.zoom / before;
    view.x = (view.x - px + width / 2) * factor + nextX - width / 2;
    view.y = (view.y - py + height / 2) * factor + nextY - height / 2;
  }
  keepMapInFrame();
  redraw();
}

function openMenu(open) {
  menu.hidden = !open;
  menuButton.setAttribute('aria-expanded', String(open));
  if (open) menu.querySelector('button').focus();
}

function closeSuggestions() {
  searchRevision += 1;
  results = [];
  address.setAttribute('aria-expanded', 'false');
  address.removeAttribute('aria-activedescendant');
  suggestions.hidden = true;
  active = -1;
}

async function showSuggestions() {
  if (!current || !mapLoading.hidden) return;
  const query = address.value.trim();
  if (liveMap && query.length < 2) { closeSuggestions(); return; }
  const searchId = ++searchRevision;
  results = [];
  let matches;
  let errorMessage;
  try {
    matches = liveMap ? await geostartApi.search(query, current.cityCode) :
      city().addresses.filter(([name]) => name.toLocaleLowerCase('ru').includes(query.toLocaleLowerCase('ru')));
  } catch (error) {
    errorMessage = error.message;
  }
  if (searchId !== searchRevision) return;
  results = (matches ?? []).slice(0, maxSuggestions);
  suggestions.replaceChildren();
  active = -1;
  for (const [index, row] of results.entries()) {
    const item = document.createElement('button');
    item.id = `suggestion-${index}`;
    item.type = 'button';
    item.tabIndex = -1;
    item.setAttribute('role', 'option');
    item.setAttribute('aria-selected', 'false');
    item.textContent = liveMap ? row.address : row[0];
    item.addEventListener('click', () => selectAddress(row));
    suggestions.append(item);
  }
  if (!results.length) {
    const message = document.createElement('p');
    message.textContent = errorMessage ?? (liveMap ? 'Адрес не найден. Можно выбрать участок на карте.' :
      'В снимке этот адрес недоступен. Можно выбрать участок на карте.');
    suggestions.append(message);
  }
  suggestions.hidden = false;
  address.setAttribute('aria-expanded', 'true');
}

function selectAddress(result, focusReport = true) {
  if (liveMap) {
    address.value = result.address;
    closeSuggestions();
    address.blur();
    void chooseLive({lat: result.lat, lon: result.lon, name: result.address}, focusReport);
    return;
  }
  const [name, x, y] = result;
  address.value = name;
  closeSuggestions();
  address.blur();
  choose(x, y, name, focusReport);
  if (stage.clientWidth > 650) centerPoint(x, y, stage.clientWidth > 930 ? .38 : .50, .51, 1.14);
}

function pinchPosition() {
  const [first, second] = pointers.values();
  const bounds = stage.getBoundingClientRect();
  return {x: (first.x + second.x) / 2 - bounds.left,
    y: (first.y + second.y) / 2 - bounds.top,
    distance: Math.hypot(first.x - second.x, first.y - second.y)};
}

canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  pointers.set(e.pointerId, {x: e.clientX, y: e.clientY});
  canvas.setPointerCapture(e.pointerId);
  if (pointers.size === 1) drag = {x: e.clientX, y: e.clientY, dx: view.x, dy: view.y, moved: false};
  else {
    drag = null;
    pinch = pinchPosition();
    candidate = null;
    mapValue.hidden = true;
  }
});
canvas.addEventListener('pointermove', (e) => {
  if (pointers.has(e.pointerId)) pointers.set(e.pointerId, {x: e.clientX, y: e.clientY});
  if (pinch) {
    const next = pinchPosition();
    if (next.distance > 0 && pinch.distance > 0) zoom(next.distance / pinch.distance, pinch.x, pinch.y, next.x, next.y);
    pinch = next;
    return;
  }
  if (drag) {
    mapValue.hidden = true;
    const x = e.clientX - drag.x;
    const y = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(x,y) < 4) return;
    drag.moved = true;
    canvas.classList.add('dragging');
    view.x = drag.dx + x;
    view.y = drag.dy + y;
    keepMapInFrame();
    candidate = null;
  } else {
    candidate = closest(...modelPoint(e.clientX, e.clientY), 9);
    mapValue.hidden = !candidate || e.pointerType !== 'mouse';
    if (!mapValue.hidden) {
      const box = stage.getBoundingClientRect();
      mapValue.textContent = cellLabel(candidate);
      mapValue.style.left = `${Math.min(e.clientX - box.left + 14, box.width - mapValue.offsetWidth - 9)}px`;
      mapValue.style.top = `${Math.max(72, e.clientY - box.top - 38)}px`;
    }
  }
  redraw();
});
function finishPointer(e) {
  if (!pointers.delete(e.pointerId)) return;
  if (e.type === 'pointerup' && drag && !drag.moved) choose(...modelPoint(e.clientX, e.clientY));
  if (pointers.size >= 2) pinch = pinchPosition();
  else {
    pinch = null;
    const next = pointers.values().next().value;
    drag = next ? {...next, dx: view.x, dy: view.y, moved: true} : null;
  }
  if (!pointers.size) canvas.classList.remove('dragging');
}
canvas.addEventListener('pointerup', finishPointer);
canvas.addEventListener('pointercancel', finishPointer);
canvas.addEventListener('lostpointercapture', finishPointer);
canvas.addEventListener('pointerleave', () => { candidate = null; mapValue.hidden = true; redraw(); });
canvas.addEventListener('wheel', (e) => {
  if (!e.ctrlKey && Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
  e.preventDefault();
  const rect = stage.getBoundingClientRect();
  zoom(e.deltaY < 0 ? 1.12 : 1 / 1.12, e.clientX - rect.left, e.clientY - rect.top);
}, {passive: false});
stage.addEventListener('keydown', (e) => {
  if (liveMap) {
    if (e.target !== stage) return;
    if (e.key === 'Enter') { e.preventDefault(); liveMap.centerSelection(); }
    else if (liveMap.panBy(e.key)) e.preventDefault();
    return;
  }
  const motion = {ArrowLeft: [42,0], ArrowRight: [-42,0], ArrowUp: [0,42], ArrowDown: [0,-42]};
  if (e.key in motion) {
    e.preventDefault();
    view.x += motion[e.key][0]; view.y += motion[e.key][1]; keepMapInFrame(); redraw();
  } else if (e.key === 'Enter') {
    const map = transform();
    choose((map.width / 2 - map.x) / map.scale, (map.height / 2 - map.y) / map.scale);
  }
});

find('#zoom-in').addEventListener('click', () => liveMap ? liveMap.zoom(1) : zoom(1.22));
find('#zoom-out').addEventListener('click', () => liveMap ? liveMap.zoom(-1) : zoom(1 / 1.22));
find('#recenter').addEventListener('click', () => liveMap ? liveMap.recenter() : resetCamera());
onlyPayback.addEventListener('change', configureLayer);
function toggleCompetitors() {
  showCompetitors = !showCompetitors;
  competitorToggle.setAttribute('aria-pressed', String(showCompetitors));
  if (liveMap) {
    liveMap.paintCompetitors(showCompetitors);
    showMapMessage(showCompetitors ? current.competitorsError : '');
    return;
  }
  redraw();
}

competitorToggle.addEventListener('click', async () => {
  if (!current) return;
  if (liveMap) { toggleCompetitors(); return; }
  const code = current.cityCode;
  if (window.previewCompetitors[code]) { toggleCompetitors(); return; }
  competitorToggle.disabled = true;
  try {
    await script(`${code}-competitors`);
    toggleCompetitors();
    if (current.cityCode !== code) script(`${current.cityCode}-competitors`).then(redraw).catch(() => {});
  } catch {
    competitorToggle.title = 'Не удалось загрузить конкурентов. Нажмите ещё раз.';
  } finally {
    competitorToggle.disabled = false;
  }
});
find('#report-close').addEventListener('click', () => { closeReport(); stage.focus(); });
citySelect.addEventListener('change', () => { address.value = ''; loadSelection(); });
nicheSelect.addEventListener('change', () => loadSelection(true));
document.querySelectorAll('[data-metric]').forEach((button) => button.addEventListener('click', () => {
  metric = button.dataset.metric;
  for (const item of document.querySelectorAll('[data-metric]')) item.setAttribute('aria-pressed', String(button === item));
  configureLayer();
}));
menuButton.addEventListener('click', () => openMenu(menu.hidden));
document.querySelectorAll('[data-dialog]').forEach((button) => button.addEventListener('click', () => {
  const name = button.dataset.dialog;
  trigger = menu.contains(button) ? menuButton : button;
  openMenu(false);
  find('#info-title').textContent = names[name];
  find('#info-body').replaceChildren(find(`#${name}`).content.cloneNode(true));
  info.showModal();
}));
info.addEventListener('close', () => trigger?.focus());
address.addEventListener('focus', showSuggestions);
address.addEventListener('input', showSuggestions);
address.addEventListener('keydown', async (e) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  e.preventDefault();
  if (suggestions.hidden) await showSuggestions();
  if (results.length === 0) return;
  active = active < 0 && e.key === 'ArrowUp' ? results.length - 1 : (active + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length;
  const resultId = `suggestion-${active}`;
  address.setAttribute('aria-activedescendant', resultId);
  for (const result of suggestions.querySelectorAll('button')) result.setAttribute('aria-selected', String(result.id === resultId));
});
find('#search-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (suggestions.hidden || !results.length) await showSuggestions();
  if (results.length) selectAddress(results[Math.max(active,0)]);
});
document.addEventListener('pointerdown', (e) => {
  if (!menu.contains(e.target) && !menuButton.contains(e.target)) openMenu(false);
  if (!find('#search-form').contains(e.target)) closeSuggestions();
});
document.addEventListener('keydown', (e) => {
  if (e.key === '/' && !info.open && e.target !== address) { e.preventDefault(); address.focus(); }
  if (e.key !== 'Escape' || info.open) return;
  if (!suggestions.hidden) closeSuggestions();
  else if (!menu.hidden) { openMenu(false); menuButton.focus(); }
  else if (!report.hidden || !mapMessage.hidden) closeReport();
});
new ResizeObserver(() => { if (!liveMap) { keepMapInFrame(); redraw(); } }).observe(stage);

async function startMap() {
  try {
    const health = await geostartApi.health();
    if (health.status !== 'ok') throw new Error('Проверка API завершилась ошибкой.');
    const locations = await geostartApi.cities();
    liveCities = new Map(locations.map((location) => [location.code, location]));
    const initialCity = liveCities.get(citySelect.value) ?? locations[0];
    if (!initialCity) throw new Error('Нет данных о городах.');
    canvas.hidden = true;
    liveContainer.hidden = false;
    liveMap = await createLiveMap(liveContainer, initialCity, chooseLive);
    dataMode.textContent = 'Живой расчёт';
    dataMode.dataset.mode = 'live';
    find('#legend-population').hidden = false;
    find('#payback-control').hidden = false;
    void creditView.init();
  } catch (error) {
    liveContainer.hidden = true;
    canvas.hidden = false;
    dataMode.textContent = `Снимок данных от ${snapshotDate}`;
    dataMode.dataset.mode = 'snapshot';
    if (error.status === 401) dataMode.textContent += ` · ${error.message}`;
  }
  dataMode.hidden = false;
  const ready = await loadSelection();
  if (!ready || (location.hash !== '#report' && document.body.dataset.preview !== 'report')) return;
  if (liveMap) {
    liveMap.centerSelection();
  } else if (city().addresses.length) {
    selectAddress(city().addresses[0], false);
  }
}

void startMap();
