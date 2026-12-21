import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { assertMoitCertificateUrl, PENDING, pendingFields } from '../../apps/landing/src/config-checks.mjs';

describe('landing config checks', () => {
  it('accepts only an https online.gov.vn certificate URL when enabled', () => {
    assert.doesNotThrow(() => assertMoitCertificateUrl(false, ''));
    assert.doesNotThrow(() => assertMoitCertificateUrl(true, 'https://online.gov.vn/Home/AppDetails/1'));
    for (const url of ['', 'http://online.gov.vn/x', 'https://online.gov.vn.example.com/x', 'https://example.com/online.gov.vn', 'https://online.gov.vn@example.com/x']) {
      assert.throws(() => assertMoitCertificateUrl(true, url), /online\.gov\.vn/, url);
    }
  });

  it('lists config keys and policy lines that are still pending', () => {
    const policies = [{ path: '/a/', sections: [{ paragraphs: ['Đã rõ', `Thuế: ${PENDING}`] }] }];
    assert.deepEqual(pendingFields({ taxCode: PENDING, companyName: 'X' }, policies), ['site.config.json: taxCode', '/a/: Thuế']);
  });
});
