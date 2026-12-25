export interface ReleaseInfo {
  tag: string;
  name: string;
  url: string;
  /** Publication date in UTC, formatted as YYYY-MM-DD. */
  publishedAt: string;
}

export interface SiteReleases {
  /** Newest RNP release, including prereleases. */
  latest: ReleaseInfo;
  /** Newest stable (non-prerelease) RNP release. */
  stable: ReleaseInfo;
}

interface GitHubRelease {
  tag_name?: string | null;
  name?: string | null;
  html_url?: string | null;
  published_at?: string | null;
  created_at?: string | null;
  draft?: boolean;
  prerelease?: boolean;
}

/**
 * Pinned fallbacks for the home-page hero, used when the GitHub API is
 * unavailable or rate-limited. The stable fallback stays in sync with
 * `docs_ref` in src/content/software/rnp.md (and RNP_VERSION).
 */
export const FALLBACK_RELEASES: SiteReleases = {
  latest: {
    tag: 'v0.19.0-rc.2',
    name: 'RNP 0.19.0-rc.2',
    url: 'https://github.com/rnpgp/rnp/releases/tag/v0.19.0-rc.2',
    publishedAt: '2026-12-24',
  },
  stable: {
    tag: 'v0.18.1',
    name: 'RNP 0.18.1',
    url: 'https://github.com/rnpgp/rnp/releases/tag/v0.18.1',
    publishedAt: '2025-11-20',
  },
};

const RELEASES_API =
  'https://api.github.com/repos/rnpgp/rnp/releases?per_page=30';

function normalizeRelease(raw: GitHubRelease, fallback: ReleaseInfo): ReleaseInfo {
  const tag = raw.tag_name || fallback.tag;
  return {
    tag,
    name: raw.name || tag,
    url: raw.html_url || `https://github.com/rnpgp/rnp/releases/tag/${tag}`,
    publishedAt: (raw.published_at || raw.created_at || fallback.publishedAt).slice(0, 10),
  };
}

/**
 * Latest RNP release (including prereleases) and latest stable release,
 * resolved at build time from one GitHub releases API call with pinned
 * fallbacks for each.
 */
export async function getLatestReleases(): Promise<SiteReleases> {
  try {
    const res = await fetch(RELEASES_API, {
      headers: {
        'User-Agent': 'rnpgp.org-build',
        Accept: 'application/vnd.github+json',
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return FALLBACK_RELEASES;
    const data: unknown = await res.json();
    if (!Array.isArray(data)) return FALLBACK_RELEASES;

    const releases = (data as GitHubRelease[]).filter(
      (r) => Boolean(r?.tag_name) && !r?.draft,
    );
    const latest = releases[0];
    const stable = releases.find((r) => !r.prerelease);

    return {
      latest: latest ? normalizeRelease(latest, FALLBACK_RELEASES.latest) : FALLBACK_RELEASES.latest,
      stable: stable ? normalizeRelease(stable, FALLBACK_RELEASES.stable) : FALLBACK_RELEASES.stable,
    };
  } catch {
    return FALLBACK_RELEASES;
  }
}
