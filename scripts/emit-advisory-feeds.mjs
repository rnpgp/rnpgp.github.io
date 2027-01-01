#!/usr/bin/env node
/**
 * Emit machine-readable advisory documents for the RNP advisory portal:
 *
 *   /.well-known/security.txt            RFC 9116 security contact metadata
 *   /security.txt                        convenience copy of security.txt
 *   /.well-known/csaf/provider-metadata.json
 *   /security/csaf/index.json            CSAF index of published advisories
 *   /security/csaf/index.txt             plain-text CSAF index
 *   /security/csaf/<advisory-id>.json    CSAF 2.0 security advisory per advisory
 *   /security/vex/rnp.json               aggregate OpenVEX document
 *   /security/vex/<cve-id>.json          OpenVEX document per CVE
 *
 * The documents are derived from the advisory collection front matter, the
 * published CVE JSON records in public/cves/, and the release history below.
 * Output is deterministic for a given content set and build date.
 *
 * Usage: node scripts/emit-advisory-feeds.mjs [--out-dir dist] [--check]
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFrontmatter } from '../src/lib/frontmatter.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SITE = 'https://www.rnpgp.org';
const REPO = 'https://github.com/rnpgp/rnp';
const PURL_BASE = 'pkg:github/rnpgp/rnp';
const FEED_GENERATOR = 'rnpgp.org advisory feed generator';

/**
 * Stable RNP releases used for OpenVEX product statements. OpenVEX identifies
 * products by concrete purl/version; CSAF uses version-range product IDs below
 * so that affected/not-affected/fixed boundaries extend to future releases.
 * Add a release here when it is published; the generator validates that every
 * computed fix version appears in this list.
 */
export const KNOWN_RELEASES = [
  '0.9.0',
  '0.9.1',
  '0.9.2',
  '0.10.0',
  '0.11.0',
  '0.12.0',
  '0.13.0',
  '0.13.1',
  '0.14.0',
  '0.15.0',
  '0.15.1',
  '0.15.2',
  '0.16.0',
  '0.16.1',
  '0.16.2',
  '0.16.3',
  '0.17.0',
  '0.17.1',
  '0.18.0',
  '0.18.1',
];

const SECURITY_TXT_VALIDITY_DAYS = 180;

