import { rmSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, statSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = join(__dirname, '..');
const distDir = join(rootDir, 'dist');
const pluginDistDir = join(distDir, 'plugin');

console.log('Building brimgauge plugin...');

// Clean dist
rmSync(distDir, { recursive: true, force: true });

// Create target directories
const sidecarDistDir = join(pluginDistDir, 'sidecars', 'brimgauge');
const skillsDistDir = join(pluginDistDir, 'skills', 'brimgauge');
mkdirSync(sidecarDistDir, { recursive: true });
mkdirSync(skillsDistDir, { recursive: true });

// 1. Bundle server.mjs + lib/ into single minified ESM file
console.log('Bundling server.mjs...');
await esbuild.build({
  entryPoints: [join(rootDir, 'sidecars', 'brimgauge', 'server.mjs')],
  outfile: join(sidecarDistDir, 'server.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20.4',
  minify: true,
  sourcemap: false,
  external: ['sidecar_sdk'],
});

// 2. Minify inline CSS & JS in index.html
console.log('Minifying index.html...');
const htmlPath = join(rootDir, 'sidecars', 'brimgauge', 'index.html');
let htmlContent = readFileSync(htmlPath, 'utf8');

const styleRegex = /(<style[^>]*>)([\s\S]*?)(<\/style>)/i;
const scriptRegex = /(<script(?![^>]*\bsrc\b)[^>]*>)([\s\S]*?)(<\/script>)/i;

const styleMatch = htmlContent.match(styleRegex);
if (styleMatch) {
  const minifiedCss = await esbuild.transform(styleMatch[2], {
    loader: 'css',
    minify: true,
  });
  htmlContent = htmlContent.replace(
    styleRegex,
    `${styleMatch[1]}${minifiedCss.code.trim()}${styleMatch[3]}`
  );
}

const scriptMatch = htmlContent.match(scriptRegex);
if (scriptMatch) {
  const minifiedJs = await esbuild.transform(scriptMatch[2], {
    loader: 'js',
    minify: true,
    target: 'es2020',
  });
  htmlContent = htmlContent.replace(
    scriptRegex,
    `${scriptMatch[1]}${minifiedJs.code.trim()}${scriptMatch[3]}`
  );
}

writeFileSync(join(sidecarDistDir, 'index.html'), htmlContent, 'utf8');

// 3. Copy other assets unminified
console.log('Copying static manifests and configs...');
copyFileSync(join(rootDir, 'plugin.json'), join(pluginDistDir, 'plugin.json'));
copyFileSync(join(rootDir, 'LICENSE'), join(pluginDistDir, 'LICENSE'));
copyFileSync(
  join(rootDir, 'skills', 'brimgauge', 'SKILL.md'),
  join(skillsDistDir, 'SKILL.md')
);
copyFileSync(
  join(rootDir, 'sidecars', 'brimgauge', 'sidecar.json'),
  join(sidecarDistDir, 'sidecar.json')
);
copyFileSync(
  join(rootDir, 'sidecars', 'brimgauge', 'brimgauge.config.json'),
  join(sidecarDistDir, 'brimgauge.config.json')
);

console.log('Build complete!\n');

// Print file tree and sizes
function listFiles(dir, prefix = '') {
  const entries = readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      console.log(`${prefix}${entry.name}/`);
      listFiles(fullPath, prefix + '  ');
    } else {
      const stats = statSync(fullPath);
      console.log(`${prefix}${entry.name} (${(stats.size / 1024).toFixed(2)} KB)`);
    }
  }
}

console.log('dist/ layout:');
listFiles(distDir);
