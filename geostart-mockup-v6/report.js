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
  let editRevision = 0;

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

  function economicsRequest(point, premises) {
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    return {city: point.city, niche: point.niche,
      demand: {source: 'geostart', lat: point.lat, lon: point.lon}, premises,
      horizon_months: 36, start_year: start.getFullYear(), start_month: start.getMonth() + 1};
  }

  async function fetchLive(point, premises = {}) {
    const request = economicsRequest(point, premises);
    const [report, finance] = await Promise.allSettled([
      geostartApi.report(point.city, point.niche, point.lat, point.lon, premises), geostartApi.economics(request),
    ]);
    return {request, detail: report.status === 'fulfilled' ? report.value : null,
      economics: finance.status === 'fulfilled' ? finance.value : null,
      errors: [report, finance].filter(({status}) => status === 'rejected').map(({reason}) => reason.message)};
  }

  function economicsCosts(steady) {
    const costs = {rent: steady.rent, payroll: steady.wages + steady.payroll_contributions,
      cogs: steady.cogs, taxes: steady.tax + steady.vat + steady.owner_contributions, other: steady.other};
    return {...costs, total: Object.values(costs).reduce((sum, amount) => sum + amount, 0)};
  }

  function getMetrics(record) {
    const data = record.detail;
    if (record.economics) {
      const {demand, metrics, investment, steady_month: steady} = record.economics;
      return {revenue: demand.revenue_steady_month.p50, profit: metrics.profit_steady_month.p50,
        payback: metrics.payback_months.p50, capex: investment.capex, costs: economicsCosts(steady),
        typical: {revenue: steady.revenue, profit: steady.profit}};
    }
    if (!data) return {revenue: record.revenue, payback: record.payback, profit: record.profit};
    if (!record.terms || record.point) return {revenue: data.revenue_month.p50, payback: data.payback_months_p50,
      profit: data.profit_month_p50, capex: data.capex_rub_p50, costs: data.costs_month};
    const rent = record.terms.area * record.terms.rate;
    const delta = rent - data.costs_month.rent;
    const profit = data.profit_month_p50 - delta;
    return {revenue: data.revenue_month.p50, payback: profit > 0 ? Math.ceil(data.capex_rub_p50 / profit) : null,
      profit, capex: data.capex_rub_p50, costs: {...data.costs_month, rent, total: data.costs_month.total + delta}};
  }

  function paybackRows(horizons = []) {
    return horizons.map(({months: horizon, share_paid: share}) =>
      [`Окупится за ${horizon} мес.`, `${Math.round(share * 100)}% сценариев`]);
  }

  function displayEconomics(record) {
    const economics = record.scenario ?? record.economics;
    byId('live-economics').hidden = !economics;
    if (!economics) return;
    const {demand, metrics, credit, horizon_months: horizon, tax} = economics;
    rows('economics-list', [
      ['Горизонт расчёта', `${horizon} мес.`], ['Выручка в месяц', rubles(demand.revenue_steady_month.p50)],
      ['Прибыль в месяц', rubles(metrics.profit_steady_month.p50)], ['Дисконтированный результат (NPV)', rubles(metrics.npv.p50)],
      ['Окупаемость', months(metrics.payback_months.p50)], ...paybackRows(metrics.payback_horizons),
      ['Налоговый режим', tax.name],
      ...(credit.amount > 0 ? [['Первый платёж по кредиту', rubles(credit.first_payment)]] : []),
    ]);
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
    const forecast = data?.revenue_month ?? record.economics?.demand.revenue_steady_month;
    const risk = record.economics?.metrics.risk_level ?? data?.risk_level;
    byId('revenue-range').hidden = !forecast;
    byId('report-risk').hidden = !risk;
    byId('limited-note').hidden = data?.origin !== 'map';
    for (const tab of tabs) {
      const type = tab.dataset.reportTab;
      tab.disabled = type !== 'summary' && !(data || ((type === 'finance' || type === 'forecast') && record.economics));
    }
    const errors = [...new Set(record.errors ?? [])].join(' ');
    set('report-data-status', errors);
    byId('report-data-status').hidden = !errors;
    byId('area').value = record.terms?.area ?? '';
    byId('rent').value = record.terms?.rate ?? '';
    set('finance-status', '');
    set('scenario-status', '');
    byId('check-change').value = '';
    displayEconomics(record);
    if (!forecast) return;
    const {p10, p50, p90} = forecast;
    set('revenue-low', `От ${rubles(p10)}`);
    set('revenue-high', `До ${rubles(p90)}`);
    byId('revenue-range').style.setProperty('--median', `${p90 > p10 ? (p50 - p10) / (p90 - p10) * 100 : 50}%`);
    for (const row of forecastRows) {
      const value = forecast[row.dataset.percentile];
      row.querySelector('strong').textContent = rubles(value);
      row.style.setProperty('--forecast-width', `${p90 > 0 ? (value / p90) * 100 : 0}%`);
    }
    byId('report-risk').dataset.level = risk ?? '';
    set('report-risk', risks[risk] ?? '');
    rows('cost-list', Object.entries(costNames).map(([key, title]) => [title, rubles(result.costs[key])]));
    set('total-cost', rubles(result.costs.total));
    set('cost-note', result.typical ? `Расходы типичного сценария · выручка ${rubles(result.typical.revenue)}, ` +
      `прибыль ${rubles(result.typical.profit)}. Сверху показаны медианы по всем сценариям.` : '');
    byId('cost-note').hidden = !result.typical;
    rows('finance-list', [['Прибыль в месяц', rubles(result.profit)],
      ['Капитальные затраты', rubles(result.capex)], ['Окупаемость', months(result.payback)]]);
    byId('area').placeholder = data?.assumptions.find((item) => item.name === 'Площадь помещения')?.value ?? 'По модели';
    byId('rent').placeholder = data?.assumptions.find((item) => item.name === 'Ставка аренды района')?.value ?? 'По модели';
    if (!data) return;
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
      const spending = (metrics) => metrics.typical ? metrics.revenue - metrics.profit : metrics.costs?.total;
      rows('compare-list', [['Выручка в месяц', rubles(a.revenue), rubles(b.revenue)], ['Расходы в месяц', rubles(spending(a)), rubles(spending(b))],
        ['Прибыль в месяц', rubles(a.profit), rubles(b.profit)], ['Окупаемость', months(a.payback), months(b.payback)]]);
    }
  }

  function open(record, focusHeading = true) {
    if (!record.point) {
      const detail = reportData[record.city]?.[record.niche]?.[record.detailAddress] ?? record.detail;
      record = {...record, detail};
    }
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
        {text: record.point ? 'Живой расчёт ГеоСтарта. Оценки ориентировочные.' : record.terms ?
          'Предварительный пересчёт аренды. Остальные параметры сохранены из исходной модели.' :
          'Демонстрационный расчёт ГеоСтарта. Оценки ориентировочные.', color: '#475c53', fontSize: 10, margin: [0, 18, 0, 0]},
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
  byId('finance-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!first?.detail && !first?.economics) return;
    const area = byId('area').valueAsNumber;
    const rate = byId('rent').valueAsNumber;
    let terms = null;
    if (!Number.isNaN(area) || !Number.isNaN(rate)) {
      if (!(area > 0 && rate > 0)) { set('finance-status', 'Укажи площадь и ставку аренды.'); return; }
      terms = {area, rate};
    }
    const record = first;
    if (record.point) {
      const editId = ++editRevision;
      set('finance-status', 'Пересчитываем финансовую модель…');
      const live = await fetchLive(record.point, terms ? {area_m2: area, rent_rub_m2_month: rate} : {});
      if (first !== record || editId !== editRevision) return;
      if (!live.economics) { set('finance-status', live.errors.join(' ')); return; }
      Object.assign(record, live, {scenario: null});
    }
    record.terms = terms;
    display(first);
    if (comparing) updateComparison();
    set('finance-status', first.terms ? 'Аренда и связанные показатели пересчитаны.' : 'Восстановлены значения модели.');
  });
  byId('what-if-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const record = first;
    if (!record?.economics) return;
    const editId = ++editRevision;
    const change = byId('check-change').valueAsNumber;
    const base = record.economics.demand.revenue_steady_month;
    const revenue = Object.fromEntries(Object.entries(base).map(([key, value]) => [key, value * (1 + change / 100)]));
    const premises = {...record.request.premises};
    for (const [field, label] of [['area_m2', 'Площадь помещения'], ['rent_rub_m2_month', 'Ставка аренды района']]) {
      const value = record.detail?.assumptions.find((item) => item.name === label)?.value;
      if (premises[field] == null && typeof value === 'number' && value > 0) premises[field] = value;
    }
    set('scenario-status', 'Пересчитываем сценарий…');
    try {
      const scenario = await geostartApi.economics({...record.request, premises,
        demand: {source: 'revenue', revenue_month: revenue, provider: 'Сценарий изменения среднего чека'}});
      if (first !== record || editId !== editRevision) return;
      record.scenario = scenario;
      displayEconomics(record);
      set('scenario-status', `Выручка изменилась с ${rubles(base.p50)} до ${rubles(record.scenario.demand.revenue_steady_month.p50)}.`);
    } catch (error) {
      if (first === record && editId === editRevision) set('scenario-status', error.message);
    }
  });
  byId('what-if-form').addEventListener('reset', () => {
    if (!first?.economics) return;
    editRevision += 1;
    first.scenario = null;
    displayEconomics(first);
    set('scenario-status', 'Восстановлен исходный расчёт.');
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
  return {open, close, fetchLive, current: () => first};
})();
