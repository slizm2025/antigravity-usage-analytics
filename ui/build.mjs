import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const srcJs = path.join(__dirname, 'src', 'app.js');
const srcCss = path.join(__dirname, 'src', 'styles.css');
const distDir = path.join(__dirname, 'dist');
const outHtml = path.join(distDir, 'dashboard.html');

const result = await esbuild.build({
  entryPoints: [srcJs],
  bundle: true,
  format: 'iife',
  target: ['es2020'],
  minify: true,
  write: false,
});

const jsCode = result.outputFiles[0].text.replace(/<\/script>/gi, '<\\/script>');
const cssCode = fs.readFileSync(srcCss, 'utf8');

const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Antigravity Token Usage Analytics</title>
  <style>${cssCode}</style>
</head>
<body>
  <div id="root"></div>
  <script>${jsCode}</script>
</body>
</html>
`;

fs.mkdirSync(distDir, { recursive: true });
fs.writeFileSync(outHtml, html, 'utf8');
console.log(`Built ${outHtml} (${(Buffer.byteLength(html) / 1024).toFixed(1)} KiB)`);
