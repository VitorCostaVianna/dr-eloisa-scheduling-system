// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { getSafeRedirectPath } from './safe-redirect';

// Camada U (web). CA-4.1: o `next` do login e do refresh não pode levar para fora do site.
const ORIGIN = 'http://localhost:3000';
const REQUEST_URL = `${ORIGIN}/api/refresh-and-continue`;

/** O resultado é um caminho que, resolvido como o navegador faz, continua na nossa origem. */
function expectSameOriginPath(result: string) {
  expect(result).toMatch(/^\/(?![/\\])/);
  expect(new URL(result, ORIGIN).origin).toBe(ORIGIN);
}

describe('[CA-4.1] getSafeRedirectPath', () => {
  it.each([
    '/dashboard/pedidos/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    '/dashboard/agenda?semana=2026-11-09',
    '/dashboard/pedidos/abc#detalhe',
  ])('[CA-4.1] mantém o caminho interno %s', (value) => {
    expect(getSafeRedirectPath(value, REQUEST_URL)).toBe(value);
  });

  it.each([null, ''])('[CA-4.1] sem next (%j) cai em /dashboard', (value) => {
    expect(getSafeRedirectPath(value, REQUEST_URL)).toBe('/dashboard');
  });

  it.each([
    'https://evil.com',
    'https://evil.com/dashboard',
    'http://localhost:3001/dashboard',
    '//evil.com',
    '///evil.com',
    '/\\evil.com',
    '\\\\evil.com',
    '/\t/evil.com',
    '/\n/evil.com',
    '/\r\n/evil.com',
    ' //evil.com',
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    'java\tscript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'http://localhost:3000@evil.com',
  ])('[CA-4.1] next de outra origem %j cai em /dashboard', (value) => {
    expect(getSafeRedirectPath(value, REQUEST_URL)).toBe('/dashboard');
  });

  // Mesma origem no parsing, mas o caminho normalizado pode virar `//host` (relativo ao
  // protocolo): aqui só se exige que o resultado continue no site.
  it.each([
    '/.//evil.com',
    '/..//evil.com',
    '/%2e//evil.com',
    '/%2E%2E//evil.com',
    '/dashboard/..//evil.com',
    '/./\\evil.com',
    '/.\t//evil.com',
    '/.\n//evil.com',
    'http://localhost:3000//evil.com',
    '//localhost:3000//evil.com',
    '/%2F%2Fevil.com',
    '/%5Cevil.com',
    'https:evil.com',
    'evil.com',
  ])('[CA-4.1] %j nunca vira endereço de outra origem', (value) => {
    expectSameOriginPath(getSafeRedirectPath(value, REQUEST_URL));
  });
});
