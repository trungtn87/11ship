import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { generateWebLegalSource, GENERATED_PATH } from '../../scripts/legal/official-legal.mjs';

const read = (path) => readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), 'utf8');
const policyDart = read('mobile/packages/n11_shared/lib/src/account/legal_policy_draft.dart');
const session = read('mobile/packages/n11_shared/lib/src/account/session_controller.dart');
const termsContent = JSON.parse(read('apps/backend/src/platform/legal/terms-content.json'));
const privacyContent = JSON.parse(read('apps/backend/src/platform/legal/privacy-content.json'));
const doc = read('docs/current/M01-terms-page-20261112.md');
const env = read('ops/vinahost/production.env.example');

function parseDartSections(name) {
  const start = policyDart.indexOf(`const List<LegalPolicySection> ${name} = <LegalPolicySection>[`);
  assert.ok(start >= 0, `${name} not found`);
  const end = policyDart.indexOf('\n];', start);
  assert.ok(end > start, `${name} is not closed`);
  const block = policyDart.slice(start, end);
  const sections = [];
  const sectionRe = /LegalPolicySection\(\s*title: "((?:[^"\\]|\\.)*)",\s*paragraphs: <String>\[([\s\S]*?)\],?\s*\),/g;
  let match;
  while ((match = sectionRe.exec(block)) !== null) {
    const paragraphs = [];
    const literalRe = /"((?:[^"\\]|\\.)*)"/g;
    let literal;
    let rest = match[2];
    while ((literal = literalRe.exec(match[2])) !== null) {
      paragraphs.push(literal[1]);
    }
    rest = rest.replace(literalRe, '').replace(/,/g, '').trim();
    assert.equal(rest, '', `${name}: unexpected content in a paragraph list`);
    sections.push({ title: match[1], paragraphs });
  }
  const declared = (block.match(/LegalPolicySection\(/g) ?? []).length;
  assert.equal(sections.length, declared, `${name}: every LegalPolicySection must parse`);
  for (const section of sections) {
    assert.ok(!/\\/.test(section.title + section.paragraphs.join('')), `${name}: backslash escapes are not expected in the mirror`);
  }
  return sections;
}

function assertSameSections(dart, backend, label) {
  assert.deepStrictEqual(
    backend.map((s) => ({ title: s.title, paragraphs: s.paragraphs })),
    dart.map((s) => ({ title: s.title, paragraphs: s.paragraphs })),
    `${label}: the app mirror and the public page differ`,
  );
}

const dartTerms = parseDartSections('kTermsPolicySections');
const dartPrivacy = parseDartSections('kPrivacyPolicySections');
const backendTerms = termsContent.sections;
const backendPrivacy = privacyContent.sections;

const dartConst = (name) => {
  const match = new RegExp(`const String ${name} = '([^']+)';`).exec(policyDart);
  assert.ok(match, `${name} not found`);
  return match[1];
};

describe('consent texts and versions', () => {
  it('the Owner-approved texts have 16 terms sections and 12 privacy sections on both sides', () => {
    assert.equal(dartTerms.length, 16);
    assert.equal(dartPrivacy.length, 12);
    assert.equal(backendTerms.length, 16);
    assert.equal(backendPrivacy.length, 12);
  });

  it('the app texts equal the public page texts in both directions (order, titles and every paragraph)', () => {
    assertSameSections(dartTerms, backendTerms, 'terms');
    assertSameSections(dartPrivacy, backendPrivacy, 'privacy');
  });

  it('the two-way check fails when one paragraph is removed on either side or one is added', () => {
    const removedOnDart = dartTerms.map((s, i) => (i === 3 ? { ...s, paragraphs: s.paragraphs.slice(1) } : s));
    const addedOnBackend = backendPrivacy.map((s, i) => (i === 0 ? { ...s, paragraphs: [...s.paragraphs, 'extra'] } : s));
    assert.throws(() => assertSameSections(removedOnDart, backendTerms, 'terms'), /differ/);
    assert.throws(() => assertSameSections(dartPrivacy, addedOnBackend, 'privacy'), /differ/);
    const droppedSection = backendTerms.slice(1);
    assert.throws(() => assertSameSections(dartTerms, droppedSection, 'terms'), /differ/);
  });

  it('the privacy text keeps the Owner-approved Shipper data statement', () => {
    assert.ok(policyDart.includes('Shipper: hồ sơ cá nhân, biển số xe, trạng thái nhận đơn'));
    assert.ok(policyDart.includes('thông tin tài khoản ngân hàng khi cần đối soát và thanh toán.'));
  });

  it('the version the app sends is the pair the production template configures on the server', () => {
    const terms = /kConsentTermsVersion = '([^']+)'/.exec(session)?.[1];
    const privacy = /kConsentPrivacyVersion = '([^']+)'/.exec(session)?.[1];
    assert.equal(env.match(/^CLIENT_AUTH_TERMS_VERSION=(.+)$/m)?.[1], terms);
    assert.equal(env.match(/^CLIENT_AUTH_PRIVACY_VERSION=(.+)$/m)?.[1], privacy);
    assert.ok(doc.includes(`\`${terms}\``) && doc.includes(`\`${privacy}\``));
  });

  it('the Dart policy versions and the public pages report the same versions', () => {
    const terms = /kConsentTermsVersion = '([^']+)'/.exec(session)?.[1];
    const privacy = /kConsentPrivacyVersion = '([^']+)'/.exec(session)?.[1];
    assert.equal(dartConst('kTermsPolicyVersion'), terms);
    assert.equal(dartConst('kPrivacyPolicyVersion'), privacy);
    assert.equal(termsContent.version, terms);
    assert.equal(privacyContent.version, privacy);
  });

  it('the browser copy of the official texts is generated from the backend pages and is up to date', () => {
    assert.equal(read(GENERATED_PATH), generateWebLegalSource(fileURLToPath(new URL('../../', import.meta.url))), `${GENERATED_PATH} is out of date: run node scripts/legal/official-legal.mjs --write`);
  });
});
