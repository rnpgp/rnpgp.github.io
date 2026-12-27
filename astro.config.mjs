// @ts-check
import { defineConfig } from 'astro/config';
import vue from '@astrojs/vue';
import sitemap from '@astrojs/sitemap';
import tailwindcss from '@tailwindcss/vite';

// The RNP 0.15 to 0.18.1 release train (eleven per-version posts) was folded
// into one digest post under the news editorial policy. The posts themselves
// live on in src/content/blog-archive/ — outside the blog glob, so they no
// longer build, list or feed — and every published URL redirects to the
// anchor that version carries in the digest. Astro emits a static stub page
// at the old path with the fragment intact in the meta refresh and the link,
// and keeps the stub out of the sitemap.
const RELEASE_TRAIN_DIGEST = '/blog/2026-12-28-rnp-0-15-to-0-18-1-release-train';
const foldedReleasePosts = {
  '2021-04-05-rnp-release-0-15': 'v0-15-0',
  '2021-05-31-rnp-release-0-15-1': 'v0-15-1',
  '2021-08-06-rnp-release-0-15-2': 'v0-15-2',
  '2022-01-20-rnp-release-0-16-0': 'v0-16-0',
  '2022-09-06-rnp-release-0-16-1': 'v0-16-1',
  '2022-09-22-rnp-release-0-16-2': 'v0-16-2',
  '2023-04-13-rnp-release-0-16-3': 'v0-16-3',
  '2023-05-01-rnp-release-0-17-0': 'v0-17-0',
  '2024-05-03-rnp-release-0-17-1': 'v0-17-1',
  '2025-06-19-rnp-release-0-18-0': 'v0-18-0',
  '2025-11-20-rnp-release-0-18-1': 'v0-18-1',
};
const releaseTrainRedirects = Object.fromEntries(
  Object.entries(foldedReleasePosts).map(([slug, anchor]) => [
    `/blog/${slug}`,
    `${RELEASE_TRAIN_DIGEST}/#${anchor}`,
  ]),
);

export default defineConfig({
  site: 'https://www.rnpgp.org',
  trailingSlash: 'always',
  // Collapse whitespace to a single space (pre-7 behavior) instead of JSX-style
  // removal, which glued text to adjacent elements ("deployment isMozilla").
  compressHTML: true,
  integrations: [vue(), sitemap()],
  redirects: releaseTrainRedirects,
  vite: {
    plugins: [tailwindcss()],
  },
  markdown: {
    shikiConfig: {
      themes: { light: 'github-light', dark: 'github-dark' },
    },
  },
});
