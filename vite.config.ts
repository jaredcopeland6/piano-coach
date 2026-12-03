/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

// GitHub Pages serves the app from /piano-coach/; local dev serves from /.
export default defineConfig(({ command }) => ({
  base: command === 'build' ? '/piano-coach/' : '/',
  // When this copy was built, shown in the song list so you can tell an update arrived.
  define: { __BUILT_AT__: JSON.stringify(new Date().toISOString()) },
  plugins: [
    react(),
    VitePWA({
      // New versions wait until you tap "Update now" (see src/pwa.ts).
      registerType: 'prompt',
      injectRegister: false,
      includeAssets: ['icon.svg', 'apple-touch-icon.png', 'samples/*.musicxml'],
      manifest: {
        name: 'Piano Coach',
        short_name: 'Piano Coach',
        description: 'Falling-notes piano practice that waits for you.',
        display: 'fullscreen',
        orientation: 'landscape',
        background_color: '#0f1115',
        theme_color: '#0f1115',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,musicxml}'],
        // Piano sounds come from the Tone.js sample host; keep them once fetched
        // so practice works offline after the first session.
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/tonejs\.github\.io\/audio\/salamander\//,
            handler: 'CacheFirst',
            options: {
              cacheName: 'piano-samples',
              expiration: { maxEntries: 60 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
        ],
      },
    }),
  ],
  server: { host: true },
  test: {
    environment: 'jsdom',
    include: ['tests/**/*.test.ts'],
  },
}));
