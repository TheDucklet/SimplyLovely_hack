const reportSeason = (() => {
  const monthCount = 12;
  const dscrThreshold = 1.25;
  const period = {first: 'first', steady: 'steady'};
  const operatingSeries = [
    {key: 'revenue', label: 'Выручка', tone: 'income'},
    {key: 'expenses', label: 'Расходы', tone: 'expenses'},
    {key: 'net_profit', label: 'Прибыль', tone: 'profit'},
  ];
  const namespace = 'http://www.w3.org/2000/svg';
  const chartBounds = {width: 360, height: 170, left: 49, right: 347, top: 14, bottom: 140};
  const axisMoney = new Intl.NumberFormat('ru-RU', {notation: 'compact', maximumFractionDigits: 1});
  const rubles = new Intl.NumberFormat('ru-RU', {maximumFractionDigits: 0});
  const ratio = new Intl.NumberFormat('ru-RU', {minimumFractionDigits: 2, maximumFractionDigits: 2});
  const monthName = new Intl.DateTimeFormat('ru-RU', {month: 'short', timeZone: 'UTC'});
  const seasonNames = ['Зима', 'Весна', 'Лето', 'Осень'];
  const byId = (id) => document.getElementById(id);
  const toggles = [...document.querySelectorAll('[data-season-period]')];
  let active = period.first;
  let current;

  function svg(tag, attributes = {}, text = '') {
    const node = document.createElementNS(namespace, tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    node.textContent = text;
    return node;
  }

  function formatMoney(value) {
    return `${rubles.format(value).replace(/\u00a0/g, ' ')} ₽`;
  }

  function monthLabel(month) {
    return monthName.format(new Date(Date.UTC(2020, month - 1, 1))).replace('.', '');
  }

  function axisLabel(value, format) {
    return format.format(value).replace(/\u00a0/g, ' ');
  }

  function seriesPath(rows, key, x, y) {
    let drawing = false;
    return rows.map((row, index) => {
      const value = row[key];
      if (!Number.isFinite(value)) { drawing = false; return ''; }
      const point = `${drawing ? 'L' : 'M'}${x(index)} ${y(value)}`;
      drawing = true;
      return point;
    }).join(' ');
  }

  function plot(id, title, rows, series, {format = axisMoney, lowest = null, threshold = null} = {}) {
    const target = byId(id);
    const heading = document.createElement('h3');
    heading.textContent = title;
    const {width, height, left, right, top, bottom} = chartBounds;
    const values = rows.flatMap((row) => series.map(({key}) => row[key])).filter(Number.isFinite);
    const min = Math.min(0, ...values);
    const max = Math.max(0, threshold ?? 0, ...values);
    const spread = max - min || 1;
    const upper = min + spread;
    const x = (index) => left + index / Math.max(1, rows.length - 1) * (right - left);
    const y = (value) => bottom - (value - min) / spread * (bottom - top);
    const root = svg('svg', {role: 'img', 'aria-label': title, viewBox: `0 0 ${width} ${height}`});
    for (const tick of [upper, (upper + min) / 2, min]) {
      root.append(svg('line', {class: 'season-gridline', x1: left, x2: right, y1: y(tick), y2: y(tick)}),
        svg('text', {x: left - 6, y: y(tick), 'text-anchor': 'end', dy: '.34em'}, axisLabel(tick, format)));
    }
    if (min < 0 && max > 0) {
      root.append(svg('line', {class: 'season-zero', x1: left, x2: right, y1: y(0), y2: y(0)}));
    }
    if (threshold !== null) {
      root.append(svg('line', {class: 'season-threshold', x1: left, x2: right, y1: y(threshold), y2: y(threshold)}));
    }
    const labelStep = Math.max(1, Math.ceil(rows.length / 6));
    for (let index = 0; index < rows.length; index += labelStep) {
      const row = rows[index];
      const caption = rows.length > monthCount ? String(row.month) : monthLabel(row.calendar_month);
      root.append(svg('text', {x: x(index), y: bottom + 19, 'text-anchor': 'middle'}, caption));
    }
    for (const {key, tone} of series) {
      root.append(svg('path', {class: `season-line ${tone}`, d: seriesPath(rows, key, x, y)}));
      rows.forEach((row, index) => {
        if (!Number.isFinite(row[key])) return;
        const point = svg('circle', {class: `season-point ${tone}`, cx: x(index), cy: y(row[key]), r: 2.4});
        const value = format === ratio ? ratio.format(row[key]) : formatMoney(row[key]);
        point.append(svg('title', {}, `Месяц ${row.month} · ${value}`));
        root.append(point);
      });
    }
    if (lowest) {
      root.append(svg('circle', {class: 'season-lowest', cx: x(rows.indexOf(lowest)),
        cy: y(lowest.cumulative_project_cash), r: 4.5}));
    }
    const legend = document.createElement('ul');
    legend.className = 'season-legend';
    const labels = series.length > 1 ? series : [];
    for (const {label, tone} of threshold == null ? labels : [...labels, {label: `Порог ${ratio.format(threshold)}`, tone: 'threshold'}]) {
      const item = document.createElement('li');
      item.className = tone;
      item.textContent = label;
      legend.append(item);
    }
    const foot = document.createElement('p');
    foot.className = 'report-note';
    if (lowest) foot.textContent = `Минимум · месяц ${lowest.month}, ${formatMoney(lowest.cumulative_project_cash)}`;
    if (rows.length > monthCount && !lowest) foot.textContent = 'Месяцы с открытия';
    target.replaceChildren(heading, root, legend, foot);
  }

  function seasonExtremes(rows) {
    const bins = new Map();
    for (const row of rows) {
      const name = seasonNames[Math.floor((row.calendar_month % monthCount) / 3)];
      bins.set(name, (bins.get(name) ?? 0) + row.net_profit);
    }
    const ordered = [...bins].sort((a, b) => b[1] - a[1]);
    const label = ([name, profit]) => `${name} · ${formatMoney(profit)}`;
    byId('season-best').textContent = label(ordered[0]);
    byId('season-worst').textContent = label(ordered.at(-1));
  }

  function operatingYear() {
    if (!current) return;
    const {economics, ramp} = current;
    const offset = active === period.steady ? Math.max(0, ramp.findLastIndex((share) => share < 1) + 1) : 0;
    const rows = economics.monthly.slice(offset, offset + monthCount).map((month) => ({...month,
      expenses: month.cogs + month.rent + month.payroll + month.other + month.taxes + month.depreciation + month.interest}));
    for (const toggle of toggles) {
      toggle.setAttribute('aria-pressed', String(toggle.dataset.seasonPeriod === active));
    }
    plot('season-monthly', 'Выручка, расходы и прибыль', rows, operatingSeries);
    seasonExtremes(rows);
  }

  function render(economics, norms, resetPeriod = false) {
    if (resetPeriod) active = period.first;
    const status = byId('season-status');
    byId('season-content').hidden = !economics?.monthly?.length;
    if (!economics?.monthly?.length) {
      current = null;
      status.textContent = 'Помесячный прогноз доступен в живом расчёте.';
      return;
    }
    const seasonality = norms?.niche_norms?.find(({code}) => code === 'seasonality');
    const ramp = norms?.niche_norms?.find(({code}) => code === 'ramp_up_share')?.value;
    const steadyOffset = Array.isArray(ramp) ? ramp.findLastIndex((share) => share < 1) + 1 : null;
    const steadyAvailable = steadyOffset !== null && steadyOffset + monthCount <= economics.monthly.length;
    toggles.find((toggle) => toggle.dataset.seasonPeriod === period.steady).disabled = !steadyAvailable;
    if (!steadyAvailable) active = period.first;
    status.textContent = norms === undefined ? 'Загружаем нормативы сезонности…' : !norms ?
      'Не удалось загрузить нормативы сезонности.' : !seasonality?.source ?
        'Сезонность не подтверждена источником.' : '';
    current = {economics, ramp: Array.isArray(ramp) ? ramp : []};
    operatingYear();
    const rows = economics.monthly;
    const lowest = rows.reduce((min, row) => row.cumulative_project_cash < min.cumulative_project_cash ? row : min);
    plot('season-cash', 'Накопленный денежный поток', rows,
      [{key: 'cumulative_project_cash', tone: 'cash'}], {lowest});
    const dscr = byId('season-dscr');
    dscr.hidden = !rows.some((row) => Number.isFinite(row.dscr));
    if (!dscr.hidden) {
      plot('season-dscr', 'Покрытие долга по месяцам (DSCR)', rows, [{key: 'dscr', tone: 'income'}],
        {format: ratio, threshold: economics.credit.dscr_threshold ?? dscrThreshold});
    }
  }

  for (const toggle of toggles) {
    toggle.addEventListener('click', () => {
      active = toggle.dataset.seasonPeriod;
      operatingYear();
    });
  }
  return {render};
})();
