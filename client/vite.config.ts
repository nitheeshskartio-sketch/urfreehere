import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

/**
 * One ID per build. The service worker is stamped with it (fresh cache per
 * deploy), the app knows it (__APP_BUILD__), and dist/build.json tells the
 * server which build it's serving, so open apps can see a new deploy and ask
 * for a refresh.
 */
const BUILD_ID = Date.now().toString(36);

/** Stamps the service worker with the build ID and writes dist/build.json. */
function stampServiceWorker(): Plugin {
  let outDir = 'dist';
  return {
    name: 'stamp-service-worker',
    apply: 'build',
    configResolved(c) {
      outDir = c.build.outDir;
    },
    closeBundle() {
      const file = resolve(outDir, 'sw.js');
      writeFileSync(file, readFileSync(file, 'utf8').replace("'__BUILD__'", `'${BUILD_ID}'`));
      writeFileSync(resolve(outDir, 'build.json'), JSON.stringify({ build: BUILD_ID }));
    },
  };
}
import react from '@vitejs/plugin-react';

const signalingTarget = process.env.SIGNALING_DEV_TARGET || 'http://localhost:3001';

export default defineConfig({
  plugins: [react(), stampServiceWorker()],
  define: {
    // "dev" while developing (no refresh prompts), the build ID in a build.
    __APP_BUILD__: JSON.stringify(process.argv.includes('build') ? BUILD_ID : 'dev'),
  },
  // Read VITE_* settings from the project-root .env shared with the server.
  envDir: '..',
  server: {
    host: true,
    port: 5173,
    proxy: {
      '/socket.io': { target: signalingTarget, ws: true, changeOrigin: true },
      '/api': { target: signalingTarget, changeOrigin: true },
    },
  },
  build: {
    target: 'es2021',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: { react: ['react', 'react-dom'] },
      },
    },
  },
});
