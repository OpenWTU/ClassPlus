import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSecurityHeaders,
  parseForbidNonWhitelisted,
  parseTrustProxy,
} from './http-security';

describe('http-security helpers', () => {
  it('parses TRUST_PROXY across defaults, booleans, hops, and CIDR lists', () => {
    assert.equal(parseTrustProxy(undefined), 'loopback');
    assert.equal(parseTrustProxy(''), 'loopback');
    assert.equal(parseTrustProxy('true'), true);
    assert.equal(parseTrustProxy('FALSE'), false);
    assert.equal(parseTrustProxy('1'), 1);
    assert.equal(parseTrustProxy('uniquelocal'), 'uniquelocal');
    assert.deepEqual(parseTrustProxy('loopback, 10.0.0.0/8'), ['loopback', '10.0.0.0/8']);
  });

  it('parses FORBID_NON_WHITELISTED strictly', () => {
    assert.equal(parseForbidNonWhitelisted(undefined), false);
    assert.equal(parseForbidNonWhitelisted('false'), false);
    assert.equal(parseForbidNonWhitelisted('true'), true);
    assert.equal(parseForbidNonWhitelisted(' TRUE '), true);
  });

  it('adds HSTS and strict CSP only in production', () => {
    const dev = buildSecurityHeaders(false);
    assert.equal(dev['X-Frame-Options'], 'DENY');
    assert.equal(dev['Strict-Transport-Security'], undefined);
    assert.equal(dev['Content-Security-Policy'], undefined);

    const prod = buildSecurityHeaders(true);
    assert.match(prod['Strict-Transport-Security'] ?? '', /max-age=31536000/);
    assert.equal(prod['Content-Security-Policy'], "default-src 'none'; frame-ancestors 'none'");
  });
});
