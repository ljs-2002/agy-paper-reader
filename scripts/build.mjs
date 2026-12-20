import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(root, 'dist');
fs.mkdirSync(distDir, { recursive: true });

function buildInlineKatexCss() {
  const katexDistDir = path.join(root, 'node_modules', 'katex', 'dist');
  const cssPath = path.join(katexDistDir, 'katex.min.css');
  if (!fs.existsSync(cssPath)) return '';

  let css = fs.readFileSync(cssPath, 'utf8');
  // Replace multi-format @font-face src lists with woff2-only inlined data URIs (compact & CSP-safe)
  css = css.replace(
    /src:url\(fonts\/([^)]+\.woff2)\) format\("woff2"\)(?:,url\(fonts\/[^)]+\) format\("[^"]+"\))*/g,
    (_match, woff2File) => {
      const fp = path.join(katexDistDir, 'fonts', woff2File);
      if (!fs.existsSync(fp)) return '';
      const b64 = fs.readFileSync(fp).toString('base64');
      return `src:url(data:font/woff2;base64,${b64}) format("woff2")`;
    },
  );
  // Prevent accidental </style> breakout
  return css.replace(/<\/style>/gi, '<\\/style>');
}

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

const katexCss = buildInlineKatexCss();
const uiJs = uiResult.outputFiles[0].text.replace(/<\/script>/gi, '<\\/script>');
const template = fs.readFileSync(path.join(root, 'src/ui/template.html'), 'utf8');
let html = template.replace(
  '<!-- INLINE_KATEX_CSS_PLACEHOLDER -->',
  () => (katexCss ? `<style>\n${katexCss}\n</style>` : ''),
);
html = html.replace('<!-- INLINE_SCRIPT_PLACEHOLDER -->', () => `<script>\n${uiJs}\n</script>`);
fs.writeFileSync(path.join(distDir, 'ui.html'), html, 'utf8');

for (const name of ['server.cjs', 'ui.html']) {
  const sizeKB = (fs.statSync(path.join(distDir, name)).size / 1024).toFixed(1);
  console.log(`Built dist/${name} (${sizeKB} KB)`);
}
