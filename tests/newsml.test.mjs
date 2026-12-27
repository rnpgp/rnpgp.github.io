import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import test from 'node:test';
import { loadMarkdownPosts, parseNewsMessage, validateOutput } from 'newsmlg2';

const POSTS_DIR = join('src', 'content', 'blog');
const ARCHIVE_DIR = join('src', 'content', 'blog-archive');
const DATED_POST_RE = /^\d{4}-\d{2}-\d{2}-.*\.(md|adoc)$/;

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
    const slugKey = canonical.replace('https://www.rnpgp.org/blog/', '').replace(/\/$/, '');
    canonicalsByKey.set(slugKey, canonical);
  }

  for (const post of posts) {
    const key = `${post.date}-${post.slug}`;
    const expectedCanonical = `https://www.rnpgp.org/blog/${key}/`;
    assert.equal(canonicalsByKey.get(key), expectedCanonical);
    assert.ok(existsSync(join(outDir, 'articles', key, 'newsml.xml')), `missing article newsml.xml for ${key}`);
    assert.ok(existsSync(join(outDir, 'articles', key, 'body.md')), `missing article body.md for ${key}`);
    assert.ok(existsSync(join('dist/blog', key, 'index.html')), `missing built page dist/blog/${key}/index.html`);
  }

  // Acceptance (a): no internal network-membership post in feed or built blog.
  const forbidden = /newsml-g2 feed|ribose news network|joins.*network/i;
  assert.doesNotMatch(indexXml, forbidden, 'internal network-membership post must not appear in feed');
  for (const post of posts) {
    assert.doesNotMatch(post.title ?? '', forbidden, `forbidden title in ${post.slug}`);
    assert.doesNotMatch(post.body ?? '', forbidden, `forbidden body in ${post.slug}`);
  }

  // Acceptance (b): the feed leads with the newest post, and the product launch
  // post is in the feed under its own canonical. Asserting a fixed headline went
  // stale as soon as a newer post shipped; derive the headline from the content.
  const newest = posts[0];
  const headlineItem = index.items[0];
  assert.equal(headlineItem.contentMeta?.headline, newest.title);
  assert.equal(
    headlineItem.itemMeta?.canonical,
    `https://www.rnpgp.org/blog/${newest.date}-${newest.slug}/`,
  );

  const launchCanonical = 'https://www.rnpgp.org/blog/2026-12-11-rnp-openpgp-for-everyone/';
  const launchItem = index.items.find((item) => item.itemMeta?.canonical === launchCanonical);
  assert.ok(launchItem, 'the launch post must be in the feed');
  assert.equal(
    launchItem.contentMeta?.headline,
    'RNP: Open-source OpenPGP with post-quantum support',
  );

  // Acceptance (c): /blog listing shows real content including the launch post.
  const blogIndexHtml = readFileSync('dist/blog/index.html', 'utf8');
  assert.match(blogIndexHtml, /RNP: Open-source OpenPGP with post-quantum support/);
  assert.match(blogIndexHtml, /2026-12-11-rnp-openpgp-for-everyone/);

  const firstRun = snapshotDir(outDir);
  execFileSync('node', ['scripts/emit-newsml.mjs'], { stdio: 'pipe' });
  const secondRun = snapshotDir(outDir);

  assert.deepStrictEqual([...secondRun.keys()], [...firstRun.keys()]);
  for (const [path, bytes] of firstRun) {
    assert.ok(bytes.equals(secondRun.get(path)), `non-deterministic output in ${path}`);
  }
});

test('the folded release-train posts redirect to their digest anchors', async () => {
  // The eleven "RNP version 0.x.y released" posts were folded into one digest
  // post under the news editorial policy. They live in
  // src/content/blog-archive/ — outside the blog glob, so they no longer build,
  // list or feed — but their published URLs are forever: every archived post
  // must redirect to an anchor the digest carries, the built stub must keep the
  // fragment, and the listing, sitemap and both feeds must no longer name it.
  const { default: astroConfig } = await import('../astro.config.mjs');
  const redirects = astroConfig.redirects ?? {};

  const archived = readdirSync(ARCHIVE_DIR)
    .filter((name) => DATED_POST_RE.test(name))
    .sort();
  assert.equal(archived.length, 11, 'expected the eleven folded release posts in the archive');

  const live = new Set(readdirSync(POSTS_DIR));
  const blogHtml = readFileSync(join('dist', 'blog', 'index.html'), 'utf8');
  const sitemapXml = readFileSync(join('dist', 'sitemap-0.xml'), 'utf8');
  const rssXml = readFileSync(join('dist', 'rss.xml'), 'utf8');
  const newsmlXml = readFileSync(join('dist', 'news-data', 'newsml.xml'), 'utf8');

  const digests = new Set();
  for (const name of archived) {
    const slug = name.replace(/\.adoc$/, '');
    assert.ok(!live.has(name), `${name} is both live and in the archive`);

    const target = redirects[`/blog/${slug}`];
    assert.ok(target, `${name} has no redirect from /blog/${slug}`);
    const [path, anchor] = target.split('#');
    assert.ok(anchor, `${name} redirects without an anchor (${target})`);
    assert.ok(path.endsWith('/'), `${name} redirects to a path with no trailing slash (${path})`);

    const digestSlug = path.replace(/^\/blog\//, '').replace(/\/$/, '');
    digests.add(digestSlug);
    const digestFile = join(POSTS_DIR, `${digestSlug}.adoc`);
    assert.ok(existsSync(digestFile), `${name} redirects to a post that does not exist (${path})`);
    assert.ok(
      readFileSync(digestFile, 'utf8').includes(`[[${anchor}]]`),
      `${digestFile} carries no [[${anchor}]] anchor`,
    );

    const digestHtml = readFileSync(join('dist', 'blog', digestSlug, 'index.html'), 'utf8');
    assert.ok(digestHtml.includes(`id="${anchor}"`), `built digest page is missing id="${anchor}"`);

    const stubFile = join('dist', 'blog', slug, 'index.html');
    assert.ok(existsSync(stubFile), `missing built redirect stub dist/blog/${slug}/index.html`);
    const stub = readFileSync(stubFile, 'utf8');
    assert.ok(
      stub.includes(`<meta http-equiv="refresh" content="0;url=${target}">`),
      `dist/blog/${slug}/index.html does not meta-refresh to ${target}`,
    );
    assert.ok(
      stub.includes(`href="${target}"`),
      `dist/blog/${slug}/index.html has no link carrying the anchor (${target})`,
    );

    assert.ok(!blogHtml.includes(`/blog/${slug}/"`), `the blog listing still links /blog/${slug}/`);
    assert.ok(!sitemapXml.includes(`/blog/${slug}/</loc>`), `the sitemap still lists /blog/${slug}/`);
    assert.ok(!rssXml.includes(`/blog/${slug}/`), `rss.xml still carries /blog/${slug}/`);
    assert.ok(!newsmlXml.includes(`/blog/${slug}/`), `newsml.xml still carries /blog/${slug}/`);
  }

  assert.deepStrictEqual(
    [...digests],
    ['2026-12-28-rnp-0-15-to-0-18-1-release-train'],
    'every folded post must redirect into the same digest',
  );
});
