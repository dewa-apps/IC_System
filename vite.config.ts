import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import fs from 'fs';
import {defineConfig, loadEnv} from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

import type { Plugin } from 'vite';

function createBuildVersionMeta() {
  let pkgVersion = '1.2.0';
  try {
    const pkgPath = path.resolve(__dirname, 'package.json');
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
      if (pkg?.version && pkg.version !== '0.0.0') {
        pkgVersion = String(pkg.version);
      }
    }
  } catch {
    // Fallback to default version
  }
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
    .formatToParts(now)
    .reduce<Record<string, string>>((acc, p) => {
      if (p.type !== 'literal') acc[p.type] = p.value;
      return acc;
    }, {});
  const stamp = `${parts.year || '2026'}${parts.month || '01'}${parts.day || '01'}-${parts.hour || '00'}${parts.minute || '00'}${parts.second || '00'}`;
  const gitSha = process.env.GITHUB_SHA ? `.${process.env.GITHUB_SHA.slice(0, 7)}` : '';
  const buildId = `${pkgVersion}+${stamp}${gitSha}`;
  const builtAt = now.toISOString();
  return { version: pkgVersion, buildId, builtAt };
}

function appVersionManifestPlugin(meta: { version: string; buildId: string; builtAt: string }): Plugin {
  const payload = JSON.stringify(meta, null, 2);
  return {
    name: 'ic-app-version-manifest',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const cleanUrl = (req.url || '').split('?')[0];
        if (cleanUrl === '/version.json' || cleanUrl === '/IC_System/version.json') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
          res.end(payload);
          return;
        }
        next();
      });
    },
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: payload,
      });
    },
  };
}

export default defineConfig(({mode}) => {
  const env = loadEnv(mode, '.', '');
  const versionMeta = createBuildVersionMeta();
  
  // Safely load firebase config if it exists (for local AI Studio dev)
  let firebaseConfig = {};
  try {
    const configPath = path.resolve(__dirname, 'firebase-applet-config.json');
    if (fs.existsSync(configPath)) {
      firebaseConfig = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
    }
  } catch (e) {
    console.warn('Could not load firebase-applet-config.json');
  }

  return {
    base: '/IC_System/',
    plugins: [
      react(), 
      tailwindcss(),
      appVersionManifestPlugin(versionMeta),
      VitePWA({
        registerType: 'autoUpdate',
        injectRegister: 'auto',
        includeAssets: ['pwa-icon.svg'],
        workbox: {
          maximumFileSizeToCacheInBytes: 8 * 1024 * 1024, // 8MB to support unminified dev/check builds
          globIgnores: ['**/version.json'],
          navigateFallbackDenylist: [/\/version\.json$/],
        },
        manifest: {
          name: 'IC Task Manager',
          short_name: 'IC Tasks',
          description: 'IC Task Manager Application',
          theme_color: '#0747A6',
          background_color: '#F4F5F7',
          display: 'standalone',
          icons: [
            {
              src: 'pwa-icon.svg',
              sizes: '192x192 512x512',
              type: 'image/svg+xml',
              purpose: 'any maskable'
            }
          ]
        }
      })
    ],
    define: {
      '__FIREBASE_CONFIG__': JSON.stringify(firebaseConfig),
      '__APP_VERSION__': JSON.stringify(versionMeta.version),
      '__APP_BUILD_ID__': JSON.stringify(versionMeta.buildId),
      '__APP_BUILT_AT__': JSON.stringify(versionMeta.builtAt),
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modifyâfile watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
    },
  };
});
