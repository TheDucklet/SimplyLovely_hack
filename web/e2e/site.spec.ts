import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

async function selectAddress(page: Page, query: string): Promise<string> {
  await page.locator('#address').fill(query);
  const suggestion = page.getByRole('option').first();
  await expect(suggestion).toBeVisible();
  const address = await suggestion.innerText();
  await suggestion.click();
  return address;
}

async function downloadPdf(page: Page, selector: string, fileName: RegExp): Promise<number> {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator(selector).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(fileName);
  const pdf = await readFile(await download.path());
  expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  return pdf.length;
}

test('Снимок открывает отчёты и скачивает общий PDF и два черновика', async ({ page }) => {
  await page.route('**/api/v1/health', (route) => route.fulfill({ status: 503 }));
  await page.goto('/');
  await expect(page).toHaveTitle('ГеоСтарт · Карта для бизнеса');
  await expect(page.getByRole('button', { name: 'Меню', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Прибыль', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('#map-loading')).toBeHidden();
  await expect(page.locator('#data-mode')).toHaveText('Снимок данных от 20.11.2026');
  await expect(page.locator('#data-mode')).toBeVisible();
  await expect(page.locator('#live-map')).toBeHidden();

  const firstAddress = await selectAddress(page, 'Красная площадь');
  await expect(page.locator('#report-title')).toHaveText(firstAddress);
  for (const tab of ['summary', 'finance', 'place', 'season']) {
    await page.locator(`#tab-${tab}`).click();
    await expect(page.locator(`#${tab}-pane`)).toBeVisible();
  }
  await expect(page.locator('#season-status')).toContainText('доступен в живом расчёте');

  await page.getByRole('button', { name: 'Сравнить адреса' }).click();
  const secondAddress = await selectAddress(page, 'Тверская улица');
  expect(secondAddress).not.toBe(firstAddress);
  await expect(page.locator('#compare-first')).toHaveText(firstAddress);
  await expect(page.locator('#compare-second')).toHaveText(secondAddress);
  await downloadPdf(page, '#download-action', /^geostart-comparison-.+\.pdf$/u);
  for (const number of [1, 2]) {
    await downloadPdf(
      page,
      number === 1 ? '#export-first' : '#export-second',
      /^geostart-(?!comparison-).+\.pdf$/u,
    );
  }
});

const city = {
  code: 'moscow',
  name: 'Москва',
  center: [55.7558, 37.6176],
  zoom: 11,
};
const address = {
  address: 'Тверская улица, 7',
  lat: 55.758287,
  lon: 37.609908,
};
const secondAddress = { address: 'Арбат, 12', lat: 55.7502, lon: 37.5996 };
const outsideRentSnapshot = { address: 'Профсоюзная улица, 100', lat: 55.642, lon: 37.526 };
const profitable = {
  h3: '8911aa7a2c3ffff',
  populated: true,
  revenue_p50: 820000,
  profit_p50: 41000,
  payback_months_p50: 31.5,
};
const liveReport = {
  location: address,
  revenue_month: { p10: 610000, p50: 820000, p90: 1020000 },
  costs_month: {
    rent: 85000,
    payroll: 382000,
    cogs: 182000,
    taxes: 45000,
    other: 12000,
    total: 706000,
  },
  profit_month_p50: 41000,
  risk_level: 'medium',
  payback_months_p50: 31.5,
  capex_rub_p50: 460000,
  factors: [
    { code: 'workers', name: 'Рабочие места', value: 325.5, unit: 'мест', effect_rub: 40000 },
    { code: 'residents', name: 'Жители', value: 3089.7, unit: 'чел.', effect_rub: 20000 },
    { code: 'cafes', name: 'Кофейни', value: 14, unit: 'шт.', effect_rub: -38000 },
    { code: 'stops', name: 'Остановки', value: 2, unit: 'шт.', effect_rub: 50 },
  ],
  competitors: [{ name: 'Кофейня по соседству', distance_m: 82 }],
  assumptions: [
    { name: 'Индексация аренды', value: 0.065, unit: 'доля в год', source: null },
    { name: 'Коэффициент', value: 1.2, unit: 'раз', source: null },
  ],
};

async function fixture(name: string) {
  return JSON.parse(await readFile(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
}

test('Живая карта показывает ячейки, карточку конкурента и пересчитывает сценарий', async ({
  page,
}) => {
  const expectedCompetitor = {
    name: 'Кофейня у площади',
    brand: 'Кофе',
    lat: city.center[0],
    lon: city.center[1],
    source: 'osm',
  };
  const base = await fixture('economics');
  base.demand.district = 'Тверской';
  base.metrics.payback_months.p50 = 21;
  Object.assign(base.metrics.payback_horizons[0], {
    share_paid: 0.605,
    payback_months_when_paid: { p10: 5, p50: 11, p90: 18 },
  });
  const rent = base.assumptions.find(({ name }: { name: string }) =>
    name.startsWith('Ставка аренды'),
  );
  Object.assign(rent, { name: 'Ставка аренды района Тверской', value: 12355 });
  const changed = await fixture('economics-plus-ten');
  const financed = structuredClone(changed);
  financed.credit.amount = 500000;
  financed.monthly[0].dscr = 0.9;
  financed.monthly[1].dscr = 1.4;
  const sensitivity = await fixture('sensitivity');
  const responses: Record<string, unknown> = {
    '/api/v1/health': {
      status: 'ok',
      mode: 'data',
      data_version: '2026-12-03',
    },
    '/api/v1/cities': [city],
    '/api/v1/hexes': {
      items: [
        profitable,
        {
          ...profitable,
          h3: '8911aa7a2d3ffff',
          profit_p50: -14000,
          payback_months_p50: null,
        },
        { ...profitable, h3: '8911aa7a2c7ffff', populated: false },
      ],
    },
    '/api/v1/competitors': [expectedCompetitor],
    '/api/v1/search': [address],
    '/api/v1/report': liveReport,
    '/api/v2/norms/coffee': {
      niche_norms: [
        { code: 'seasonality', source: null },
        { code: 'ramp_up_share', value: [0.35, 0.65, 0.95, 1] },
      ],
    },
    '/api/v2/sensitivity': sensitivity,
  };
  await page.route('**/basemap/style.json', (route) =>
    route.fulfill({
      json: {
        version: 8,
        sources: {},
        layers: [{ id: 'background', type: 'background' }],
      },
    }),
  );
  await page.route('**/data/rent-moscow.js', (route) => {
    const snapshot = {
      districts: {
        Тверской: {
          type: 'center',
          p10: 3958,
          p50: 12355,
          p90: 19499,
          count: 27,
          date: '2026-10',
          note: '',
          source: 'https://www.cian.ru/',
        },
      },
      offers: [
        { address: 'Дальнее объявление', lat: address.lat + 0.04 },
        { address: 'Второе ближайшее', lat: address.lat + 0.023 },
        { address: 'Первое ближайшее', lat: address.lat + 0.003 },
      ].map((offer) => ({ ...offer, lon: address.lon, area: 55, rate: 4000, date: '2026-12-06' })),
    };
    return route.fulfill({
      contentType: 'text/javascript',
      body: `export default ${JSON.stringify(snapshot)};`,
    });
  });
  let releaseBoundaryResponse!: () => void;
  const boundaryGate = new Promise<void>((resolve) => {
    releaseBoundaryResponse = resolve;
  });
  await page.route('**/data/boundaries.json', async (route) => {
    await boundaryGate;
    await route.fulfill({ status: 404 });
  });
  const requests: {
    demand: { source: string; revenue_month?: { p50: number } };
    premises: { rent_rub_m2_month?: number };
    financing?: { loan_share: number };
  }[] = [];
  await page.route('**/api/**', (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === '/api/v1/search' && url.searchParams.get('q')?.includes('Арбат'))
      return route.fulfill({ json: [secondAddress] });
    if (path === '/api/v1/search' && url.searchParams.get('q')?.includes('Профсоюзная'))
      return route.fulfill({ json: [outsideRentSnapshot] });
    if (path === '/api/v2/economics') {
      const request = route.request().postDataJSON();
      requests.push(request);
      if (request.demand.lat === secondAddress.lat) return route.fulfill({ json: changed });
      return route.fulfill({
        json:
          request.financing?.loan_share > 0
            ? financed
            : request.demand.source === 'revenue'
              ? changed
              : base,
      });
    }
    return route.fulfill({ json: responses[path] });
  });

  const map = page.locator('#live-map');
  const boundaryRequest = page.waitForRequest('**/data/boundaries.json');
  const boundaryResponse = page.waitForResponse('**/data/boundaries.json');
  try {
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await boundaryRequest;
    await expect(page.locator('#data-mode')).toHaveText('Живой расчёт');
    await expect(page.locator('#data-mode')).toBeVisible();
    await expect(page.locator('#map-loading')).toBeHidden();
    await expect(map).toHaveAttribute('data-visible-cells', '2');
  } finally {
    releaseBoundaryResponse();
  }
  expect((await boundaryResponse).status()).toBe(404);
  await expect(page.locator('#data-mode')).toHaveText('Живой расчёт');
  await expect(map.locator('.maplibregl-canvas')).toBeVisible();
  await expect(map).toHaveAttribute('data-visible-cells', '2');
  await page.getByLabel('Только окупаемые места').check();
  await expect(map).toHaveAttribute('data-visible-cells', '1');
  await page.getByRole('button', { name: 'Конкуренты', exact: true }).click();
  const box = (await map.boundingBox())!;
  await expect(async () => {
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(page.getByRole('heading', { name: expectedCompetitor.name })).toBeVisible({
      timeout: 500,
    });
  }).toPass({ timeout: 6000 });
  await expect(page.getByText('Бренд · Кофе')).toBeVisible();
  await expect(page.getByText('Источник · OpenStreetMap')).toBeVisible();

  await selectAddress(page, address.address);
  await expect(page.locator('#report-title')).toHaveText(address.address);
  const payback =
    'Окупается в 60,5% сценариев за 36 мес. Медиана срока 21 мес., среди окупившихся – 11 мес.';
  await expect(page.locator('#report-payback')).toHaveText(payback);
  await expect(page.locator('#top-factor-list li')).toHaveCount(3);
  await expect(page.locator('#top-factor-list')).toContainText('Рабочие места · 326 мест');
  await expect(page.locator('#top-factor-list')).toContainText('Жители · 3 090 чел.');
  await page.getByRole('button', { name: 'Место', exact: true }).click();
  await expect(page.locator('#district-rent-list')).toContainText('Тверской');
  await expect(page.locator('#district-rent-list')).toContainText('Число объявлений27');
  await expect(page.locator('#nearby-rent-caption')).toHaveText(
    'Снимок на 06.12.2026, демонстрация',
  );
  await expect(page.locator('#nearby-rent-list li')).toHaveCount(2);
  await expect(page.locator('#nearby-rent-list li').first()).toContainText('Первое ближайшее');
  await expect(page.locator('#nearby-rent-list')).not.toContainText('Дальнее объявление');
  await expect(page.locator('#competitor-list')).toContainText('Кофейня по соседству82 м');
  await expect(page.locator('#assumption-list')).toContainText('Индексация аренды6,5% в год');
  await expect(page.locator('#assumption-list')).toContainText('Коэффициент1,20 раз');
  await page.getByRole('button', { name: 'Сезонность', exact: true }).click();
  await expect(page.locator('#season-status')).toHaveText('Сезонность не подтверждена источником.');
  await expect(page.locator('#season-monthly svg path')).toHaveCount(3);
  await expect(page.locator('#season-cash .season-lowest')).toBeVisible();
  await expect(page.locator('#season-dscr')).toBeHidden();
  const firstMonth = base.monthly[0];
  const firstExpenses = Math.round(firstMonth.revenue - firstMonth.net_profit)
    .toLocaleString('ru-RU')
    .replace(/\s/gu, ' ');
  await expect(page.locator('#season-monthly circle.expenses title').first()).toHaveText(
    `Месяц 1 · ${firstExpenses} ₽`,
  );
  await page.getByRole('button', { name: 'После выхода на план' }).click();
  await expect(page.locator('#season-monthly circle.income title').first()).toContainText(
    'Месяц 4 ·',
  );
  await page.locator('#tab-finance').click();
  await expect(page.locator('#finance-list')).toContainText(payback);
  await expect(page.locator('#economics-list')).toContainText('Окупится за 36 мес.60,5% сценариев');
  await expect(page.locator('#economics-list')).toContainText('Окупится за 60 мес.47,0% сценариев');
  await expect(page.locator('#cost-note')).toContainText('Расходы типичного сценария');
  await page.getByText('Что если', { exact: true }).click();
  await expect(page.locator('#rent')).toHaveValue('12355');
  await page.locator('#rent').fill('12000');
  await page.getByLabel('Изменение среднего чека, %').fill('10');
  await page.getByLabel('Доля кредита во вложениях, %').fill('50');
  await page.getByRole('button', { name: 'Рассчитать сценарий' }).click();
  await expect(page.locator('#scenario-status')).toContainText('Выручка изменилась');
  expect(requests.map(({ demand }) => demand.source)).toEqual(['geostart', 'revenue']);
  expect(requests[1].premises.rent_rub_m2_month).toBe(12000);
  expect(requests[1].financing?.loan_share).toBe(0.5);
  expect(requests[1].demand.revenue_month?.p50).toBeCloseTo(
    base.demand.revenue_steady_month.p50 * 1.1,
  );
  await page.getByRole('button', { name: 'Сезонность', exact: true }).click();
  await expect(page.locator('#season-dscr')).toBeVisible();
  await expect(page.locator('#season-dscr')).toContainText('Порог 1,25');
  await expect(page.locator('#season-dscr circle.income title').first()).toContainText('0,90');
  const sensitivityRequest = page.waitForRequest('**/api/v2/sensitivity');
  expect(
    await downloadPdf(page, '#download-action', /^geostart-(?!comparison-).+\.pdf$/u),
  ).toBeGreaterThan(40 * 1024);
  const exportRequest = (await sensitivityRequest).postDataJSON();
  expect(exportRequest.shift_share).toBe(0.2);
  expect(exportRequest.demand.source).toBe('revenue');
  expect(exportRequest.financing.loan_share).toBe(0.5);
  expect(exportRequest.demand.revenue_month.p50).toBeCloseTo(
    base.demand.revenue_steady_month.p50 * 1.1,
  );

  await page.locator('#tab-finance').click();
  await page.getByRole('button', { name: 'Вернуть исходный расчёт' }).click();
  await expect(page.locator('#rent')).toHaveValue('12355');
  await expect(page.locator('#loan-share')).toHaveValue('');
  await expect(page.locator('#scenario-status')).toContainText('Восстановлен исходный расчёт');

  await page.getByRole('button', { name: 'Сравнить адреса' }).click();
  await selectAddress(page, secondAddress.address);
  const npv = page.getByRole('row', { name: /^NPV, p50/u });
  const expectedNpv = new Intl.NumberFormat('ru-RU', {
    maximumFractionDigits: 0,
  })
    .format(base.metrics.npv.p50)
    .replace(/\s/gu, ' ');
  await expect(npv.getByRole('cell').first()).toHaveText(expectedNpv + ' ₽');
  await downloadPdf(page, '#download-action', /^geostart-comparison-.+\.pdf$/u);
  await page.getByRole('button', { name: 'Закрыть отчёт' }).click();
  await selectAddress(page, outsideRentSnapshot.address);
  await expect(page.locator('#report-title')).toHaveText(outsideRentSnapshot.address);
  await page.getByRole('button', { name: 'Место', exact: true }).click();
  await expect(page.locator('#nearby-rent-empty')).toHaveText(
    'Рядом с адресом предложений в снимке нет, снимок охватывает Люблино, Марьино, Митино, Отрадное и Таганский район.',
  );
  await expect(page.locator('#nearby-rent-list li')).toHaveCount(0);
});

test('Кредитный специалист проверяет бизнес-план заёмщика', async ({ page }) => {
  const base = await fixture('economics');
  const check = await fixture('credit-check');
  const products = await fixture('credit-products');
  const responses: Record<string, unknown> = {
    '/api/v1/health': {
      status: 'ok',
      mode: 'data',
      data_version: '2026-12-03',
    },
    '/api/v1/cities': [city],
    '/api/v1/hexes': { items: [profitable] },
    '/api/v1/competitors': [],
    '/api/v1/search': [address],
    '/api/v1/report': liveReport,
    '/api/v2/economics': base,
    '/api/v2/credit-products': products,
    '/api/auth/me': {
      mode: 'oidc',
      name: 'Кредитный специалист',
      roles: ['credit_officer'],
      permissions: ['credit_check', 'location_report', 'view_map'],
      logout_url: '/api/auth/logout',
    },
  };
  await page.route('**/basemap/style.json', (route) =>
    route.fulfill({
      json: {
        version: 8,
        sources: {},
        layers: [{ id: 'background', type: 'background' }],
      },
    }),
  );
  let plan: { economics: { city: string }; plan: Record<string, unknown> } | undefined;
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/v2/credit-check') {
      plan = route.request().postDataJSON();
      return route.fulfill({ json: check });
    }
    return route.fulfill({ json: responses[path] });
  });

  await page.goto('/');
  await expect(page.locator('#data-mode')).toHaveText('Живой расчёт');
  await page.getByRole('button', { name: 'Меню', exact: true }).click();
  await expect(page.getByRole('link', { name: /Выйти · Кредитный специалист/ })).toBeVisible();
  await page.keyboard.press('Escape');

  await selectAddress(page, address.address);
  await page
    .getByRole('group', { name: 'Раздел отчёта' })
    .getByRole('button', { name: 'Проверить заявку на кредит' })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Проверка бизнес-плана' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Выручка в месяц, ₽').fill('920000');
  await dialog.getByLabel('Вложения, ₽').fill('3200000');
  await dialog.getByLabel('Окупаемость, мес.').fill('30');
  await dialog.getByLabel('Сумма, ₽').fill('100000');
  await dialog.getByLabel('Продукт').selectOption('vtb_express');
  await dialog.getByLabel('Ставка, % годовых').fill('26');
  await dialog.getByRole('button', { name: 'Проверить план' }).click();

  await expect(dialog.locator('#credit-verdict')).toHaveText('План не подтверждается моделью');
  await expect(dialog.locator('#credit-checks tr')).toHaveCount(3);
  await expect(dialog.locator('#credit-loan')).toContainText('Сценарии с DSCR не ниже 1,25');
  await expect(dialog.locator('#credit-loan')).toContainText('38,0%');
  expect(plan?.economics.city).toBe('moscow');
  expect(plan?.plan).toMatchObject({
    revenue_month_rub: 920000,
    capex_rub: 3200000,
    payback_months: 30,
    loan_amount_rub: 100000,
    product: 'vtb_express',
    rate_annual: 0.26,
    business_age_months: 0,
  });
});

test('Гость видит вход для сотрудника банка без проверки заявки', async ({ page }) => {
  await page.route('**/basemap/style.json', (route) =>
    route.fulfill({
      json: {
        version: 8,
        sources: {},
        layers: [{ id: 'background', type: 'background' }],
      },
    }),
  );
  const responses: Record<string, unknown> = {
    '/api/v1/health': {
      status: 'ok',
      mode: 'data',
      data_version: '2026-12-03',
    },
    '/api/v1/cities': [city],
    '/api/v1/hexes': { items: [profitable] },
    '/api/v1/competitors': [],
    '/api/auth/me': {
      mode: 'oidc',
      name: 'Гость',
      roles: ['guest'],
      permissions: ['location_report', 'view_map'],
      logout_url: null,
    },
  };
  await page.route('**/api/**', (route) =>
    route.fulfill({ json: responses[new URL(route.request().url()).pathname] }),
  );
  await page.goto('/');
  await expect(page.locator('#data-mode')).toHaveText('Живой расчёт');
  await page.getByRole('button', { name: 'Меню', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Вход для сотрудника банка' })).toHaveAttribute(
    'href',
    '/api/auth/login?next=/',
  );
  await expect(page.locator('#credit-action')).toBeHidden();
});
