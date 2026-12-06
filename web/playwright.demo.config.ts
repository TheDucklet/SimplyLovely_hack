import { defineConfig } from '@playwright/test';
import previewConfig from './playwright.config';

const standURL = process.env.GEOSTART_E2E_URL?.trim() || 'http://127.0.0.1:8080';

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/demo.spec.ts',
  outputDir: './test-results/demo',
  reporter: [
    ['list'],
    ['html', { open: 'never', outputFolder: './test-results/demo-report' }],
    ['json', { outputFile: './test-results/demo-timings.json' }],
  ],
  use: { ...previewConfig.use, baseURL: standURL.endsWith('/') ? standURL : `${standURL}/` },
  timeout: 120000,
});
