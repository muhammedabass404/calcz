#!/usr/bin/env node
/**
 * tools/check-ids.mjs
 * Scans index.html and every calculators/*.html for dead DOM id references:
 *   - document.getElementById('x') / ("x")
 *   - querySelector('#x') / ("#x")
 * Checks each against all id="..." / id='...' attributes in the HTML (and any
 * dynamically assigned id="..." inside inline scripts/templates).
 * Prints: file:line  missing-id  [enclosing function]
 * Exits non-zero if any missing id reference is found.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const calcDir = path.join(repoRoot, 'calculators');

const targetFiles = [
  path.join(repoRoot, 'index.html'),
  ...fs.readdirSync(calcDir)
    .filter((f) => f.endsWith('.html'))
    .sort()
    .map((f) => path.join(calcDir, f)),
];

function stripHtmlComments(s) {
  return s.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '));
}

function collectDeclaredIds(html) {
  const ids = new Set();
  const clean = stripHtmlComments(html);

  // Static HTML id attributes (also catches template literals with static id="foo")
  const attrRe = /\bid\s*=\s*(?:"([^"${}]+)"|'([^'${}]+)')/g;
  let m;
  while ((m = attrRe.exec(clean)) !== null) {
    const val = (m[1] || m[2] || '').trim();
    if (val) ids.add(val);
  }

  // JS-created element ids: el.id = 'foo' / .setAttribute('id', 'foo')
  const jsIdRe = /\.id\s*=\s*['"]([A-Za-z0-9_:\-]+)['"]|setAttribute\(\s*['"]id['"]\s*,\s*['"]([A-Za-z0-9_:\-]+)['"]\s*\)/g;
  while ((m = jsIdRe.exec(clean)) !== null) {
    const val = (m[1] || m[2] || '').trim();
    if (val) ids.add(val);
  }

  // Dynamic template id prefixes: id="foo_${...}" or id="foo-${...}"
  const prefixes = [];
  const dynRe = /\bid\s*=\s*["']([A-Za-z0-9_:\-]+)\$\{/g;
  while ((m = dynRe.exec(clean)) !== null) {
    prefixes.push(m[1]);
  }

  return { ids, prefixes };
}

function stripJsCommentsPreserveLines(code) {
  let out = '';
  let i = 0;
  const n = code.length;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;

  while (i < n) {
    const ch = code[i];
    const next = code[i + 1];

    if (inSingle) {
      out += ch;
      if (ch === '\\' && i + 1 < n) { out += next; i += 2; continue; }
      if (ch === "'") inSingle = false;
      i++; continue;
    }
    if (inDouble) {
      out += ch;
      if (ch === '\\' && i + 1 < n) { out += next; i += 2; continue; }
      if (ch === '"') inDouble = false;
      i++; continue;
    }
    if (inTemplate) {
      out += ch;
      if (ch === '\\' && i + 1 < n) { out += next; i += 2; continue; }
      if (ch === '`') inTemplate = false;
      i++; continue;
    }

    if (ch === '/' && next === '/') {
      while (i < n && code[i] !== '\n') { out += ' '; i++; }
      continue;
    }
    if (ch === '/' && next === '*') {
      out += '  '; i += 2;
      while (i < n && !(code[i] === '*' && code[i + 1] === '/')) {
        out += code[i] === '\n' ? '\n' : ' ';
        i++;
      }
      if (i < n) { out += '  '; i += 2; }
      continue;
    }

    if (ch === "'") inSingle = true;
    else if (ch === '"') inDouble = true;
    else if (ch === '`') inTemplate = true;
    out += ch;
    i++;
  }
  return out;
}

function inferEnclosingFunction(lines, lineIdx) {
  for (let i = lineIdx; i >= Math.max(0, lineIdx - 120); i--) {
    const l = lines[i];
    let m;
    if ((m = l.match(/\bfunction\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/))) return m[1];
    if ((m = l.match(/\b(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:async\s*)?(?:function|\([^)]*\)\s*=>|[A-Za-z_$][A-Za-z0-9_$]*\s*=>)/))) return m[1];
    if ((m = l.match(/addEventListener\(\s*['"]([a-zA-Z]+)['"]/))) return `listener:${m[1]}`;
    if ((m = l.match(/\b([A-Za-z_$][A-Za-z0-9_$]*)\s*:\s*(?:async\s*)?function\b/))) return m[1];
  }
  return '<top-level>';
}

function lineNumberAt(text, idx) {
  let line = 1;
  for (let i = 0; i < idx; i++) {
    if (text.charCodeAt(i) === 10) line++;
  }
  return line;
}

const findings = [];
const filesWithHits = new Set();

for (const fullPath of targetFiles) {
  const rel = path.relative(repoRoot, fullPath).replace(/\\/g, '/');
  const html = fs.readFileSync(fullPath, 'utf8');
  const { ids: declaredIds, prefixes: dynPrefixes } = collectDeclaredIds(html);
  const hasId = (id) => declaredIds.has(id) || dynPrefixes.some((p) => id.startsWith(p));
  const fullLines = html.split(/\r?\n/);

  const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let sm;
  while ((sm = scriptRe.exec(html)) !== null) {
    const attrs = sm[1];
    if (/\bsrc\s*=/i.test(attrs)) continue;
    if (/application\/ld\+json|text\/x-mathjax-config|application\/json/i.test(attrs)) continue;

    const rawBody = sm[2];
    const bodyOffset = sm.index + sm[0].indexOf('>') + 1;
    const baseLine = lineNumberAt(html, bodyOffset);
    const body = stripJsCommentsPreserveLines(rawBody);

    // 1. document.getElementById('x')
    const getByIdRe = /\bgetElementById\(\s*(['"])([A-Za-z0-9_:\-]+)\1\s*\)/g;
    let rm;
    while ((rm = getByIdRe.exec(body)) !== null) {
      const id = rm[2];
      if (!hasId(id)) {
        const line = baseLine + lineNumberAt(body, rm.index) - 1;
        const fn = inferEnclosingFunction(fullLines, line - 1);
        findings.push({ file: rel, line, id, fn, api: 'getElementById' });
        filesWithHits.add(rel);
      }
    }

    // 2. querySelector('#x') (only simple single #id selectors, no combinators/classes/attrs)
    const qsRe = /\bquerySelector\(\s*(['"])#([A-Za-z0-9_:\-]+)\1\s*\)/g;
    while ((rm = qsRe.exec(body)) !== null) {
      const id = rm[2];
      if (!hasId(id)) {
        const line = baseLine + lineNumberAt(body, rm.index) - 1;
        const fn = inferEnclosingFunction(fullLines, line - 1);
        findings.push({ file: rel, line, id, fn, api: 'querySelector' });
        filesWithHits.add(rel);
      }
    }
  }
}

if (findings.length === 0) {
  console.log(`check-ids: OK (${targetFiles.length} files scanned, 0 missing id references)`);
  process.exit(0);
}

for (const f of findings) {
  console.log(`${f.file}:${f.line}  #${f.id}  (${f.api})  [${f.fn}]`);
}
console.error(`\ncheck-ids: ${findings.length} missing id reference(s) across ${filesWithHits.size} file(s).`);
process.exit(1);
