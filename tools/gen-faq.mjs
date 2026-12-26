#!/usr/bin/env node
/**
 * tools/gen-faq.mjs
 * Aligns FAQPage JSON-LD blocks with visible "Frequently Asked Questions" sections
 * across calculators/*.html. Zero dependencies. Never modifies visible HTML text.
 *
 * Usage:
 *   node tools/gen-faq.mjs          # update files
 *   node tools/gen-faq.mjs --check  # report drift only, exit 1 if any
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const calcDir = path.join(repoRoot, 'calculators');
const checkOnly = process.argv.includes('--check');

function decodeEntities(s) {
  return String(s || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&ndash;/g, '–')
    .replace(/&mdash;/g, '—')
    .replace(/&times;/g, '×')
    .replace(/&divide;/g, '÷')
    .replace(/&bull;/g, '•')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

function stripTags(html) {
  return decodeEntities(
    String(html || '')
      .replace(/<script\b[\s\S]*?<\/script>/gi, '')
      .replace(/<style\b[\s\S]*?<\/style>/gi, '')
      .replace(/<svg\b[\s\S]*?<\/svg>/gi, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

function extractFaqPairs(html) {
  const clean = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[\s\S]*?<\/style>/gi, '');

  // Find the FAQ section heading
  const headingRe = /<(h2|h3)\b[^>]*>[^<]*(?:Frequently Asked Questions|\bFAQs?\b)[^<]*<\/\1>/i;
  const hm = headingRe.exec(clean);
  if (!hm) return [];

  // Scope from heading to next </section> or </article> or </footer> (bounded)
  const start = hm.index + hm[0].length;
  const endCandidates = [
    clean.indexOf('</section>', start),
    clean.indexOf('</article>', start),
    clean.indexOf('<footer', start),
  ].filter((i) => i > start);
  const end = endCandidates.length ? Math.min(...endCandidates) : Math.min(clean.length, start + 15000);
  const chunk = clean.slice(start, end);

  const pairs = [];

  // Pattern 1: <details><summary>Q</summary>...A...</details>
  for (const dm of chunk.matchAll(/<details\b[^>]*>\s*<summary\b[^>]*>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>/gi)) {
    const q = stripTags(dm[1]);
    const a = stripTags(dm[2]);
    if (q.length >= 8 && a.length >= 10) pairs.push({ q, a });
  }
  if (pairs.length >= 2) return pairs;

  // Pattern 2: <button ...>Q</button> followed by <div ...>A</div>
  const btnPairs = [];
  for (const bm of chunk.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>\s*<div\b[^>]*>([\s\S]*?)<\/div>/gi)) {
    const q = stripTags(bm[1]);
    const a = stripTags(bm[2]);
    if (q.length >= 8 && q.includes('?') && a.length >= 15) btnPairs.push({ q, a });
  }
  if (btnPairs.length >= 2) return btnPairs;

  // Pattern 3: <h3|h4>Q</h3|h4> followed by <p>A</p>
  const hPairs = [];
  for (const hm2 of chunk.matchAll(/<(h3|h4)\b[^>]*>([\s\S]*?)<\/\1>\s*<p\b[^>]*>([\s\S]*?)<\/p>/gi)) {
    const q = stripTags(hm2[2]);
    const a = stripTags(hm2[3]);
    if (q.length >= 8 && a.length >= 15) hPairs.push({ q, a });
  }
  if (hPairs.length >= 2) return hPairs;

  return [];
}

function buildFaqJsonLd(pairs) {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: pairs.map(({ q, a }) => ({
      '@type': 'Question',
      name: q,
      acceptedAnswer: {
        '@type': 'Answer',
        text: a,
      },
    })),
  };
}

const files = fs.readdirSync(calcDir).filter((f) => f.endsWith('.html')).sort();
const updated = [];
const skipped = [];
const drift = [];

for (const f of files) {
  const full = path.join(calcDir, f);
  const html = fs.readFileSync(full, 'utf8');
  const pairs = extractFaqPairs(html);

  const faqScriptRe = /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let existingFaqMatch = null;
  let sm;
  while ((sm = faqScriptRe.exec(html)) !== null) {
    try {
      const obj = JSON.parse(sm[1]);
      if (obj['@type'] === 'FAQPage') {
        existingFaqMatch = { fullMatch: sm[0], index: sm.index, body: sm[1], obj, isGraph: false };
        break;
      }
      if (Array.isArray(obj['@graph'])) {
        const gi = obj['@graph'].findIndex((n) => n && n['@type'] === 'FAQPage');
        if (gi !== -1) {
          existingFaqMatch = { fullMatch: sm[0], index: sm.index, body: sm[1], obj: obj['@graph'][gi], wrapper: obj, graphIndex: gi, isGraph: true };
          break;
        }
      }
    } catch {}
  }

  if (pairs.length < 2) {
    if (existingFaqMatch) {
      skipped.push({ file: f, reason: `fewer than 2 extractable visible FAQ items (kept existing)` });
    } else {
      skipped.push({ file: f, reason: 'no extractable visible FAQ section (<2 items)' });
    }
    continue;
  }

  const desired = buildFaqJsonLd(pairs);
  const desiredJson = JSON.stringify(desired, null, 2);

  if (existingFaqMatch) {
    const curNames = (existingFaqMatch.obj.mainEntity || []).map((x) => x.name).join('||');
    const newNames = desired.mainEntity.map((x) => x.name).join('||');
    if (curNames === newNames) continue;

    if (checkOnly) {
      drift.push(f);
      continue;
    }

    const eol = html.includes('\r\n') ? '\r\n' : '\n';
    let outObj = desired;
    if (existingFaqMatch.isGraph) {
      existingFaqMatch.wrapper['@graph'][existingFaqMatch.graphIndex].mainEntity = desired.mainEntity;
      outObj = existingFaqMatch.wrapper;
    }
    const replacement = `<script type="application/ld+json">${eol}${JSON.stringify(outObj, null, 2).replace(/\n/g, eol)}${eol}</script>`;
    const next = html.slice(0, existingFaqMatch.index) + replacement + html.slice(existingFaqMatch.index + existingFaqMatch.fullMatch.length);
    fs.writeFileSync(full, next, 'utf8');
    updated.push({ file: f, action: 'updated', count: pairs.length });
  } else {
    if (checkOnly) {
      drift.push(f);
      continue;
    }
    const eol = html.includes('\r\n') ? '\r\n' : '\n';
    const block = `    <script type="application/ld+json">${eol}${desiredJson.replace(/\n/g, eol)}${eol}    </script>${eol}`;
    const next = html.replace(/<\/head>/i, `${block}</head>`);
    fs.writeFileSync(full, next, 'utf8');
    updated.push({ file: f, action: 'added', count: pairs.length });
  }
}

if (checkOnly) {
  if (drift.length === 0) {
    console.log(`gen-faq --check: OK (0 drift across ${files.length} files, ${skipped.length} skipped)`);
    process.exit(0);
  }
  console.log(`gen-faq --check: ${drift.length} file(s) with drift:`);
  for (const d of drift) console.log(`  - ${d}`);
  process.exit(1);
}

console.log(JSON.stringify({
  totalFiles: files.length,
  updatedCount: updated.length,
  addedCount: updated.filter((u) => u.action === 'added').length,
  replacedCount: updated.filter((u) => u.action === 'updated').length,
  skippedCount: skipped.length,
  sampleUpdated: updated.slice(0, 10),
}, null, 2));
