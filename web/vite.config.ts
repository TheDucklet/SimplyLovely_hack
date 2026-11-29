import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig({
  cacheDir: fileURLToPath(new URL('./node_modules/.vite-v6', import.meta.url)),
});
