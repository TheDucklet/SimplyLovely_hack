const creditView = (() => {
  const byId = (id) => document.getElementById(id);
  const money = new Intl.NumberFormat('ru-RU', {maximumFractionDigits: 0});
  const rubles = (value) => value == null ? '—' : `${money.format(Math.round(value))} ₽`;
  const months = (value) => value == null ? 'не окупается' : `${money.format(Math.round(value))} мес.`;
  const percent = (share) => `${(share * 100).toFixed(1).replace('.', ',')}%`;
  const ratio = new Intl.NumberFormat('ru-RU', {minimumFractionDigits: 2, maximumFractionDigits: 2});
  const verdicts = {
    confirmed: 'План подтверждается моделью',
    needs_review: 'План требует дополнительной проверки',
    not_confirmed: 'План не подтверждается моделью',
  };
  const positions = {below: 'ниже p10', within: 'в диапазоне', above: 'выше p90'};
  const dialog = byId('credit');
  const form = byId('credit-form');
  const action = byId('credit-action');
  let products = [];
  let record = null;
  let revision = 0;

  function value(id) {
    const number = byId(id).valueAsNumber;
    return Number.isNaN(number) ? null : number;
  }

  function format(check, amount) {
    return check.code === 'payback_months' ? months(amount) : rubles(amount);
  }

  function cell(row, text, className) {
    const item = document.createElement('td');
    item.textContent = text;
    if (className) item.className = className;
    row.append(item);
  }

  function rows(id, data) {
    byId(id).replaceChildren(...data.map(([name, text]) => {
      const row = document.createElement('tr');
      const title = document.createElement('th');
      title.scope = 'row';
      title.textContent = name;
      row.append(title);
      cell(row, text);
      return row;
    }));
  }

  function showProduct() {
    const product = products.find(({code}) => code === byId('plan-product').value);
    byId('plan-rate').placeholder = product ? String(product.rate_annual.value * 100).replace('.', ',') : 'по модели';
    byId('plan-term').placeholder = product ? String(product.max_term_months.value) : 'по модели';
    byId('credit-hint').textContent = product
      ? `${product.name} · до ${rubles(product.max_amount_rub.value)}, до ${product.max_term_months.value} мес., ` +
        `бизнесу от ${product.min_business_age_months.value} мес. · ${product.rate_annual.note}`
      : 'Ставка и срок берутся из условий модели, если их не указать.';
  }

  function open() {
    record = reportView.current();
    if (!record?.request) return;
    revision += 1;
    const economics = record.economics;
    byId('credit-place').textContent = [record.name, record.cityName, record.nicheName].filter(Boolean).join(' · ');
    byId('plan-revenue').placeholder = economics ? `модель ${money.format(Math.round(economics.demand.revenue_steady_month.p50))}` : '';
    byId('plan-capex').placeholder = economics ? `модель ${money.format(Math.round(economics.investment.capex))}` : '';
    byId('plan-payback').placeholder = economics?.metrics.payback_months.p50 != null
      ? `модель ${Math.round(economics.metrics.payback_months.p50)}` : '';
    byId('credit-status').textContent = '';
    byId('credit-result').hidden = true;
    showProduct();
    dialog.showModal();
    byId('plan-revenue').focus();
  }

  function display(report) {
    const verdict = byId('credit-verdict');
    verdict.textContent = verdicts[report.verdict];
    verdict.dataset.verdict = report.verdict;
    byId('credit-checks').replaceChildren(...report.checks.map((check) => {
      const row = document.createElement('tr');
      if (check.risk_flag) row.dataset.risk = 'true';
      const title = document.createElement('th');
      title.scope = 'row';
      title.textContent = check.name;
      row.append(title);
      cell(row, format(check, check.plan_value));
      cell(row, `${format(check, check.model.p10)} – ${format(check, check.model.p90)}`);
      const place = check.percentile == null ? positions[check.status] :
        `${positions[check.status]}, ${Math.round(check.percentile)}-й перцентиль`;
      cell(row, check.risk_flag ? `${place}, оптимистичнее модели` : place, 'credit-place-cell');
      return row;
    }));
    const {credit, metrics} = report.economics;
    rows('credit-loan', [
      ['Запрошенный кредит', rubles(report.loan_amount_rub)],
      ['Предельный кредит по модели, медиана', rubles(report.max_loan_rub.p50)],
      [`Сценарии с DSCR не ниже ${ratio.format(credit.dscr_threshold)}`, percent(report.probability_dscr_ok)],
      ...(report.loan_amount_rub > 0 ? [['Первый платёж', rubles(credit.first_payment)],
        ['Ставка и срок расчёта', `${percent(credit.rate_annual)}, ${credit.term_months} мес.`]] : []),
      ['NPV проекта, медиана', rubles(metrics.npv.p50)],
    ]);
    byId('credit-summary').replaceChildren(...report.summary.map((line) => {
      const item = document.createElement('li');
      item.textContent = line;
      return item;
    }));
    byId('credit-result').hidden = false;
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!record?.request) return;
    const checkId = ++revision;
    const rate = value('plan-rate');
    const plan = {
      revenue_month_rub: value('plan-revenue'),
      capex_rub: value('plan-capex'),
      payback_months: value('plan-payback'),
      loan_amount_rub: value('plan-loan'),
      rate_annual: rate == null ? null : rate / 100,
      term_months: value('plan-term'),
      product: byId('plan-product').value || null,
      business_age_months: value('plan-age') ?? 0,
    };
    byId('credit-submit').disabled = true;
    byId('credit-status').textContent = 'Проверяем план по модели…';
    try {
      const report = await geostartApi.creditCheck({economics: record.request, plan});
      if (checkId !== revision) return;
      byId('credit-status').textContent = '';
      display(report);
      byId('credit-verdict').scrollIntoView({block: 'nearest'});
    } catch (error) {
      if (checkId === revision) byId('credit-status').textContent = error.message;
    } finally {
      if (checkId === revision) byId('credit-submit').disabled = false;
    }
  });
  byId('plan-product').addEventListener('change', showProduct);
  action.addEventListener('click', open);
  dialog.addEventListener('close', () => { revision += 1; action.focus(); });

  async function init() {
    let user;
    try {
      user = await geostartApi.me();
    } catch {
      return;
    }
    const allowed = user.permissions.includes('credit_check');
    const staffLink = byId('staff-login');
    if (user.logout_url) {
      staffLink.href = user.logout_url;
      staffLink.lastChild.textContent = ` Выйти · ${user.name}`;
      staffLink.hidden = false;
    } else if (!allowed && user.mode === 'oidc') {
      staffLink.hidden = false;
    }
    if (!allowed) return;
    action.hidden = false;
    try {
      products = await geostartApi.creditProducts();
    } catch {
      products = [];
    }
    byId('plan-product').append(...products.map(({code, name}) => new Option(name, code)));
    showProduct();
  }

  return {init};
})();
