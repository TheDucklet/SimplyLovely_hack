import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';

const addressA = 'Профсоюзная улица, 100';
const addressB = 'Тверская застава, 4';
const startupTimeout = 20000;
const checkIncrease = 10;
const healthPath = '/api/v1/health';
const locationPath = '/api/v1/report';
const economicsPath = '/api/v2/economics';
const userPath = '/api/auth/me';
const creditPath = '/api/v2/credit-check';
const creditProduct = 'ВТБ, экспресс-кредит для малого бизнеса';
const creditPlan = {
  revenue_month_rub: 2_000_000,
  capex_rub: 2_000_000,
  payback_months: 18,
  loan_amount_rub: 2_000_000,
  product: 'vtb_express',
  business_age_months: 24,
};
const pdfSignature = '%PDF-';
const pdfTrailer = '%%EOF';
const rubles = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });

function apiResponse(page: Page, path: string, method: 'GET' | 'POST' = 'POST') {
  return page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === path && response.request().method() === method,
    { timeout: startupTimeout },
  );
}

async function selectOption(page: Page, field: string, option: string): Promise<void> {
  await page.getByRole('combobox', { name: new RegExp(`^${field}(?::|$)`, 'u') }).click();
  await page
    .getByRole('listbox', { name: field, exact: true })
    .getByRole('option', { name: option, exact: true })
    .click();
}

async function selectAddress(page: Page, address: string) {
  await page.locator('#address').fill(address);
  const option = page
    .getByRole('listbox', { name: 'Адреса' })
    .getByRole('option', { name: address, exact: true });
  await expect(option).toBeVisible({ timeout: startupTimeout });
  const [location, economics] = await Promise.all([
    apiResponse(page, locationPath),
    apiResponse(page, economicsPath),
    option.click(),
  ]);
  expect(location.ok(), 'API отчёта по месту').toBe(true);
  expect(economics.ok(), 'API финансовой модели').toBe(true);
  const request = economics.request().postDataJSON();
  expect(request).toMatchObject({
    city: 'moscow',
    niche: 'coffee',
    demand: { source: 'geostart' },
  });
  const report = await economics.json();
  return { demand: request.demand, revenue: Number(report.demand.revenue_steady_month.p50) };
}

