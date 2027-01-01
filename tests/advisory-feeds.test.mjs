import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  generateAdvisoryFeeds,
  validateAdvisoryFeeds,
  writeAdvisoryFeeds,
} from '../scripts/emit-advisory-feeds.mjs';

const NOW = new Date('2027-01-02T00:00:00Z');

function buildToTemp() {
  const dir = mkdtempSync(join(tmpdir(), 'rnpgp-advisory-feeds-'));
  const files = generateAdvisoryFeeds(undefined, NOW);
  writeAdvisoryFeeds(dir, files);
  return { dir, files };
}

test('advisory feeds emit CSAF 2.0, OpenVEX, and security.txt', () => {
  const { dir, files } = buildToTemp();
  assert.deepEqual(validateAdvisoryFeeds(dir), []);

  const expectedPaths = [
    '/.well-known/security.txt',
    '/security.txt',
    '/.well-known/csaf/provider-metadata.json',
    '/security/csaf/index.json',
    '/security/csaf/index.txt',
    '/security/csaf/ra-2023-04-11.json',
    '/security/csaf/ra-2025-11-20.json',
    '/security/csaf/ri-2021-01.json',
    '/security/vex/rnp.json',
    '/security/vex/CVE-2021-33589.json',
    '/security/vex/CVE-2023-29479.json',
    '/security/vex/CVE-2023-29480.json',
    '/security/vex/CVE-2025-13470.json',
  ];
  for (const rel of expectedPaths) {
    assert.ok(files.has(rel), `missing generated file ${rel}`);
  }

  const txt = readFileSync(join(dir, '.well-known', 'security.txt'), 'utf8');
  assert.match(txt, /^Contact: mailto:security@rnpgp\.org$/m);
  assert.match(txt, /^Canonical: https:\/\/www\.rnpgp\.org\/\.well-known\/security\.txt$/m);
  assert.match(txt, /^Policy: https:\/\/www\.rnpgp\.org\/security\/$/m);
  const expires = txt.match(/^Expires:\s*(\S+)/m)?.[1];
  assert.ok(expires);
  assert.ok(Date.parse(expires) > NOW.valueOf());
  assert.equal(
    readFileSync(join(dir, 'security.txt'), 'utf8'),
    txt,
    'security.txt convenience copy must match .well-known/security.txt',
  );
});

test('CSAF documents encode affected, not-affected, and fixed version ranges', () => {
  const { dir } = buildToTemp();
  const read = (rel) => JSON.parse(readFileSync(join(dir, rel), 'utf8'));

  const recent = read('security/csaf/ra-2025-11-20.json');
  assert.equal(recent.document.category, 'csaf_security_advisory');
  assert.equal(recent.document.csaf_version, '2.0');
  const recentVuln = recent.vulnerabilities.find((v) => v.cve === 'CVE-2025-13470');
  assert.ok(recentVuln);
  assert.deepEqual(recentVuln.product_status, {
    known_affected: ['rnp-0-18-0'],
    known_not_affected: ['rnp-lt-0-18-0'],
    fixed: ['rnp-ge-0-18-1'],
  });
  assert.match(recentVuln.remediations[0].details, /0\.18\.1/);
  assert.ok(recentVuln.scores.length > 0);
  assert.equal(recentVuln.cwe.id, 'CWE-330');
  const productIds = new Set(
    recent.product_tree.full_product_names.map((p) => p.product_id),
  );
  for (const id of [
    'rnp-0-18-0',
    'rnp-lt-0-18-0',
    'rnp-ge-0-18-1',
  ]) {
    assert.ok(productIds.has(id), `product tree missing ${id}`);
  }

  const multi = read('security/csaf/ra-2023-04-11.json');
  assert.equal(multi.vulnerabilities.length, 2);
  for (const vuln of multi.vulnerabilities) {
    assert.deepEqual(vuln.product_status, {
      known_affected: ['rnp-0-16-1-to-0-16-2'],
      known_not_affected: ['rnp-lt-0-16-1'],
      fixed: ['rnp-ge-0-16-3'],
    });
  }

  const early = read('security/csaf/ri-2021-01.json');
  assert.equal(early.vulnerabilities[0].cve, 'CVE-2021-33589');
  assert.deepEqual(early.vulnerabilities[0].product_status, {
    known_affected: ['rnp-lt-0-15-1'],
    fixed: ['rnp-ge-0-15-1'],
  });
  assert.match(
    early.document.references[0].url,
    /\/advisories\/ri-2021-001\/$/,
    'advisory reference must use the public page slug',
  );

  const index = read('security/csaf/index.json');
  assert.equal(index.publications.length, 3);
  const provider = read('.well-known/csaf/provider-metadata.json');
  assert.equal(provider.metadata.role, 'csaf_trusted_provider');
});

