import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(root, 'dist');
fs.mkdirSync(distDir, { recursive: true });

await esbuild.build({
  entryPoints: [path.join(root, 'src/server/server.ts')],
  outfile: path.join(distDir, 'server.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  minify: true,
});

const uiResult = await esbuild.build({
  entryPoints: [path.join(root, 'src/ui/app.ts')],
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'iife',
  target: ['es2022'],
  minify: true,
});

const uiJs = uiResult.outputFiles[0].text.replace(/<\/script>/gi, '<\\/script>');
const template = fs.readFileSync(path.join(root, 'src/ui/template.html'), 'utf8');
const html = template.replace('<!-- INLINE_SCRIPT_PLACEHOLDER -->', () => `<script>\n${uiJs}\n</script>`);
fs.writeFileSync(path.join(distDir, 'ui.html'), html, 'utf8');

for (const name of ['server.cjs', 'ui.html']) {
  const sizeKB = (fs.statSync(path.join(distDir, name)).size / 1024).toFixed(1);
  console.log(`Built dist/${name} (${sizeKB} KB)`);
}