test('Сценарий показа на двух кофейнях Москвы и проверка заявки', async ({ page }, testInfo) => {
  const timings: Record<string, number> = {};
  const observations: Record<string, number | string> = {};

  function measuredStep<T>(name: string, run: () => Promise<T>): Promise<T> {
    return test.step(name, async () => {
      const start = performance.now();
      try {
        return await run();
      } finally {
        timings[name] = Math.round(performance.now() - start);
      }
    });
  }

  try {
    await measuredStep('Открыть живую карту', async () => {
      const [health, response] = await Promise.all([
        apiResponse(page, healthPath, 'GET'),
        page.goto('./', { waitUntil: 'domcontentloaded', timeout: startupTimeout }),
      ]);
      expect(response?.ok()).toBe(true);
      expect(health.ok(), 'API состояния стенда').toBe(true);
      expect(await health.json()).toMatchObject({ status: 'ok', mode: 'data' });
      await expect(page.locator('#data-mode')).toHaveText('Живой расчёт', {
        timeout: startupTimeout,
      });
      await expect(page.locator('#live-map canvas')).toBeVisible({ timeout: startupTimeout });
    });

    await measuredStep('Выбрать Москву и кофейню', async () => {
      await selectOption(page, 'Город', 'Москва');
      await selectOption(page, 'Ниша бизнеса', 'Кофейня');
    });

    await measuredStep('Проверить фильтр окупаемых мест', async () => {
      const layer = page.getByRole('button', { name: 'Окупаемость', exact: true });
      await layer.click();
      await expect(layer).toHaveAttribute('aria-pressed', 'true');
      const filter = page.getByRole('checkbox', { name: 'Только окупаемые места' });
      await expect(filter).not.toBeChecked();
      const cellCount = async () =>
        Number(await page.locator('#live-map').getAttribute('data-visible-cells'));
      await expect.poll(cellCount, { timeout: startupTimeout }).toBeGreaterThan(0);
      const before = await cellCount();
      await filter.check();
      await expect.poll(cellCount).toBeLessThan(before);
      const after = await cellCount();
      expect(after).toBeGreaterThan(0);
      observations.visibleCellsBefore = before;
      observations.visibleCellsAfter = after;
    });

    const baseRevenue = await measuredStep('Найти адрес А и открыть отчёт', async () => {
      const { revenue } = await selectAddress(page, addressA);
      await expect(page.getByRole('heading', { name: addressA, exact: true })).toBeVisible();
      expect(revenue).toBeGreaterThan(0);
      return revenue;
    });

    await measuredStep('Пересчитать средний чек на +10%', async () => {
      const moneyTab = page.getByRole('button', { name: 'Деньги', exact: true });
      await expect(moneyTab, 'На стенде должна быть вкладка «Деньги» из Д6').toBeVisible();
      await moneyTab.click();
      await page.getByText('Что если', { exact: true }).click();
      await page.getByLabel('Изменение среднего чека, %').fill(String(checkIncrease));
      const [response] = await Promise.all([
        apiResponse(page, economicsPath),
        page.getByRole('button', { name: 'Рассчитать сценарий', exact: true }).click(),
      ]);
      expect(response.ok()).toBe(true);
      const { demand } = response.request().postDataJSON();
      expect(demand.source).toBe('revenue');
      expect(demand.revenue_month.p50).toBeCloseTo(baseRevenue * (1 + checkIncrease / 100));
      const report = await response.json();
      const recalculatedRevenue = Number(report.demand.revenue_steady_month.p50);
      expect(recalculatedRevenue).toBeGreaterThan(baseRevenue);
      await expect(page.locator('#scenario-status')).toContainText('Выручка изменилась');
      const revenueCell = page
        .locator('#economics-list')
        .getByRole('row')
        .filter({ has: page.getByRole('rowheader', { name: 'Выручка в месяц', exact: true }) })
        .getByRole('cell');
      await expect(revenueCell).toHaveText(`${rubles.format(recalculatedRevenue)} ₽`);
    });

    await measuredStep('Открыть графики сезонности', async () => {
      await page.getByRole('button', { name: 'Сезонность', exact: true }).click();
      const operating = page.getByRole('img', { name: 'Выручка, расходы и прибыль' });
      const cash = page.getByRole('img', { name: 'Накопленный денежный поток' });
      await expect(operating).toBeVisible();
      await expect(cash).toBeVisible();
      await expect(operating.locator('path[d]:not([d=""])')).toHaveCount(3);
      await expect(cash.locator('path[d]:not([d=""])')).toHaveCount(1);
    });

    await measuredStep('Скачать и проверить PDF', async () => {
      const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: startupTimeout }),
        page.getByRole('button', { name: 'Скачать черновик бизнес-плана в PDF' }).click(),
      ]);
      expect(download.suggestedFilename()).toMatch(/^geostart-.+\.pdf$/u);
      const contents = await readFile(await download.path());
      expect(contents.subarray(0, pdfSignature.length).toString()).toBe(pdfSignature);
      expect(contents.toString('latin1').trimEnd().endsWith(pdfTrailer)).toBe(true);
    });

    await measuredStep('Сравнить адреса А и Б', async () => {
      await page.getByRole('button', { name: 'Сравнить адреса', exact: true }).click();
      await selectAddress(page, addressB);
      await expect(page.locator('#compare-first')).toHaveText(addressA);
      await expect(page.locator('#compare-second')).toHaveText(addressB);
      const profitCells = page
        .locator('#compare-list')
        .getByRole('row')
        .filter({ has: page.getByRole('rowheader', { name: 'Прибыль в месяц, p50', exact: true }) })
        .getByRole('cell');
      await expect(profitCells).toHaveCount(2);
      const [profitA, profitB] = (await profitCells.allTextContents()).map((value) =>
        Number.parseInt(value.replace(/[^\d−-]/gu, '').replace('−', '-'), 10),
      );
      expect(profitA).toBeGreaterThan(0);
      expect(profitB).toBeLessThan(0);
      observations.monthlyProfitA = profitA;
      observations.monthlyProfitB = profitB;
    });

    await measuredStep('Войти как кредитный специалист', async () => {
      await page.getByRole('button', { name: 'Меню', exact: true }).click();
      await page.getByRole('link', { name: 'Вход для сотрудника банка', exact: true }).click();
      await expect(page).toHaveURL(/\/idp\/authorize(?:\?|$)/u, { timeout: startupTimeout });
      const [response] = await Promise.all([
        apiResponse(page, userPath, 'GET'),
        page.getByRole('button', { name: /^Кредитный специалист/u }).click(),
      ]);
      expect(response.ok()).toBe(true);
      const user = await response.json();
      expect(user.mode).toBe('oidc');
      expect(user.roles).toContain('credit_officer');
      expect(user.permissions).toContain('credit_check');
    });

    await measuredStep('Проверить заявку по адресу Б', async () => {
      await expect(page.locator('#data-mode')).toHaveText('Живой расчёт', {
        timeout: startupTimeout,
      });
      const { demand } = await selectAddress(page, addressB);
      await expect(page.getByRole('heading', { name: addressB, exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Проверить заявку на кредит', exact: true }).click();
      const form = page.getByRole('dialog', { name: 'Проверка бизнес-плана' });
      await expect(form.locator('#credit-place')).toContainText(addressB);
      await form.getByLabel('Выручка в месяц, ₽').fill(String(creditPlan.revenue_month_rub));
      await form.getByLabel('Вложения, ₽').fill(String(creditPlan.capex_rub));
      await form.getByLabel('Окупаемость, мес.').fill(String(creditPlan.payback_months));
      await form.getByLabel('Сумма, ₽').fill(String(creditPlan.loan_amount_rub));
      await form.getByLabel('Продукт').selectOption({ label: creditProduct });
      await form.getByLabel('Возраст бизнеса, мес.').fill(String(creditPlan.business_age_months));
      const [response] = await Promise.all([
        apiResponse(page, creditPath),
        form.getByRole('button', { name: 'Проверить план', exact: true }).click(),
      ]);
      expect(response.ok()).toBe(true);
      expect(response.request().postDataJSON()).toMatchObject({
        economics: { city: 'moscow', niche: 'coffee', demand },
        plan: creditPlan,
      });
      const result = await response.json();
      expect(result.verdict).toBe('not_confirmed');
      await expect(form.locator('#credit-verdict')).toHaveText('План не подтверждается моделью');
      observations.creditVerdict = result.verdict;
    });
  } finally {
    await testInfo.attach('Время шагов, мс', {
      body: JSON.stringify(timings, null, 2),
      contentType: 'application/json',
    });
    await testInfo.attach('Проверенные показатели', {
      body: JSON.stringify(observations, null, 2),
      contentType: 'application/json',
    });
  }
});
