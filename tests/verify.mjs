import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const docsDir = path.join(rootDir, 'docs');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

function createStaticServer(dir) {
  return http.createServer((req, res) => {
    const reqPath = decodeURIComponent((req.url || '/').split('?')[0]);
    const relPath = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
    const filePath = path.resolve(dir, relPath);

    if (!filePath.startsWith(dir)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  });
}

async function fetchUrl(baseUrl, pathname) {
  const res = await fetch(`${baseUrl}${pathname}`);
  const buf = Buffer.from(await res.arrayBuffer());
  return { status: res.status, headers: res.headers, body: buf };
}

function assertExactDiskPath(relPath) {
  const normalized = relPath.replace(/^\/+/, '');
  const parts = normalized.split('/').filter(Boolean);
  let current = docsDir;
  for (const part of parts) {
    const entries = fs.readdirSync(current);
    assert.ok(entries.includes(part), `Exact case-sensitive file missing on disk: docs/${normalized}`);
    current = path.join(current, part);
  }
}

async function run() {
  const htmlPath = path.join(docsDir, 'index.html');
  const manifestPath = path.join(docsDir, 'site.webmanifest');
  const sitemapPath = path.join(docsDir, 'sitemap.xml');
  const vercelPath = path.join(rootDir, 'vercel.json');
  const html = fs.readFileSync(htmlPath, 'utf8');
  const manifestRaw = fs.readFileSync(manifestPath, 'utf8');
  const sitemapRaw = fs.readFileSync(sitemapPath, 'utf8');
  const vercelRaw = fs.readFileSync(vercelPath, 'utf8');

  // 1. Validate site.webmanifest JSON & theme alignment
  const manifest = JSON.parse(manifestRaw);
  assert.equal(manifest.theme_color, '#0d1117', 'manifest theme_color should match #0d1117');
  assert.equal(manifest.background_color, '#0d1117', 'manifest background_color should match #0d1117');
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length > 0, 'manifest should declare icons');

  // 1b. Validate vercel.json & sitemap.xml
  const vercelConfig = JSON.parse(vercelRaw);
  assert.equal(vercelConfig.outputDirectory, 'docs', 'vercel.json outputDirectory should be docs');
  assert.equal(vercelConfig.cleanUrls, true, 'vercel.json cleanUrls should be true');
  assert.ok(Array.isArray(vercelConfig.headers) && vercelConfig.headers.length >= 2, 'vercel.json should configure headers');
  assert.match(sitemapRaw, /<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/, 'sitemap.xml should include <lastmod>');

  // 2. Validate JSON-LD
  const jsonLdMatch = html.match(/<script\s+type="application\/ld\+json">([\s\S]*?)<\/script>/i);
  assert.ok(jsonLdMatch, 'JSON-LD script block must exist');
  const jsonLd = JSON.parse(jsonLdMatch[1]);
  assert.ok(Array.isArray(jsonLd['@graph']), 'JSON-LD @graph must be an array');
  const itemList = jsonLd['@graph'].find((n) => n['@type'] === 'ItemList');
  assert.ok(itemList && itemList.itemListElement.length === 4, 'JSON-LD ItemList should list all 4 projects');
  const person = jsonLd['@graph'].find((n) => n['@type'] === 'Person');
  assert.ok(person && Array.isArray(person.alternateName) && person.alternateName.includes('Atharv Garg'), 'JSON-LD Person should include alternateName Atharv Garg');
  assert.ok(person.affiliation && person.affiliation.alternateName === 'AITR', 'JSON-LD Person should include affiliation with alternateName AITR');
  assert.ok(person.alumniOf && person.alumniOf.alternateName === 'AITR', 'JSON-LD Person should include alumniOf with alternateName AITR');

  // 3. Validate inline JS syntax
  const scriptMatches = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)]
    .filter((m) => !/type=["']application\/ld\+json["']/i.test(m[0]));
  assert.ok(scriptMatches.length > 0, 'Expected at least one inline <script>');
  for (const m of scriptMatches) {
    new vm.Script(m[1]);
  }

  // 4. Validate 0 duplicate IDs
  const idMatches = [...html.matchAll(/\bid=["']([^"']+)["']/g)].map((m) => m[1]);
  const seenIds = new Set();
  const dupIds = [];
  for (const id of idMatches) {
    if (seenIds.has(id)) dupIds.push(id);
    seenIds.add(id);
  }
  assert.deepEqual(dupIds, [], `Duplicate IDs found: ${dupIds.join(', ')}`);

  // 5. Validate manifest link & single favicon.svg link
  assert.match(html, /<link\s+rel=["']manifest["']\s+href=["']site\.webmanifest["']\s*\/?>/i, 'Missing manifest link');
  const faviconSvgLinks = [...html.matchAll(/<link\b[^>]*href=["']favicon\.svg["'][^>]*>/gi)];
  assert.equal(faviconSvgLinks.length, 1, `Expected exactly 1 favicon.svg link, found ${faviconSvgLinks.length}`);

  // 6. Validate CSS var(--...) definitions and @keyframes definitions
  const styleMatch = html.match(/<style>([\s\S]*?)<\/style>/i);
  assert.ok(styleMatch, 'Inline <style> block must exist');
  const css = styleMatch[1].replace(/\/\*[\s\S]*?\*\//g, '');

  const definedVars = new Set([...css.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)].map((m) => m[1]));
  const usedVars = [...css.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)/g)].map((m) => m[1]);
  const undefinedVars = [...new Set(usedVars.filter((v) => !definedVars.has(v)))];
  assert.deepEqual(undefinedVars, [], `Undefined CSS variables: ${undefinedVars.join(', ')}`);

  const definedKeyframes = new Set([...css.matchAll(/@keyframes\s+([a-zA-Z0-9_-]+)/g)].map((m) => m[1]));
  const usedAnimations = [
    ...css.matchAll(/animation(?:-name)?\s*:\s*([a-zA-Z0-9_-]+)/g),
  ]
    .map((m) => m[1])
    .filter((name) => !['none', 'inherit', 'initial', 'unset', 'revert'].includes(name));
  const undefinedAnimations = [...new Set(usedAnimations.filter((a) => !definedKeyframes.has(a)))];
  assert.deepEqual(undefinedAnimations, [], `Undefined @keyframes: ${undefinedAnimations.join(', ')}`);

  // 7. Collect all local asset references from index.html and site.webmanifest
  const localRefs = new Set();
  for (const m of html.matchAll(/\b(?:href|src)=["']([^"']+)["']/gi)) {
    const val = m[1].trim();
    if (
      !val ||
      val.startsWith('#') ||
      val.startsWith('http://') ||
      val.startsWith('https://') ||
      val.startsWith('mailto:') ||
      val.startsWith('data:') ||
      val.startsWith('$')
    ) {
      continue;
    }
    localRefs.add(val.replace(/^\/+/, ''));
  }
  for (const icon of manifest.icons) {
    if (icon.src && !icon.src.startsWith('http')) {
      localRefs.add(icon.src.replace(/^\/+/, ''));
    }
  }

  for (const ref of localRefs) {
    assertExactDiskPath(ref);
  }

  // 8. Serve docs/ locally and verify HTTP 200 for all pages & assets
  const server = createStaticServer(docsDir);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const pathsToCheck = [
      '/',
      '/index.html',
      '/sitemap.xml',
      '/site.webmanifest',
      '/robots.txt',
      ...[...localRefs].map((r) => `/${encodeURI(r)}`),
    ];

    for (const p of pathsToCheck) {
      const res = await fetchUrl(baseUrl, p);
      assert.equal(res.status, 200, `Expected HTTP 200 for ${p}, got ${res.status}`);
      assert.ok(res.body.length > 0, `Expected non-empty response for ${p}`);
    }

    console.log(`PASS: All ${pathsToCheck.length} HTTP endpoints, JSON-LD, site.webmanifest, inline JS, IDs, CSS vars (${definedVars.size}), and @keyframes (${definedKeyframes.size}) verified.`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

run().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
