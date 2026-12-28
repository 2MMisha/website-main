// @ts-check
import { defineConfig } from 'astro/config';
import preact from '@astrojs/preact';

export default defineConfig({
  site: 'https://2mmedia.co',
  output: 'static',
  // Keeps the old addresses: /ru/about.html stays a file, /ru/ stays a folder.
  build: { format: 'preserve' },
  integrations: [preact()],
});
