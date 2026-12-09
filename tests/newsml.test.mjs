import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import test from 'node:test';
import { loadMarkdownPosts, parseNewsMessage, validateOutput } from 'newsmlg2';

function snapshotDir(dir) {
  const files = new Map();
  function walk(current) {
    for (const entry of readdirSync(current).sort()) {
      const full = join(current, entry);
      if (statSync(full).isDirectory()) {
        walk(full);
      } else {
        files.set(relative(dir, full), readFileSync(full));
      }
    }
  }
  walk(dir);
  return files;
}

test('NewsML-G2 spoke emission and site canonicals', () => {
  // Run astro build + emit-newsml directly to avoid network-dependent prebuild (fetch-sources).
  execFileSync('npx', ['astro', 'build'], { stdio: 'pipe' });
  execFileSync('node', ['scripts/emit-newsml.mjs'], { stdio: 'pipe' });

  const outDir = 'dist/news-data';
  assert.deepStrictEqual(validateOutput(outDir), []);

  const posts = loadMarkdownPosts({ contentDir: 'src/content/blog' });
  assert.ok(posts.length > 0, 'expected at least one dated post');

  const indexXml = readFileSync(join(outDir, 'newsml.xml'), 'utf8');
  const index = parseNewsMessage(indexXml);

  assert.equal((indexXml.match(/<newsItem\b/g) ?? []).length, posts.length);
  assert.equal(index.items.length, posts.length);
  assert.equal(readdirSync(join(outDir, 'articles')).length, posts.length);

  const canonicalsByKey = new Map();
  for (const item of index.items) {
    const canonical = item.itemMeta?.canonical ?? '';
    const slugKey = canonical.replace('https://www.rnpgp.org/blog/', '');
    canonicalsByKey.set(slugKey, canonical);
  }

  for (const post of posts) {
    const key = `${post.date}-${post.slug}`;
    const expectedCanonical = `https://www.rnpgp.org/blog/${key}`;
    assert.equal(canonicalsByKey.get(key), expectedCanonical);
    assert.ok(existsSync(join(outDir, 'articles', key, 'newsml.xml')), `missing article newsml.xml for ${key}`);
    assert.ok(existsSync(join(outDir, 'articles', key, 'body.md')), `missing article body.md for ${key}`);
    assert.ok(existsSync(join('dist/blog', key, 'index.html')), `missing built page dist/blog/${key}/index.html`);
  }

  const firstRun = snapshotDir(outDir);
  execFileSync('node', ['scripts/emit-newsml.mjs'], { stdio: 'pipe' });
  const secondRun = snapshotDir(outDir);

  assert.deepStrictEqual([...secondRun.keys()], [...firstRun.keys()]);
  for (const [path, bytes] of firstRun) {
    assert.ok(bytes.equals(secondRun.get(path)), `non-deterministic output in ${path}`);
  }
});
