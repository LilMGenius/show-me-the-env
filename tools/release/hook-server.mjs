// Builds src/hooks/dispatch-server.mjs and the MCP SDK into hook-dispatch/server.mjs, with the bundled packages' licences beside
// it; `--check` fails when the committed files are not what the source builds.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const FILES = ['server.mjs', 'server.licenses.txt'];
const root = fileURLToPath(new URL('../../', import.meta.url));
const outDir = mkdtempSync(join(tmpdir(), 'agenv-hook-server-'));
try {
  await build({
    root, configFile: false, logLevel: 'warn', ssr: { noExternal: true },
    build: {
      ssr: 'src/hooks/dispatch-server.mjs', outDir, emptyOutDir: true, minify: true, target: 'node22', license: { fileName: 'server.licenses.txt' },
      rollupOptions: { output: { entryFileNames: 'server.mjs', codeSplitting: false } },
    },
  });
  for (const file of FILES) {
    const shipped = join(root, 'hook-dispatch', file);
    const built = readFileSync(join(outDir, file));
    if (!process.argv.includes('--check')) writeFileSync(shipped, built);
    else if (!readFileSync(shipped).equals(built)) {
      console.error('hook-dispatch/' + file + ' is not built from its source; run node tools/release/hook-server.mjs');
      process.exitCode = 1;
    }
  }
} finally {
  rmSync(outDir, { recursive: true, force: true });
}
