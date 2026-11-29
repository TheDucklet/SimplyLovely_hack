const reportView = (() => {
  const byId = (id) => document.getElementById(id);
  const panel = byId('report');
  const frame = panel.closest('.map-frame');
  const money = new Intl.NumberFormat('ru-RU', {maximumFractionDigits: 0});
  const distanceFormat = new Intl.NumberFormat('ru-RU', {maximumFractionDigits: 1});
  const rubles = (value) => value == null ? '—' : `${money.format(Math.round(value))} ₽`;
  const months = (value) => value == null ? 'Не окупается' : `${money.format(value)} мес.`;
  const risks = {low: 'Низкий риск', medium: 'Средний риск', high: 'Высокий риск'};
  const costNames = {rent: 'Аренда', payroll: 'Зарплаты', cogs: 'Себестоимость', taxes: 'Налоги', other: 'Прочие'};
  const tabs = [...document.querySelectorAll('[data-report-tab]')];
  const forecastRows = [...document.querySelectorAll('[data-percentile]')];
  const panes = [...tabs.map((tab) => tab.dataset.reportTab), 'compare'];
  let first;
  let second;
  let comparing = false;
  let activePane = 'summary';
  let loaders;

  function set(id, text) { byId(id).textContent = text; }

  function addressNote(record) {
    const distance = record.addressDistance;
    if (distance == null) return '';
    const label = distance < 1000 ? `${money.format(distance)} м` : `${distanceFormat.format(distance / 1000)} км`;
    return `Ближайший адрес · ${label} от центра ячейки`;
  }

  function rows(id, data) {
    const list = data.map(([title, ...values]) => {
      const entry = document.createElement('tr');
      const head = document.createElement('th');
      head.scope = 'row';
      head.textContent = title;
      entry.append(head);
      for (const value of values) {
        const cell = document.createElement('td');
        cell.textContent = value;
        entry.append(cell);
      }
      return entry;
    });
    byId(id).replaceChildren(...list);
  }

  function details(id, data) {
    const elements = data.map(([title, value, url]) => {
      const entry = document.createElement('li');
      const label = document.createElement('span');
      label.textContent = title;
      const result = document.createElement(url && /^https?:\/\//.test(url) ? 'a' : 'strong');
      result.textContent = value;
      if (result.tagName === 'A') { result.href = url; result.target = '_blank'; result.rel = 'noreferrer'; }
      entry.append(label, result);
      return entry;
    });
    if (!elements.length) {
      const entry = document.createElement('li');
      entry.textContent = 'Нет данных в этом расчёте.';
      elements.push(entry);
    }
    byId(id).replaceChildren(...elements);
  }

  function showPane(id) {
    activePane = id;
    frame.dataset.mode = id;
    for (const pane of panes) byId(`${pane}-pane`).hidden = pane !== id;
    for (const tab of tabs) {
      tab.setAttribute('aria-pressed', String(id === tab.dataset.reportTab));
    }
    byId('report-body').scrollTop = 0;
    if (id === 'competition' && first) renderCompetitors(first);
  }

  async function renderCompetitors(record) {
    const data = record.detail;
    const mapCell = data.origin === 'map';
    set('competition-reference', 'Расстояния от центра ячейки, по прямой.');
    set('competitor-count', money.format(mapCell ? data.nearby : data.competitors.length));
    byId('competitor-list').replaceChildren();
    set('competition-status', mapCell ? 'Загружаем список…' : '');
    try {
      const places = mapCell ? await nearbyCompetitors(record) : data.competitors;
      if (first !== record) return;
      set('competition-status', places.length ? '' : 'В данных модели нет конкурентов в радиусе 500 м.');
      if (places.length) details('competitor-list', [...places].sort((a, b) => a.distance_m - b.distance_m)
        .map(({name, distance_m}) => [name || 'Без названия', `${money.format(distance_m)} м`]));
    } catch {
      if (first === record) set('competition-status', 'Список недоступен. Откройте вкладку ещё раз.');
    }
  }

  function getMetrics(record) {
    const data = record.detail;
    if (!data) return {revenue: record.revenue, payback: record.payback, profit: record.profit};
    if (!record.terms) return {revenue: data.revenue_month.p50, payback: data.payback_months_p50,
      profit: data.profit_month_p50, capex: data.capex_rub_p50, costs: data.costs_month};
    const rent = record.terms.area * record.terms.rate;
    const delta = rent - data.costs_month.rent;
    const profit = data.profit_month_p50 - delta;
    return {revenue: data.revenue_month.p50, payback: profit > 0 ? Math.ceil(data.capex_rub_p50 / profit) : null,
      profit, capex: data.capex_rub_p50, costs: {...data.costs_month, rent, total: data.costs_month.total + delta}};
  }

  function display(record) {
    const data = record.detail;
    const result = getMetrics(record);
    set('report-title', record.name || 'Адрес не найден');
    set('report-place', `${record.cityName} · ${record.nicheName}`);
    const note = addressNote(record);
    set('report-address-note', note);
    byId('report-address-note').hidden = !note;
    set('report-revenue', rubles(result.revenue));
    set('report-profit', rubles(result.profit));
    byId('report-profit').classList.toggle('loss', result.profit < 0);
    set('report-payback', months(result.payback));
    byId('revenue-range').hidden = !data;
    byId('report-risk').hidden = !data;
    byId('limited-note').hidden = data?.origin !== 'map';
    for (const tab of tabs) tab.disabled = tab.dataset.reportTab !== 'summary' && !data;
    byId('area').value = record.terms?.area ?? '';
    byId('rent').value = record.terms?.rate ?? '';
    set('finance-status', '');
    if (!data) return;
    const {p10, p50, p90} = data.revenue_month;
    set('revenue-low', `От ${rubles(p10)}`);
    set('revenue-high', `До ${rubles(p90)}`);
    byId('revenue-range').style.setProperty('--median', `${p90 > p10 ? (p50 - p10) / (p90 - p10) * 100 : 50}%`);
    for (const row of forecastRows) {
      const value = data.revenue_month[row.dataset.percentile];
      row.querySelector('strong').textContent = rubles(value);
      row.style.setProperty('--forecast-width', `${p90 > 0 ? (value / p90) * 100 : 0}%`);
    }
    byId('report-risk').dataset.level = data.risk_level;
    set('report-risk', risks[data.risk_level]);
    rows('cost-list', Object.entries(costNames).map(([key, title]) => [title, rubles(result.costs[key])]));
    set('total-cost', rubles(result.costs.total));
    rows('finance-list', [['Прибыль в месяц', rubles(result.profit)],
      ['Капитальные затраты', rubles(result.capex)], ['Окупаемость', months(result.payback)]]);
    const mapCell = data.origin === 'map';
    set('factor-heading', mapCell ? 'Показатели ячейки' : 'Что влияет на выручку');
    details('factor-list', mapCell
      ? data.signals.map(([name, value, unit]) => [name, `${money.format(value)}${unit ? ' ' + unit : ''}`])
      : [...data.factors].sort((a, b) => Math.abs(b.effect_rub) - Math.abs(a.effect_rub))
        .map((factor) => [`${factor.name} · ${distanceFormat.format(factor.value)} ${factor.unit}`, `${factor.effect_rub > 0 ? '+' : ''}${rubles(factor.effect_rub)}`]));
    details('assumption-list', mapCell ? [['Прогноз выручки и расходов', 'Модель ГеоСтарта'], ['Точка расчёта', 'Центр ячейки'],
      ['Конкуренты и адреса', 'OpenStreetMap', 'https://www.openstreetmap.org/copyright']]
      : data.assumptions.map(({name, value, unit, source}) => [name,
        [typeof value === 'number' ? distanceFormat.format(value) : value, {share: 'доля', rub: '₽'}[unit] ?? unit].filter(Boolean).join(' ') || 'Источник',
        source]));
    byId('area').placeholder = data.assumptions.find((item) => item.name === 'Площадь помещения')?.value ?? 'По модели';
    byId('rent').placeholder = data.assumptions.find((item) => item.name === 'Ставка аренды района')?.value ?? 'По модели';
  }

  function updateComparison() {
    frame.dataset.waiting = String(!second);
    set('compare-first', first.name || 'Участок 1');
    set('compare-second', second ? second.name || 'Участок 2' : 'Выбери точку');
    byId('compare-result').hidden = !second;
    byId('compare-exports').hidden = !second;
    byId('compare-note').hidden = Boolean(second);
    if (second) {
      const a = getMetrics(first);
      const b = getMetrics(second);
      rows('compare-list', [['Выручка в месяц', rubles(a.revenue), rubles(b.revenue)], ['Расходы в месяц', rubles(a.costs?.total), rubles(b.costs?.total)],
        ['Прибыль в месяц', rubles(a.profit), rubles(b.profit)], ['Окупаемость', months(a.payback), months(b.payback)]]);
    }
  }

  function open(record, focusHeading = true) {
    const detail = reportData[record.city]?.[record.niche]?.[record.detailAddress] ?? record.detail;
    record = {...record, detail};
    panel.hidden = false;
    frame.classList.add('has-report');
    if (comparing && first?.city === record.city && first?.niche === record.niche) {
      second = record;
      updateComparison();
      showPane('compare');
      return;
    }
    comparing = false;
    first = record;
    second = null;
    set('compare-action-label', 'Сравнить адреса');
    display(first);
    showPane('summary');
    if (focusHeading) byId('report-title').focus({preventScroll: true});
  }

  function close() {
    panel.hidden = true;
    frame.classList.remove('has-report');
    first = second = null;
    comparing = false;
  }

  function library(path) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = path;
      script.onload = resolve;
      script.onerror = reject;
      document.head.append(script);
    });
  }

  async function download(record, button) {
    if (!record) return;
    button.disabled = true;
    set('report-action-status', 'Готовим PDF');
    try {
      loaders ??= library('vendor/pdfmake.min.js').then(() => library('vendor/vfs_fonts.js'));
      await loaders;
      const snapshot = getMetrics(record);
      const data = record.detail;
      const body = [['Выручка в месяц', rubles(snapshot.revenue)], ['Окупаемость', months(snapshot.payback)]];
      if (data) body.push(['p10 – p90', `${rubles(data.revenue_month.p10)} – ${rubles(data.revenue_month.p90)}`],
        ['Расходы в месяц', rubles(snapshot.costs.total)], ['Прибыль в месяц', rubles(snapshot.profit)], ['Капитальные затраты', rubles(snapshot.capex)]);
      const content = [
        {text: 'ГеоСтарт', color: '#176c5c', bold: true, margin: [0, 0, 0, 12]},
        {text: 'Черновик бизнес-плана', bold: true, fontSize: 25, margin: [0, 0, 0, 12]},
        {text: [`${record.name || 'Адрес не найден'} · ${record.cityName} · ${record.nicheName}`, addressNote(record) ? `\n${addressNote(record)}` : ''], margin: [0, 0, 0, 20]},
        {table: {widths: ['*', 'auto'], body}, layout: 'lightHorizontalLines'},
        {text: record.terms ? 'Предварительный пересчёт аренды. Остальные параметры сохранены из исходной модели.' : 'Демонстрационный расчёт ГеоСтарта. Оценки ориентировочные.', color: '#475c53', fontSize: 10, margin: [0, 18, 0, 0]},
      ];
      if (data) content.splice(4, 0, {text: 'Расходы по статьям', bold: true, margin: [0, 16, 0, 5]},
        {table: {widths: ['*', 'auto'], body: Object.entries(costNames).map(([key, title]) => [title, rubles(snapshot.costs[key])])}, layout: 'lightHorizontalLines'});
      await window.pdfMake.createPdf({content, defaultStyle: {fontSize: 11}, pageMargins: [45, 44, 45, 44]}).download(`geostart-${record.name?.replace(/[^\p{L}\p{N}]+/gu, '-').toLocaleLowerCase('ru') || 'location'}.pdf`);
      set('report-action-status', 'PDF готов');
    } catch (error) {
      set('report-action-status', 'Не удалось сохранить PDF');
      console.error(error);
    } finally { button.disabled = false; }
  }

  for (const tab of tabs) tab.addEventListener('click', () => showPane(tab.dataset.reportTab));
  byId('finance-form').addEventListener('submit', (event) => {
    event.preventDefault();
    if (!first?.detail) return;
    const area = byId('area').valueAsNumber;
    const rate = byId('rent').valueAsNumber;
    if (Number.isNaN(area) && Number.isNaN(rate)) first.terms = null;
    else if (!(area > 0 && rate > 0)) { set('finance-status', 'Укажи площадь и ставку аренды.'); return; }
    else first.terms = {area, rate};
    display(first);
    if (comparing) updateComparison();
    set('finance-status', first.terms ? 'Аренда и связанные показатели пересчитаны.' : 'Восстановлены значения модели.');
  });
  byId('compare-action').addEventListener('click', () => {
    if (!first) return;
    if (comparing && activePane === 'compare') {
      comparing = false;
      second = null;
      set('compare-action-label', 'Сравнить адреса');
      showPane('summary');
      return;
    }
    comparing = true;
    set('compare-action-label', 'Завершить сравнение');
    updateComparison();
    showPane('compare');
  });
  byId('download-action').addEventListener('click', (event) => download(first, event.currentTarget));
  byId('export-first').addEventListener('click', (event) => download(first, event.currentTarget));
  byId('export-second').addEventListener('click', (event) => download(second, event.currentTarget));
  return {open, close};
})();
