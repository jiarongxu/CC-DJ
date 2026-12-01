import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const distDir = resolve(rootDir, 'dist');

rmSync(distDir, { recursive: true, force: true });
mkdirSync(distDir, { recursive: true });

// 1. Compile less/styles.less -> dist/styles.css using local lessc
const lesscBin = resolve(rootDir, 'node_modules/less/bin/lessc');
execFileSync(process.execPath, [lesscBin, resolve(rootDir, 'less/styles.less'), resolve(distDir, 'styles.css')], {
  stdio: 'inherit',
});

// 2. Copy JS modules
cpSync(resolve(rootDir, 'js'), resolve(distDir, 'js'), { recursive: true });

// 3. Rewrite index.html to load pre-compiled styles.css for fast zero-dependency GitHub Pages hosting
const rawHtml = readFileSync(resolve(rootDir, 'index.html'), 'utf8');
const prodHtml = rawHtml
  .replace(
    /\s*<link rel="stylesheet\/less"[^>]*>\s*<script>window\.less\s*=[\s\S]*?<\/script>\s*<script src="node_modules\/less\/dist\/less\.min\.js"><\/script>/,
    '\n  <link rel="stylesheet" href="styles.css" />'
  );

writeFileSync(resolve(distDir, 'index.html'), prodHtml, 'utf8');
writeFileSync(resolve(distDir, '.nojekyll'), '', 'utf8');

console.log('Built GitHub Pages bundle in dist/');