test('OpenVEX statements cover every known release boundary', () => {
  const { dir } = buildToTemp();
  const vex = JSON.parse(readFileSync(join(dir, 'security', 'vex', 'rnp.json'), 'utf8'));
  assert.equal(vex['@context'], 'https://openvex.dev/ns/v0.2.0');
  assert.equal(vex.version, 1);

  const byCve = new Map();
  for (const statement of vex.statements) {
    const cve = statement.vulnerability.name;
    if (!byCve.has(cve)) byCve.set(cve, []);
    byCve.get(cve).push(statement);
  }
  assert.deepEqual(
    [...byCve.keys()].sort(),
    ['CVE-2021-33589', 'CVE-2023-29479', 'CVE-2023-29480', 'CVE-2025-13470'],
  );

  const statusFor = (cve, version) => {
    const statement = byCve
      .get(cve)
      .find((s) => s.products.some((p) => p['@id'].endsWith(`@${version}`)));
    assert.ok(statement, `no VEX statement for ${cve}@${version}`);
    return statement.status;
  };

  // CVE-2025-13470: only 0.18.0 affected; 0.17.1 and earlier not affected;
  // 0.18.1 fixed.
  assert.equal(statusFor('CVE-2025-13470', '0.17.1'), 'not_affected');
  assert.equal(statusFor('CVE-2025-13470', '0.18.0'), 'affected');
  assert.equal(statusFor('CVE-2025-13470', '0.18.1'), 'fixed');

  // CVE-2023-29479 / 29480: 0.16.1 through 0.16.2 affected; 0.16.0 not
  // affected; 0.16.3 fixed.
  for (const cve of ['CVE-2023-29479', 'CVE-2023-29480']) {
    assert.equal(statusFor(cve, '0.16.0'), 'not_affected');
    assert.equal(statusFor(cve, '0.16.1'), 'affected');
    assert.equal(statusFor(cve, '0.16.2'), 'affected');
    assert.equal(statusFor(cve, '0.16.3'), 'fixed');
  }

  // CVE-2021-33589: versions before 0.15.1 affected; 0.15.1 fixed.
  assert.equal(statusFor('CVE-2021-33589', '0.15.0'), 'affected');
  assert.equal(statusFor('CVE-2021-33589', '0.15.1'), 'fixed');

  const notAffected = vex.statements.filter((s) => s.status === 'not_affected');
  assert.ok(notAffected.length >= 3);
  for (const statement of notAffected) {
    assert.equal(statement.justification, 'vulnerable_code_not_present');
  }

  const perCve = JSON.parse(
    readFileSync(join(dir, 'security', 'vex', 'CVE-2025-13470.json'), 'utf8'),
  );
  assert.equal(perCve['@id'], 'https://www.rnpgp.org/security/vex/CVE-2025-13470.json');
  assert.equal(perCve.statements.length, 3);
});

test('advisory feed generation is deterministic', () => {
  const a = generateAdvisoryFeeds(undefined, NOW);
  const b = generateAdvisoryFeeds(undefined, NOW);
  assert.deepEqual([...a.keys()], [...b.keys()]);
  for (const [key, value] of a) {
    assert.equal(b.get(key), value, `non-deterministic output for ${key}`);
  }
});

test('validator rejects missing or malformed advisory artifacts', () => {
  const { dir } = buildToTemp();
  writeFileSync(join(dir, 'security', 'vex', 'rnp.json'), '{"broken":true}\n');
  const errors = validateAdvisoryFeeds(dir);
  assert.ok(errors.some((e) => e.includes('/security/vex/rnp.json')));
});