function compareVersions(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

function bumpPatch(version) {
  const parts = String(version).split('.').map(Number);
  while (parts.length < 3) parts.push(0);
  return `${parts[0]}.${parts[1]}.${parts[2] + 1}`;
}

function slugVersion(version) {
  return String(version).replace(/\./g, '-');
}

function advisoryDate(value) {
  if (value instanceof Date && !Number.isNaN(value.valueOf())) {
    return value.toISOString().replace(/\.\d{3}Z$/, 'Z');
  }
  const m = String(value ?? '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) throw new Error(`unable to parse advisory date: ${String(value)}`);
  return `${m[1]}-${m[2]}-${m[3]}T00:00:00Z`;
}

function isoDateOnly(iso) {
  return iso.slice(0, 10);
}

function securityTxtExpiry(now = new Date()) {
  const d = new Date(now.valueOf() + SECURITY_TXT_VALIDITY_DAYS * 86400 * 1000);
  return `${d.toISOString().slice(0, 10)}T00:00:00Z`;
}

function extractAffectedRanges(cve) {
  const cna = cve?.containers?.cna;
  if (!cna) throw new Error('CVE record has no CNA container');
  const versions = (cna.affected ?? []).flatMap((a) => a.versions ?? []);
  if (!versions.length) throw new Error('CVE record has no affected version ranges');

  const ranges = [];
  for (const v of versions) {
    const status = v.status ?? 'affected';
    if (status !== 'affected') continue;
    const version = v.version ?? '0';
    if (v.lessThan) {
      if (version === '0') {
        ranges.push({ kind: 'lt', upper: v.lessThan });
      } else {
        ranges.push({
          kind: 'range',
          lower: version,
          upper: v.lessThan,
          upperInclusive: false,
        });
      }
    } else if (v.lessThanOrEqual) {
      ranges.push({
        kind: 'range',
        lower: version,
        upper: v.lessThanOrEqual,
        upperInclusive: true,
      });
    } else if (version !== '0') {
      ranges.push({ kind: 'eq', version });
    } else {
      throw new Error('unrecognized affected version entry');
    }
  }
  if (!ranges.length) throw new Error('CVE record has no affected versions');
  return ranges;
}

function matchesRange(version, range) {
  switch (range.kind) {
    case 'lt':
      return compareVersions(version, range.upper) < 0;
    case 'eq':
      return compareVersions(version, range.version) === 0;
    case 'range': {
      const aboveLower = compareVersions(version, range.lower) >= 0;
      const belowUpper = range.upperInclusive
        ? compareVersions(version, range.upper) <= 0
        : compareVersions(version, range.upper) < 0;
      return aboveLower && belowUpper;
    }
    default:
      throw new Error(`unknown range kind: ${range.kind}`);
  }
}

function fixedVersionFor(ranges) {
  const fixedCandidates = ranges.map((range) => {
    if (range.kind === 'lt') return range.upper;
    if (range.kind === 'eq') return bumpPatch(range.version);
    return range.upperInclusive ? bumpPatch(range.upper) : range.upper;
  });
  return fixedCandidates.sort(compareVersions).at(-1);
}

function rangeProduct(range) {
  if (range.kind === 'lt') {
    return {
      id: `rnp-lt-${slugVersion(range.upper)}`,
      name: `RNP versions before ${range.upper}`,
    };
  }
  if (range.kind === 'eq') {
    return {
      id: `rnp-${slugVersion(range.version)}`,
      name: `RNP ${range.version}`,
    };
  }
  return {
    id: `rnp-${slugVersion(range.lower)}-to-${slugVersion(range.upper)}`,
    name: `RNP ${range.lower} through ${range.upper}`,
  };
}

function notAffectedRangeProduct(ranges) {
  let lower = null;
  for (const range of ranges) {
    if (range.kind === 'lt') return null;
    const start = range.kind === 'eq' ? range.version : range.lower;
    if (lower === null || compareVersions(start, lower) < 0) lower = start;
  }
  if (!lower) return null;
  return {
    id: `rnp-lt-${slugVersion(lower)}`,
    name: `RNP versions before ${lower}`,
  };
}

function openVexProduct(version) {
  const purl = `${PURL_BASE}@${version}`;
  return { '@id': purl, identifiers: { purl } };
}

function statusForRelease(version, ranges, fixed) {
  if (ranges.some((range) => matchesRange(version, range))) return 'affected';
  if (compareVersions(version, fixed) >= 0) return 'fixed';
  return 'not_affected';
}

function cveCreditNames(cna) {
  const names = [];
  for (const credit of cna.credits ?? []) {
    const value = String(credit.value ?? '').trim();
    if (value && !names.includes(value)) names.push(value);
  }
  return names;
}

function loadCveRecords(root) {
  const f = join(root, 'public', 'cves');
  const records = new Map();
  if (!existsSync(f)) return records;
  for (const name of readdirSync(f).filter((n) => /^CVE-.*\.json$/.test(n)).sort()) {
    records.set(name.replace(/\.json$/, ''), JSON.parse(readFileSync(join(f, name), 'utf8')));
  }
  return records;
}

function buildAdvisories(root) {
  const advisoriesDir = join(root, 'src', 'content', 'advisories');
  const cveRecords = loadCveRecords(root);
  const advisories = [];

  for (const file of readdirSync(advisoriesDir).filter((n) => n.endsWith('.adoc')).sort()) {
    const raw = readFileSync(join(advisoriesDir, file), 'utf8');
    const { frontMatter: fm } = parseFrontmatter(raw);
    const id = String(fm.id ?? file.replace(/\.adoc$/, ''));
    const date = advisoryDate(fm.date);
    const cveIds = String(fm.cve_id ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!id || !cveIds.length) throw new Error(`${file}: missing advisory id or cve_id`);

    const cves = cveIds.map((cveId) => {
      const record = cveRecords.get(cveId);
      if (!record) throw new Error(`${file}: no public/cves/${cveId}.json record`);
      const cna = record.containers.cna;
      const ranges = extractAffectedRanges(record);
      const fixed = fixedVersionFor(ranges);
      if (!KNOWN_RELEASES.includes(fixed)) {
        throw new Error(
          `${cveId}: computed fixed version ${fixed} is not in KNOWN_RELEASES`,
        );
      }
      const versions = KNOWN_RELEASES.map((version) => ({
        version,
        status: statusForRelease(version, ranges, fixed),
      }));
      const affectedProducts = ranges.map(rangeProduct);
      const fixedProduct = {
        id: `rnp-ge-${slugVersion(fixed)}`,
        name: `RNP ${fixed} and later`,
      };
      const notAffectedProduct = notAffectedRangeProduct(ranges);
      return {
        id: cveId,
        title: String(cna.title ?? cveId).trim(),
        description: String(cna.descriptions?.[0]?.value ?? cna.title ?? cveId)
          .replace(/\u00a0/g, ' ')
          .trim(),
        cwes: (cna.problemTypes ?? [])
          .flatMap((p) => p.descriptions ?? [])
          .filter((d) => d.type === 'CWE' && d.cweId)
          .map((d) => ({ id: d.cweId, name: d.description ?? d.cweId })),
        metrics: cna.metrics ?? [],
        references: (cna.references ?? [])
          .filter((r) => r.url)
          .map((r) => ({
            category: 'external',
            summary: String(r.name ?? r.url).trim(),
            url: r.url,
          })),
        credits: cveCreditNames(cna),
        ranges,
        fixed,
        versions,
        affectedProducts,
        fixedProduct,
        notAffectedProduct,
      };
    });

    advisories.push({
      file,
      slug: file.replace(/\.adoc$/, ''),
      id,
      date,
      title: String(fm.title ?? id).trim(),
      excerpt: String(fm.excerpt ?? fm.title ?? id).trim(),
      cves,
    });
  }

  advisories.sort((a, b) => a.date.localeCompare(b.date));
  return advisories;
}

function buildCsafVulnerability(cve, advisory) {
  const productStatus = {
    known_affected: cve.affectedProducts.map((p) => p.id),
  };
  if (cve.notAffectedProduct) {
    productStatus.known_not_affected = [cve.notAffectedProduct.id];
  }
  productStatus.fixed = [cve.fixedProduct.id];

  const scores = [];
  for (const metric of cve.metrics) {
    if (metric.cvssV3_1) {
      const v3 = metric.cvssV3_1;
      scores.push({
        cvss_v3: {
          version: String(v3.version ?? '3.1'),
          vectorString: v3.vectorString,
          baseScore: v3.baseScore,
          baseSeverity: v3.baseSeverity,
        },
        products: productStatus.known_affected,
      });
    }
  }

  const vulnerability = {
    cve: cve.id,
    title: cve.title,
    release_date: advisory.date,
    ids: [{ system_name: 'CVE', text: cve.id }],
    notes: [{ category: 'description', title: 'Description', text: cve.description }],
    product_status: productStatus,
    remediations: [
      {
        category: 'vendor_fix',
        details: `Upgrade to RNP ${cve.fixed} or later.`,
        product_ids: productStatus.known_affected,
      },
    ],
  };
  if (cve.cwes.length) {
    vulnerability.cwe = { id: cve.cwes[0].id, name: cve.cwes[0].name };
  }
  if (scores.length) vulnerability.scores = scores;
  if (cve.references.length) vulnerability.references = cve.references;
  return vulnerability;
}

function uniqueProducts(cves) {
  const map = new Map();
  for (const cve of cves) {
    for (const p of [...cve.affectedProducts, cve.notAffectedProduct, cve.fixedProduct]) {
      if (p) map.set(p.id, p);
    }
  }
  return [...map.values()];
}

function publisher(namespace = SITE) {
  return { category: 'vendor', name: 'Ribose', namespace };
}

function tracking({ id, date, version = '1', summary = 'Initial release', updated = date }) {
  return {
    current_release_date: updated,
    id,
    initial_release_date: date,
    revision_history: [{ date, number: version, summary }],
    status: 'final',
    version,
  };
}

function buildCsafAdvisory(advisory) {
  const products = uniqueProducts(advisory.cves);
  return {
    document: {
      category: 'csaf_security_advisory',
      csaf_version: '2.0',
      distribution: { text: 'Public', tlp: { label: 'WHITE' } },
      lang: 'en',
      notes: [
        { category: 'summary', title: 'Summary', text: advisory.excerpt },
      ],
      publisher: publisher(),
      references: [
        {
          category: 'self',
          summary: 'Advisory page',
          url: `${SITE}/advisories/${advisory.slug}/`,
        },
      ],
      title: advisory.title,
      tracking: tracking({ id: advisory.id, date: advisory.date }),
    },
    product_tree: {
      branches: [
        {
          category: 'vendor',
          name: 'Ribose',
          branches: [
            {
              category: 'product_name',
              name: 'RNP',
              product: {
                name: 'RNP',
                product_id: 'rnp',
                product_identification_helper: { purl: PURL_BASE },
              },
            },
          ],
        },
      ],
      full_product_names: products.map((p) => ({
        name: p.name,
        product_id: p.id,
        product_identification_helper: { purl: PURL_BASE },
      })),
    },
    vulnerabilities: advisory.cves.map((cve) => buildCsafVulnerability(cve, advisory)),
  };
}

function openVexStatementsForCve(cve, advisory) {
  const timestamp = advisory.date;
  const vulnerability = {
    '@id': `https://nvd.nist.gov/vuln/detail/${cve.id}`,
    name: cve.id,
    description: cve.title,
  };
  const byStatus = new Map();
  for (const { version, status } of cve.versions) {
    if (!byStatus.has(status)) byStatus.set(status, []);
    byStatus.get(status).push(version);
  }
  const statements = [];
  for (const status of ['affected', 'not_affected', 'fixed']) {
    const versions = byStatus.get(status) ?? [];
    if (!versions.length) continue;
    const statement = {
      vulnerability,
      timestamp,
      products: versions.map(openVexProduct),
      status,
    };
    if (status === 'affected') {
      statement.action_statement = `Upgrade to RNP ${cve.fixed} or later.`;
    } else if (status === 'not_affected') {
      statement.justification = 'vulnerable_code_not_present';
      statement.impact_statement = `RNP ${versions.join(', ')} does not contain the vulnerability; it affects ${cve.ranges
        .map((r) => rangeText(r))
        .join(' and ')}.`;
    } else {
      statement.action_statement = `RNP ${cve.fixed} and later contain the fix; no action is required.`;
    }
    statements.push(statement);
  }
  return statements;
}

function rangeText(range) {
  if (range.kind === 'lt') return `versions before ${range.upper}`;
  if (range.kind === 'eq') return `version ${range.version}`;
  return `versions ${range.lower} through ${range.upper}`;
}

function buildOpenVexDocument({ id, timestamp, statements }) {
  return {
    '@context': 'https://openvex.dev/ns/v0.2.0',
    '@id': id,
    author: 'Ribose',
    timestamp,
    version: 1,
    statements,
  };
}

function buildCsafIndex(advisories) {
  const newest = advisories.at(-1);
  const oldest = advisories[0];
  const updated = newest?.date ?? oldest?.date ?? '2027-01-01T00:00:00Z';
  const first = oldest?.date ?? updated;
  return {
    document: {
      category: 'csaf_index',
      csaf_version: '2.0',
      distribution: { text: 'Public', tlp: { label: 'WHITE' } },
      lang: 'en',
      publisher: publisher(),
      title: 'RNP CSAF advisory index',
      tracking: tracking({
        id: 'RNP-CSAF-INDEX',
        date: first,
        updated: updated,
        summary: `${advisories.length} advisory publication(s)`,
      }),
    },
    publications: advisories.map((advisory) => ({
      category: 'csaf_security_advisory',
      title: advisory.title,
      tracking: tracking({ id: advisory.id, date: advisory.date }),
    })),
  };
}

function buildCsafIndexText(advisories) {
  const lines = ['released,title,path'];
  for (const advisory of advisories) {
    const title = advisory.title.replace(/"/g, '""');
    lines.push(
      `${isoDateOnly(advisory.date)},"${title}","${advisory.id.toLowerCase()}.json"`,
    );
  }
  return `${lines.join('\n')}\n`;
}

function buildProviderMetadata(advisories) {
  const updated = advisories.at(-1)?.date ?? '2027-01-01T00:00:00Z';
  const first = advisories[0]?.date ?? updated;
  return {
    document: {
      category: 'csaf_provider',
      csaf_version: '2.0',
      distribution: { text: 'Public', tlp: { label: 'WHITE' } },
      lang: 'en',
      publisher: publisher(),
      title: 'RNP CSAF trusted provider metadata',
      tracking: tracking({
        id: 'RNP-CSAF-PROVIDER',
        date: first,
        updated,
        summary: 'Initial provider metadata',
      }),
    },
    list: [
      {
        mirrors: [
          {
            category: 'primary',
            url: `${SITE}/security/csaf/`,
          },
        ],
        name: 'RNP security advisories',
        publisher: publisher(),
        tlp: { label: 'WHITE' },
      },
    ],
    metadata: {
      last_updated: updated,
      lists: [
        {
          category: 'csaf_security_advisory',
          name: 'RNP CSAF advisories',
          path: 'index.json',
          summary: 'CSAF 2.0 security advisories for RNP.',
        },
      ],
      publisher: publisher(),
      role: 'csaf_trusted_provider',
    },
  };
}

function buildSecurityTxt(now = new Date()) {
  const expires = securityTxtExpiry(now);
  return [
    'Contact: mailto:security@rnpgp.org',
    `Contact: ${REPO}/security/advisories/new`,
    `Contact: ${SITE}/feedback/`,
    `Expires: ${expires}`,
    'Preferred-Languages: en',
    `Canonical: ${SITE}/.well-known/security.txt`,
    `Policy: ${SITE}/security/`,
    `Policy: ${REPO}/blob/main/SECURITY.md`,
    `Acknowledgments: ${SITE}/security/`,
    '',
  ].join('\n');
}

function json(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/**
 * Build every generated advisory artifact. Returns a Map of dist-relative URL
 * paths (with leading slash) to UTF-8 contents.
 */
export function generateAdvisoryFeeds(root = ROOT, now = new Date()) {
  const advisories = buildAdvisories(root);
  const files = new Map();

  files.set('/.well-known/security.txt', buildSecurityTxt(now));
  files.set('/security.txt', buildSecurityTxt(now));
  files.set(
    '/.well-known/csaf/provider-metadata.json',
    json(buildProviderMetadata(advisories)),
  );
  files.set('/security/csaf/index.json', json(buildCsafIndex(advisories)));
  files.set('/security/csaf/index.txt', buildCsafIndexText(advisories));

  const timestamp = advisories.at(-1)?.date ?? new Date(0).toISOString();
  const allStatements = [];
  const allCveIds = new Set();

  for (const advisory of advisories) {
    files.set(
      `/security/csaf/${advisory.id.toLowerCase()}.json`,
      json(buildCsafAdvisory(advisory)),
    );
    for (const cve of advisory.cves) {
      if (allCveIds.has(cve.id)) {
        throw new Error(`duplicate CVE ${cve.id} across advisories`);
      }
      allCveIds.add(cve.id);
      const statements = openVexStatementsForCve(cve, advisory);
      allStatements.push(...statements);
      files.set(
        `/security/vex/${cve.id}.json`,
        json(
          buildOpenVexDocument({
            id: `${SITE}/security/vex/${cve.id}.json`,
            timestamp: advisory.date,
            statements,
          }),
        ),
      );
    }
  }

  files.set(
    '/security/vex/rnp.json',
    json(
      buildOpenVexDocument({
        id: `${SITE}/security/vex/rnp.json`,
        timestamp,
        statements: allStatements,
      }),
    ),
  );
  return files;
}

function validateCsafDocument(doc, path, errors) {
  if (doc?.document?.csaf_version !== '2.0') {
    errors.push(`${path}: document.csaf_version must be 2.0`);
  }
  if (!doc?.document?.title) errors.push(`${path}: missing document.title`);
  if (!doc?.document?.tracking?.current_release_date) {
    errors.push(`${path}: missing document.tracking.current_release_date`);
  }
  if (!Array.isArray(doc?.vulnerabilities) || !doc.vulnerabilities.length) {
    errors.push(`${path}: no vulnerabilities`);
    return;
  }
  const productIds = new Set();
  for (const branch of doc.product_tree?.branches ?? []) {
    const walk = (b) => {
      if (b.product?.product_id) productIds.add(b.product.product_id);
      for (const child of b.branches ?? []) walk(child);
    };
    walk(branch);
  }
  for (const product of doc.product_tree?.full_product_names ?? []) {
    if (!product.product_id) errors.push(`${path}: full product missing product_id`);
    else productIds.add(product.product_id);
  }
  for (const vuln of doc.vulnerabilities) {
    if (!vuln.cve) errors.push(`${path}: vulnerability missing cve`);
    const status = vuln.product_status ?? {};
    const keys = ['known_affected', 'known_not_affected', 'fixed'];
    let statusCount = 0;
    for (const key of keys) {
      const ids = status[key];
      if (ids === undefined) continue;
      if (!Array.isArray(ids) || !ids.length) {
        errors.push(`${path}: ${vuln.cve} product_status.${key} must be non-empty`);
      } else {
        statusCount += 1;
        for (const id of ids) {
          if (!productIds.has(id)) {
            errors.push(`${path}: ${vuln.cve} references unknown product ${id}`);
          }
        }
      }
    }
    if (statusCount < 2) {
      errors.push(`${path}: ${vuln.cve} has incomplete product_status`);
    }
    if (!Array.isArray(vuln.remediations) || !vuln.remediations.length) {
      errors.push(`${path}: ${vuln.cve} missing remediation`);
    }
  }
}

function validateOpenVexDocument(doc, path, errors) {
  if (doc?.['@context'] !== 'https://openvex.dev/ns/v0.2.0') {
    errors.push(`${path}: invalid OpenVEX @context`);
  }
  if (doc?.version !== 1) errors.push(`${path}: OpenVEX version must be 1`);
  if (!Array.isArray(doc?.statements) || !doc.statements.length) {
    errors.push(`${path}: OpenVEX has no statements`);
    return;
  }
  const allowed = new Set(['not_affected', 'affected', 'fixed', 'under_investigation']);
  for (const statement of doc.statements) {
    if (!statement.vulnerability?.name) {
      errors.push(`${path}: statement missing vulnerability.name`);
    }
    if (!allowed.has(statement.status)) {
      errors.push(`${path}: invalid statement status ${statement.status}`);
    }
    if (!Array.isArray(statement.products) || !statement.products.length) {
      errors.push(`${path}: statement missing products`);
    }
    if (statement.status === 'not_affected') {
      if (!statement.justification && !statement.impact_statement) {
        errors.push(`${path}: not_affected statement needs justification or impact_statement`);
      }
    }
  }
}

/**
 * Validate the generated advisory artifacts under a directory. Returns an
 * array of error strings (empty when valid).
 */
export function validateAdvisoryFeeds(distDir) {
  const errors = [];
  const readText = (rel) => {
    const p = join(distDir, rel.replace(/^\//, ''));
    if (!existsSync(p)) {
      errors.push(`${rel}: missing`);
      return null;
    }
    return readFileSync(p, 'utf8');
  };
  const readJson = (rel) => {
    const text = readText(rel);
    if (text === null) return null;
    try {
      return JSON.parse(text);
    } catch (err) {
      errors.push(`${rel}: invalid JSON (${err.message})`);
      return null;
    }
  };

  for (const rel of ['/.well-known/security.txt', '/security.txt']) {
    const text = readText(rel);
    if (text === null) continue;
    for (const field of ['Contact', 'Expires', 'Canonical', 'Policy']) {
      if (!new RegExp(`^${field}:\\s*\\S`, 'm').test(text)) {
        errors.push(`${rel}: missing ${field}`);
      }
    }
    const expires = text.match(/^Expires:\s*(\S+)/m)?.[1];
    if (!expires || Number.isNaN(Date.parse(expires))) {
      errors.push(`${rel}: invalid Expires value`);
    } else if (Date.parse(expires) <= Date.now()) {
      errors.push(`${rel}: Expires is in the past`);
    }
  }

  const provider = readJson('/.well-known/csaf/provider-metadata.json');
  if (provider) {
    if (provider.document?.category !== 'csaf_provider') {
      errors.push('provider-metadata.json: wrong document category');
    }
    if (provider.metadata?.role !== 'csaf_trusted_provider') {
      errors.push('provider-metadata.json: wrong metadata role');
    }
    if (!Array.isArray(provider.metadata?.lists) || !provider.metadata.lists.length) {
      errors.push('provider-metadata.json: missing metadata lists');
    }
  }

  const index = readJson('/security/csaf/index.json');
  const publicationIds = new Set();
  if (index) {
    if (!Array.isArray(index.publications) || !index.publications.length) {
      errors.push('index.json: missing publications');
    }
    for (const pub of index.publications ?? []) {
      const id = pub.tracking?.id;
      if (!id) {
        errors.push('index.json: publication missing tracking.id');
        continue;
      }
      publicationIds.add(id.toLowerCase());
    }
  }

  const csafDir = join(distDir, 'security', 'csaf');
  if (existsSync(csafDir)) {
    for (const name of readdirSync(csafDir).filter((n) => n.endsWith('.json'))) {
      if (name === 'index.json') continue;
      const doc = readJson(`/security/csaf/${name}`);
      if (!doc) continue;
      validateCsafDocument(doc, `/security/csaf/${name}`, errors);
      const id = doc.document?.tracking?.id;
      if (id && !publicationIds.has(id.toLowerCase())) {
        errors.push(`/security/csaf/${name}: ${id} absent from index.json`);
      }
    }
  }

  const vexDir = join(distDir, 'security', 'vex');
  if (existsSync(vexDir)) {
    for (const name of readdirSync(vexDir).filter((n) => n.endsWith('.json'))) {
      const doc = readJson(`/security/vex/${name}`);
      if (doc) validateOpenVexDocument(doc, `/security/vex/${name}`, errors);
    }
  }

  return errors;
}

/** Write generated files beneath distDir, pruning stale generated JSON files. */
export function writeAdvisoryFeeds(distDir, files) {
  for (const subdir of ['security/csaf', 'security/vex']) {
    const abs = join(distDir, subdir);
    if (!existsSync(abs)) continue;
    for (const name of readdirSync(abs).filter((n) => n.endsWith('.json') || n.endsWith('.txt'))) {
      unlinkSync(join(abs, name));
    }
  }
  for (const [rel, content] of files) {
    const abs = join(distDir, rel.replace(/^\//, ''));
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
}

function parseArgs(argv) {
  let outDir = join(ROOT, 'dist');
  let checkOnly = false;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--out-dir') {
      outDir = resolve(argv[++i] ?? '');
    } else if (argv[i] === '--check') {
      checkOnly = true;
    } else {
      throw new Error(`unknown argument: ${argv[i]}`);
    }
  }
  return { outDir, checkOnly };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { outDir, checkOnly } = parseArgs(process.argv.slice(2));
  if (checkOnly) {
    const errors = validateAdvisoryFeeds(outDir);
    if (errors.length) {
      for (const e of errors) console.error(`advisory-feeds: ${e}`);
      process.exit(1);
    }
    console.log(`advisory-feeds: OK (${outDir})`);
  } else {
    const files = generateAdvisoryFeeds(ROOT);
    writeAdvisoryFeeds(outDir, files);
    const errors = validateAdvisoryFeeds(outDir);
    if (errors.length) {
      for (const e of errors) console.error(`advisory-feeds: ${e}`);
      process.exit(1);
    }
    console.log(`advisory-feeds: ${files.size} file(s) -> ${outDir}`);
  }
}
