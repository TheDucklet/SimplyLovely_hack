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

test('Главная страница v6 открывает отчёты и скачивает PDF обоих адресов', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle('ГеоСтарт · Карта для бизнеса');
  await expect(page.getByRole('button', { name: 'Меню', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Прибыль', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('#map-loading')).toBeHidden();

  const firstAddress = await selectAddress(page, 'Красная площадь');
  await expect(page.locator('#report-title')).toHaveText(firstAddress);
  for (const tab of ['forecast', 'finance', 'factors']) {
    await page.locator(`#tab-${tab}`).click();
    await expect(page.locator(`#${tab}-pane`)).toBeVisible();
  }

  await page.getByRole('button', { name: 'Сравнить адреса' }).click();
  const secondAddress = await selectAddress(page, 'Тверская улица');
  expect(secondAddress).not.toBe(firstAddress);
  await expect(page.locator('#compare-first')).toHaveText(firstAddress);
  await expect(page.locator('#compare-second')).toHaveText(secondAddress);
  for (const number of [1, 2]) {
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: `PDF адреса ${number}` }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/^geostart-.+\.pdf$/u);
    const pdf = await readFile(await download.path());
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  }
});
