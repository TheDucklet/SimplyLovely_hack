const reportView = (() => {
  const byId = (id) => document.getElementById(id);
  const panel = byId('report');
  const frame = panel.closest('.map-frame');
  const money = new Intl.NumberFormat('ru-RU', {maximumFractionDigits: 0});
  const distanceFormat = new Intl.NumberFormat('ru-RU', {maximumFractionDigits: 1});
  const percentFormat = new Intl.NumberFormat('ru-RU', {minimumFractionDigits: 1, maximumFractionDigits: 1});
  const ratioFormat = new Intl.NumberFormat('ru-RU', {minimumFractionDigits: 2, maximumFractionDigits: 2});
  const rubles = (value) => value == null ? '—' : `${money.format(Math.round(value)).replace(/\u00a0/g, ' ')} ₽`;
  const factorCountUnits = new Set(['чел.', 'мест']);
  const months = (value) => value == null ? 'Не окупается' : `${money.format(value)} мес.`;
  const percent = (share) => `${percentFormat.format(share * 100)}%`;
  const prosePercent = (text) => text.replace(/(\d+(?:[,.]\d+)?)\s*%/gu,
    (_, value) => `${percentFormat.format(Number(value.replace(',', '.')))}%`);
  const risks = {low: 'Низкий риск', medium: 'Средний риск', high: 'Высокий риск'};
  const verdicts = {low: 'У места хорошие перспективы по расчёту.',
    medium: 'Проверьте расходы и спрос перед выбором места.', high: 'При текущих условиях открывать точку рискованно.'};
  const costNames = {rent: 'Аренда', payroll: 'Зарплаты', cogs: 'Себестоимость', taxes: 'Налоги', other: 'Прочие'};
  const tabs = [...document.querySelectorAll('[data-report-tab]')];
  const panes = [...tabs.map((tab) => tab.dataset.reportTab), 'compare'];
  const mainHorizon = 36;
  const maxFactors = 3;
  const defaultCompetitorCount = 5;
  const rentPrefix = 'Ставка аренды района ';
  const emptyRentSnapshot = 'Рядом с адресом предложений в снимке нет, снимок охватывает Люблино, Марьино, Митино, Отрадное и Таганский район.';
  const sensitivityShift = 0.2;
  const comparisonRows = ['Выручка в месяц, p50', 'Расходы в месяц', 'Прибыль в месяц, p50', 'NPV, p50',
    'Окупаемость', 'Доля окупившихся за 36 мес.', 'Риск'];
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
    if (id === 'place' && first) {
      renderCompetitors(first);
      displayRent(first);
    }
    if (id === 'season' && first) displaySeason(first);
  }

  async function renderCompetitors(record) {
    const data = record.detail;
    const mapCell = data?.origin === 'map';
    set('competition-reference', 'Расстояния от центра ячейки, по прямой.');
    set('competitor-count', data ? money.format(mapCell ? data.nearby : data.competitors.length) : '');
    byId('competitor-list').replaceChildren();
    const more = byId('more-competitors');
    more.hidden = true;
    more.open = false;
    byId('more-competitor-list').replaceChildren();
    if (!data) { set('competition-status', 'Список конкурентов недоступен.'); return; }
    set('competition-status', mapCell ? 'Загружаем список…' : '');
    try {
      const places = mapCell ? await nearbyCompetitors(record) : data.competitors;
      if (first !== record) return;
      set('competition-status', places.length ? '' : 'В данных модели нет конкурентов в радиусе 500 м.');
      if (!places.length) return;
      const sorted = [...places].sort((a, b) => a.distance_m - b.distance_m)
        .map(({name, distance_m}) => [name || 'Без названия', `${money.format(distance_m)} м`]);
      const remaining = sorted.slice(defaultCompetitorCount);
      details('competitor-list', sorted.slice(0, defaultCompetitorCount));
      if (remaining.length) {
        set('more-competitors-label', `Показать ещё ${money.format(remaining.length)}`);
        details('more-competitor-list', remaining);
        more.hidden = false;
      }
    } catch {
      if (first === record) set('competition-status', 'Список недоступен. Откройте вкладку ещё раз.');
    }
  }

  function modelAssumption(record, pattern) {
    for (const assumptions of [record.economics?.assumptions, record.detail?.assumptions]) {
      const item = assumptions?.find(({name, value}) => pattern.test(name) && typeof value === 'number' && value > 0);
      if (item) return item;
    }
    return null;
  }

  function modelArea(record) { return modelAssumption(record, /^Площадь помещения/u)?.value; }

  function modelRent(record) {
    return modelAssumption(record, /^Ставка аренды(?! пользователя)/u)?.value ?? record.defaultRent;
  }

  function displayPremises(record) {
    byId('area').value = record.terms?.area ?? modelArea(record) ?? '';
    byId('rent').value = record.terms?.rate ?? modelRent(record) ?? '';
  }

  async function displayRent(record) {
    set('district-rent-status', 'Загружаем данные об аренде…');
    byId('district-rent-list').replaceChildren();
    byId('nearby-rent').hidden = true;
    const snapshot = await reportRent.load(record.city);
    if (first !== record) return;
    const zone = record.economics?.demand.district ??
      record.detail?.assumptions?.find(({name}) => name.startsWith(rentPrefix))?.name.slice(rentPrefix.length);
    const district = snapshot?.districts[zone];
    const point = record.point ?? record.detail?.location;
    set('district-rent-status', district ? '' : 'Для выбранного участка нет отдельной выборки ставок района.');
    if (district) {
      const applied = modelRent(record);
      const rateSample = [district.p10, district.p50, district.p90].map(rubles).join(' · ');
      const items = [['Район', zone], ['Ставки P10 / P50 / P90 за м² в месяц', rateSample],
        ['Тип локации', reportRent.types[district.type] ?? district.type],
        ['Число объявлений', district.count == null ? 'Не указано' : money.format(district.count)],
        ['Дата выборки', reportRent.displayDate(district.date)],
        ['Выборка ставок', 'Циан', district.source]];
      if (applied && applied !== district.p50) items.splice(2, 0, ['Ставка модели для участка', rubles(applied)]);
      details('district-rent-list', items);
      set('district-rent-status', district.note);
    }
    if (!snapshot?.offers.length) return;
    const offers = reportRent.closest(snapshot.offers, point);
    const snapshotDate = snapshot.offers.map(({date}) => date).sort().at(-1);
    set('nearby-rent-caption', `Снимок на ${reportRent.displayDate(snapshotDate)}, демонстрация`);
    const list = byId('nearby-rent-list');
    list.replaceChildren();
    set('nearby-rent-empty', offers === null ? 'Для адреса без координат расстояние до предложений недоступно.' :
      offers.length ? '' : emptyRentSnapshot);
    if (offers?.length) details('nearby-rent-list', offers.map(({address, area, rate, distance, url}) => [address,
      `${distanceFormat.format(area)} м² · ${rubles(rate)}/м² в месяц · ${reportRent.distanceLabel(distance)}`, url]));
    byId('nearby-rent').hidden = false;
  }

  async function displaySeason(record) {
    const calculated = () => record.scenario ?? record.economics;
    reportSeason.render(calculated(), record.norms, !record.seasonOpened);
    record.seasonOpened = true;
    if (!calculated() || record.norms !== undefined) return;
    record.normsRequest ??= geostartApi.norms(record.city, record.niche);
    record.norms = await record.normsRequest.catch(() => null);
    if (first === record && activePane === 'season') reportSeason.render(calculated(), record.norms);
  }

  function economicsRequest(point, premises) {
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    return {city: point.city, niche: point.niche,
      demand: {source: 'geostart', lat: point.lat, lon: point.lon}, premises,
      horizon_months: mainHorizon, start_year: start.getFullYear(), start_month: start.getMonth() + 1};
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
      [`Окупится за ${horizon} мес.`, `${percent(share)} сценариев`]);
  }

  function paybackLabel(economics, fallback) {
    if (!economics) return months(fallback);
    const horizon = economics.metrics.payback_horizons?.find(({months: length}) => length === mainHorizon);
    const share = horizon?.share_paid ?? (1 - economics.metrics.probability_no_payback);
    if (!Number.isFinite(share)) return months(fallback);
    const paid = `Окупается в ${percent(share)} сценариев за ${mainHorizon} мес.`;
    const all = economics.metrics.payback_months?.p50;
    const paidOnly = horizon ? horizon.payback_months_when_paid?.p50 : economics.metrics.payback_months_when_paid?.p50;
    if (all != null && paidOnly != null) return `${paid} Медиана срока ${months(all)}, среди окупившихся – ${months(paidOnly)}`;
    if (all != null) return `${paid} Медиана срока ${months(all)}`;
    if (paidOnly != null) return `${paid} Среди окупившихся – ${months(paidOnly)}`;
    return paid;
  }

  function displayEconomics(record) {
    const economics = record.scenario ?? record.economics;
    byId('live-economics').hidden = byId('what-if-form').hidden = !economics;
    if (!economics) return;
    const {demand, metrics, credit, horizon_months: horizon, tax} = economics;
    const rent = economics.assumptions?.find(({name}) => name.startsWith('Ставка аренды'))?.value;
    rows('economics-list', [
      ['Горизонт расчёта', `${horizon} мес.`], ['Выручка в месяц', rubles(demand.revenue_steady_month.p50)],
      ['Прибыль в месяц', rubles(metrics.profit_steady_month.p50)], ['Дисконтированный результат (NPV)', rubles(metrics.npv.p50)],
      ...paybackRows(metrics.payback_horizons),
      ...(typeof rent === 'number' ? [['Ставка аренды за м² в месяц', rubles(rent)]] : []),
      ['Налоговый режим', prosePercent(tax.name)],
      ...(credit.amount > 0 ? [['Кредит', rubles(credit.amount)], ['Ставка кредита', percent(credit.rate_annual)],
        ['Срок кредита', months(credit.term_months)], ['Первый платёж по кредиту', rubles(credit.first_payment)],
        ['DSCR первого года', credit.dscr_first_year?.p50 == null ? '—' : ratioFormat.format(credit.dscr_first_year.p50)]] :
        [['Кредит', 'Без кредита']]),
    ]);
  }

  function displayMoney(record) {
    const result = getMetrics({...record, economics: record.scenario ?? record.economics});
    rows('cost-list', Object.entries(costNames).map(([key, title]) => [title, rubles(result.costs?.[key])]));
    set('total-cost', rubles(result.costs?.total));
    set('cost-note', result.typical ? `Расходы типичного сценария · выручка ${rubles(result.typical.revenue)}, ` +
      `прибыль ${rubles(result.typical.profit)}. В «Итоге» показаны медианы по всем сценариям.` : '');
    byId('cost-note').hidden = !result.typical;
    rows('finance-list', [['Прибыль в месяц', rubles(result.profit)],
      ['Капитальные затраты', rubles(result.capex)], ['Окупаемость', paybackLabel(record.scenario ?? record.economics, result.payback)]]);
    displayEconomics(record);
  }

  function assumptionValue(value, unit = '') {
    const fraction = unit === 'share' || unit.startsWith('доля');
    const coefficient = ['множитель', 'коэффициент', 'раз'].includes(unit);
    if (typeof value === 'string') {
      if ((fraction || coefficient) && value.trim()) {
        const values = value.split(', ').map(Number);
        if (values.every(Number.isFinite)) {
          return values.map((entry) => assumptionValue(entry, unit)).join(' · ');
        }
      }
      return [prosePercent(value), unit].filter(Boolean).join(' ') || 'Источник';
    }
    if (fraction) return percent(value) + (unit.startsWith('доля ') ? unit.slice('доля'.length) : '');
    if (coefficient) return ratioFormat.format(value) + (unit === 'раз' ? ' раз' : '');
    if (unit.startsWith('%')) return `${percentFormat.format(value)}${unit}`;
    if (unit === 'rub' || unit.startsWith('₽')) return rubles(value) + (unit === 'rub' ? '' : unit.slice(1));
    return [distanceFormat.format(value), unit].filter(Boolean).join(' ');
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
    set('report-payback', paybackLabel(record.economics, result.payback));
    const forecast = record.economics?.demand.revenue_steady_month ?? data?.revenue_month;
    const risk = record.economics?.metrics.risk_level ?? data?.risk_level;
    set('report-verdict', verdicts[risk] ?? 'Для оценки места пока мало данных.');
    byId('revenue-range').hidden = !forecast;
    byId('forecast-note').hidden = !forecast;
    byId('report-risk').hidden = !risk;
    byId('limited-note').hidden = data?.origin !== 'map';
    byId('tab-finance').disabled = !(data || record.economics);
    byId('tab-place').disabled = !(data || record.economics);
    const errors = [...new Set(record.errors ?? [])].join(' ');
    set('report-data-status', errors);
    byId('report-data-status').hidden = !errors;
    record.defaultRent ??= modelRent(record);
    record.defaultArea ??= modelArea(record);
    displayPremises(record);
    set('finance-status', '');
    set('scenario-status', '');
    byId('check-change').value = '';
    byId('loan-share').value = '';
    displayMoney(record);
    byId('top-factors').hidden = true;
    if (!forecast) return;
    const {p10, p50, p90} = forecast;
    set('revenue-low', `P10 · ${rubles(p10)}`);
    set('revenue-high', `P90 · ${rubles(p90)}`);
    byId('revenue-range').style.setProperty('--median', `${p90 > p10 ? (p50 - p10) / (p90 - p10) * 100 : 50}%`);
    byId('report-risk').dataset.level = risk ?? '';
    set('report-risk', risks[risk] ?? '');
    const mapCell = data?.origin === 'map';
    set('factor-heading', mapCell ? 'Показатели ячейки' : 'Что влияет на выручку');
    const factors = mapCell
      ? data.signals.map(([name, value, unit]) => [name, `${money.format(value)}${unit ? ' ' + unit : ''}`])
      : [...(data?.factors ?? [])].sort((a, b) => Math.abs(b.effect_rub) - Math.abs(a.effect_rub))
        .map(({name, value, unit, effect_rub: effect}) => {
          const format = factorCountUnits.has(unit) ? money : distanceFormat;
          return [`${name} · ${format.format(value).replace(/\u00a0/g, ' ')} ${unit}`, `${effect > 0 ? '+' : ''}${rubles(effect)}`];
        });
    byId('top-factors').hidden = !factors.length;
    details('top-factor-list', factors.slice(0, maxFactors));
    details('factor-list', factors);
    details('assumption-list', mapCell ? [['Прогноз выручки и расходов', 'Модель ГеоСтарта'], ['Точка расчёта', 'Центр ячейки'],
      ['Конкуренты и адреса', 'OpenStreetMap', 'https://www.openstreetmap.org/copyright']]
      : (data?.assumptions ?? record.economics?.assumptions ?? [])
        .map(({name, value, unit, source}) => [name, assumptionValue(value, unit), source]));
  }

  function updateComparison() {
    frame.dataset.waiting = String(!second);
    set('compare-first', first.name || 'Участок 1');
    set('compare-second', second ? second.name || 'Участок 2' : 'Выбери точку');
    byId('compare-result').hidden = !second;
    byId('compare-exports').hidden = !second;
    byId('compare-note').hidden = Boolean(second);
    if (second) {
      const a = new Map(geostartPdf.commonMetrics(exportRecord(first)));
      const b = new Map(geostartPdf.commonMetrics(exportRecord(second)));
      rows('compare-list', comparisonRows.map((label) => [label, a.get(label), b.get(label)]));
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
    byId('what-if').open = false;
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

  function exportRecord(record, withScenario = false) {
    const calculation = withScenario ? record.scenario : null;
    return {...record, economics: calculation ?? record.economics, snapshot: getMetrics(record),
      request: calculation ? record.scenarioRequest : record.request,
      scenarioLabel: calculation ? record.scenarioLabel : null};
  }

  async function prepareBusinessPlan(record, withScenario) {
    const calculation = exportRecord(record, withScenario);
    if (calculation.economics && calculation.request) {
      calculation.sensitivity = await geostartApi.sensitivity({...calculation.request, shift_share: sensitivityShift})
        .catch(() => null);
    }
    return geostartPdf.businessPlan(calculation, calculation.economics);
  }

  function fileName(record) {
    return record.name?.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/gu, '').toLocaleLowerCase('ru') || 'location';
  }

  async function download(record, button, {other = null, withScenario = false} = {}) {
    if (!record) return;
    button.disabled = true;
    set('report-action-status', 'Готовим PDF');
    try {
      loaders ??= library('vendor/pdfmake.min.js').then(() => library('vendor/vfs_fonts.js')).catch((error) => {
        loaders = null;
        throw error;
      });
      const [definition] = await Promise.all([
        other ? geostartPdf.comparison(exportRecord(record), exportRecord(other)) : prepareBusinessPlan(record, withScenario),
        loaders,
      ]);
      const name = other ? 'geostart-comparison-' + fileName(record) + '-' + fileName(other) :
        'geostart-' + fileName(record);
      await window.pdfMake.createPdf(definition).download(name + '.pdf');
      set('report-action-status', 'PDF готов');
    } catch {
      set('report-action-status', 'Не удалось сохранить PDF');
    } finally { button.disabled = false; }
  }

  for (const tab of tabs) tab.addEventListener('click', () => showPane(tab.dataset.reportTab));
  byId('finance-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!first?.detail && !first?.economics) return;
    const area = byId('area').valueAsNumber;
    const rate = byId('rent').valueAsNumber;
    const record = first;
    const terms = area > 0 || rate > 0 ? {area: area > 0 ? area : undefined, rate: rate > 0 ? rate : undefined} : null;
    if (record.point) {
      const editId = ++editRevision;
      set('finance-status', 'Пересчитываем финансовую модель…');
      const premises = {};
      if (terms?.area != null && terms.area !== record.defaultArea) premises.area_m2 = terms.area;
      if (terms?.rate != null && terms.rate !== record.defaultRent) premises.rent_rub_m2_month = terms.rate;
      const live = await fetchLive(record.point, premises);
      if (first !== record || editId !== editRevision) return;
      if (!live.economics) { set('finance-status', live.errors.join(' ')); return; }
      Object.assign(record, live, {scenario: null});
    } else if (terms && !(terms.area > 0 && terms.rate > 0)) {
      set('finance-status', 'Укажите площадь и ставку аренды.');
      return;
    }
    record.terms = terms;
    display(first);
    if (comparing) updateComparison();
    set('finance-status', first.terms ? 'Аренда и связанные показатели пересчитаны.' : 'Восстановлены значения модели.');
  });
  byId('what-if-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const record = first;
    if (!record?.economics || !byId('finance-form').reportValidity()) return;
    const editId = ++editRevision;
    const change = byId('check-change').valueAsNumber || 0;
    const loanShare = byId('loan-share').valueAsNumber;
    const base = record.economics.demand.revenue_steady_month;
    const premises = {...record.request.premises};
    const area = byId('area').valueAsNumber;
    const rent = byId('rent').valueAsNumber;
    if (area > 0 || modelArea(record)) premises.area_m2 = area > 0 ? area : modelArea(record);
    if (rent > 0 || modelRent(record)) premises.rent_rub_m2_month = rent > 0 ? rent : modelRent(record);
    const scenarioRequest = {...record.request, premises};
    if (change) {
      const revenue = Object.fromEntries(Object.entries(base).map(([key, value]) => [key, value * (1 + change / 100)]));
      scenarioRequest.demand = {source: 'revenue', revenue_month: revenue, provider: 'Сценарий изменения среднего чека'};
    }
    if (Number.isFinite(loanShare)) {
      scenarioRequest.financing = {...record.request.financing, loan_amount_rub: null, loan_share: loanShare / 100};
    }
    set('scenario-status', 'Пересчитываем сценарий…');
    try {
      const scenario = await geostartApi.economics(scenarioRequest);
      if (first !== record || editId !== editRevision) return;
      const currentRevenue = scenario.demand.revenue_steady_month.p50;
      const notes = [];
      if (change) {
        const shift = `${change > 0 ? '+' : ''}${percentFormat.format(change)}%`;
        notes.push(`Средний чек ${shift}. Выручка изменилась с ${rubles(base.p50)} до ${rubles(currentRevenue)}.`);
      }
      if (Number.isFinite(loanShare)) {
        notes.push(loanShare > 0 ? `Кредит покрывает ${percent(loanShare / 100)} вложений.` : 'Сценарий рассчитан без кредита.');
      }
      const scenarioLabel = notes.join(' ') || 'Параметры помещения учтены в сценарии.';
      Object.assign(record, {scenario, scenarioRequest, scenarioLabel});
      displayMoney(record);
      if (activePane === 'season') displaySeason(record);
      set('scenario-status', scenarioLabel);
    } catch (error) {
      if (first === record && editId === editRevision) set('scenario-status', error.message);
    }
  });
  byId('what-if-form').addEventListener('reset', () => {
    if (!first?.economics) return;
    editRevision += 1;
    first.scenario = null;
    displayPremises(first);
    displayMoney(first);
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
  byId('download-action').addEventListener('click', (event) => {
    if (comparing && !second) {
      set('report-action-status', 'Выберите второй адрес для сравнения.');
      return;
    }
    download(first, event.currentTarget, {other: comparing ? second : null, withScenario: !comparing});
  });
  byId('export-first').addEventListener('click', (event) => download(first, event.currentTarget));
  byId('export-second').addEventListener('click', (event) => download(second, event.currentTarget));
  return {open, close, fetchLive, current: () => first};
})();
