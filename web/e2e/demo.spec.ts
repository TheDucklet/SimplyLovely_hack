import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';

const address = 'Тверская улица, 7';
const startupTimeout = 20000;
const checkIncrease = 10;
const healthPath = '/api/v1/health';
const locationPath = '/api/v1/report';
const economicsPath = '/api/v2/economics';
const pdfSignature = '%PDF-';
const pdfTrailer = '%%EOF';
const rubles = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });

function apiPostResponse(page: Page, path: string) {
  return page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === path && response.request().method() === 'POST',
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

test('Отчёт по Тверской улице с пересчётом, сезонностью и PDF на стенде', async ({
  page,
}, testInfo) => {
  const timings: Record<string, number> = {};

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
        page.waitForResponse(
          (result) =>
            new URL(result.url()).pathname === healthPath && result.request().method() === 'GET',
          { timeout: startupTimeout },
        ),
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

    const baseRevenue = await measuredStep('Найти адрес и открыть отчёт', async () => {
      await page.locator('#address').fill(address);
      const option = page
        .getByRole('listbox', { name: 'Адреса' })
        .getByRole('option', { name: address, exact: true });
      await expect(option).toBeVisible({ timeout: startupTimeout });
      const [location, economics] = await Promise.all([
        apiPostResponse(page, locationPath),
        apiPostResponse(page, economicsPath),
        option.click(),
      ]);
      expect(location.ok(), 'API отчёта по месту').toBe(true);
      expect(economics.ok(), 'API финансовой модели').toBe(true);
      expect(economics.request().postDataJSON()).toMatchObject({
        city: 'moscow',
        niche: 'coffee',
        demand: { source: 'geostart' },
      });
      await expect(page.getByRole('heading', { name: address, exact: true })).toBeVisible();
      const report = await economics.json();
      const revenue = Number(report.demand.revenue_steady_month.p50);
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
        apiPostResponse(page, economicsPath),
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
  } finally {
    await testInfo.attach('Время шагов, мс', {
      body: JSON.stringify(timings, null, 2),
      contentType: 'application/json',
    });
  }
});
