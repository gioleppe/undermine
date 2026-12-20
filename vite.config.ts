import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';

function makeDateVer(date = new Date()): string {
  const yyyy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const min = String(date.getUTCMinutes()).padStart(2, '0');
  return `${yyyy}.${mm}.${dd}.${hh}${min}`;
}

const APP_VERSION = makeDateVer();

function dateVerPwaPlugin(version: string): Plugin {
  let outDir = 'dist';
  return {
    name: 'undermine-datever-pwa',
    configResolved(config) {
      outDir = config.build.outDir;
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url?.split('?')[0].endsWith('/version.json')) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.end(JSON.stringify({ version }));
          return;
        }
        next();
      });
    },
    closeBundle() {
      const absOut = path.resolve(outDir);
      if (!fs.existsSync(absOut)) return;

      // Write version.json for startup DateVer update checks
      fs.writeFileSync(
        path.join(absOut, 'version.json'),
        JSON.stringify({ version }, null, 2) + '\n',
        'utf8'
      );

      // Stamp sw.js cache name with DateVer so every deploy triggers SW update & cache purge
      const swPath = path.join(absOut, 'sw.js');
      if (fs.existsSync(swPath)) {
        const swContent = fs.readFileSync(swPath, 'utf8');
        const stamped = swContent.replace(/__APP_VERSION__/g, version);
        fs.writeFileSync(swPath, stamped, 'utf8');
      }
    },
  };
}

export default defineConfig({
  base: './',
  define: {
    __APP_VERSION__: JSON.stringify(APP_VERSION),
  },
  plugins: [dateVerPwaPlugin(APP_VERSION)],
  optimizeDeps: {
    exclude: ['@dimforge/rapier3d-compat'],
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
  },
});
