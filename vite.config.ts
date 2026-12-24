import { defineConfig } from 'vitest/config';
import preact from '@preact/preset-vite';
import { VitePWA } from 'vite-plugin-pwa';

/** `--mode trial` makes the test copy (.env.trial). Its name and banner keep it apart from the real shop. */
const trialName = {
  name: 'trial-name',
  transformIndexHtml: (html: string) => html
    .replace('content="Nhyira"', 'content="TEST Shop"')
    .replace('<title>Nhyira Beauty and Care</title>', '<title>TEST Shop</title>\n    <meta name="robots" content="noindex" />'),
};

export default defineConfig(({ mode }) => ({
  // Relative base: the same build works on Vercel and in a GitHub Pages subfolder.
  base: './',
  build: { target: ['es2020', 'safari15', 'chrome87'] },
  plugins: [
    preact(),
    ...(mode === 'trial' ? [trialName] : []),
    VitePWA({
      // "prompt": a new version never reloads the app in the middle of a sale.
      registerType: 'prompt',
      manifest: {
        name: mode === 'trial' ? 'TEST Shop' : 'Nhyira Beauty and Care',
        short_name: mode === 'trial' ? 'TEST Shop' : 'Nhyira',
        description: 'Stock and sales for a small cosmetics shop. Works without internet.',
        lang: 'en-GH',
        start_url: './',
        scope: './',
        display: 'standalone',
        orientation: 'portrait',
        background_color: '#f7f4f9',
        theme_color: '#7a2058',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png}'],
        navigateFallback: 'index.html',
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Far ahead of UTC on purpose, so any UTC/local date mix-up fails the tests.
    env: { TZ: 'Pacific/Auckland' },
  },
}));
