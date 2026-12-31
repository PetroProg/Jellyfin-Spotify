import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'prompt',
      injectRegister: null,
      includeAssets: ['favicon.ico', 'apple-touch-icon.png', 'masked-icon.svg', 'pwa-192x192.png', 'pwa-512x512.png'],
      manifest: {
        name: 'Jellyfy',
        short_name: 'Jellyfy',
        description: 'Personal Catppuccin Music Streaming Player',
        theme_color: '#1e1e2e',
        background_color: '#1e1e2e',
        display: 'standalone',
        orientation: 'portrait',
        id: '/',
        start_url: '/',
        scope: '/',
        icons: [
          {
            src: 'pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any'
          },
          {
            src: 'pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any'
          },
          {
            src: 'pwa-maskable-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable'
          }
        ]
      },
      workbox: {
        cleanupOutdatedCaches: true,
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api/],
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
        importScripts: ['sw-custom.js'],
        runtimeCaching: [
          {
            // Immutable content-addressed album artwork from Deezer / Spotify / Apple CDNs:
            // CacheFirst avoids firing 250+ redundant revalidation requests + IDB writes on scroll
            urlPattern: ({ url }) =>
              /(?:dzcdn\.net|scdn\.co|spotifycdn\.com|mzstatic\.com)$/i.test(url.hostname),
            handler: 'CacheFirst',
            options: {
              cacheName: 'jellyfy-cdn-covers-v1',
              cacheableResponse: {
                statuses: [0, 200]
              },
              expiration: {
                maxEntries: 2500,
                maxAgeSeconds: 60 * 24 * 60 * 60 // 60 days
              }
            }
          },
          {
            urlPattern: ({ request, url }) => request.destination === 'image' || url.pathname.includes('/cover'),
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'jellyfy-images-cache',
              expiration: {
                maxEntries: 1000,
                maxAgeSeconds: 30 * 24 * 60 * 60 // 30 days
              }
            }
          }
        ]
      }
    })
  ],
  server: {
    proxy: {
      '/api': 'http://localhost:5050'
    }
  }
});
