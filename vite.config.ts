import { defineConfig } from 'vitest/config';
import preact from '@preact/preset-vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  // Relative base: the same build works on Vercel and in a GitHub Pages subfolder.
  base: './',
  build: { target: ['es2020', 'safari15', 'chrome87'] },
  plugins: [
    preact(),
    VitePWA({
      // "prompt": a new version never reloads the app in the middle of a sale.
      registerType: 'prompt',
      manifest: {
        name: 'My Cosmetics Shop',
        short_name: 'My Shop',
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
});
