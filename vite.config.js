import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { cmtPrecachePlugin } from './scripts/cmt-precache.mjs';

export default defineConfig({
  // The precache plugin stamps every hashed chunk (including lazy routes)
  // into the copied service worker so one online visit arms full offline use.
  plugins: [react(), cmtPrecachePlugin()],
  server: { host: '0.0.0.0', port: 5173, allowedHosts: true },
  preview: { host: '0.0.0.0', port: 5173, allowedHosts: true },
  build: {
    // Modern mobile browsers (the CMT audience) all support ES2020 modules;
    // targeting it drops transpilation helpers from every chunk.
    target: 'es2020',
    // modulepreload is universal in ES2020-era browsers; skip the polyfill.
    modulePreload: { polyfill: false },
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/@firebase/firestore') || id.includes('node_modules/firebase/firestore')) return 'firebase-firestore';
          if (id.includes('node_modules/@firebase/auth') || id.includes('node_modules/firebase/auth')) return 'firebase-auth';
          if (id.includes('node_modules/@firebase/messaging') || id.includes('node_modules/firebase/messaging')) return 'firebase-messaging';
          if (id.includes('node_modules/@firebase') || id.includes('node_modules/firebase')) return 'firebase-core';
          // MapLibre changes rarely; its own chunk stays cached across app deploys
          // that only touch MapView code.
          if (id.includes('node_modules/maplibre-gl')) return 'map-vendor';
          if (id.includes('node_modules/react') || id.includes('node_modules/scheduler')) return 'react-vendor';
        },
      },
    },
  },
});
