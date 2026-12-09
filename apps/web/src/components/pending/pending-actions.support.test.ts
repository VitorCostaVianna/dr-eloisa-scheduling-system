import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ERROR_MESSAGE } from '@/lib/api-errors';
import { sendPatientUpdate, sendRejectBatch } from './pending-actions';

const fetchMock = vi.fn();
beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('pending-actions', () => {
  it('falha de rede vira ok:false, sem lançar', async () => {
    fetchMock.mockRejectedValue(new TypeError('offline'));
    const failure = { ok: false, message: DEFAULT_ERROR_MESSAGE };
    await expect(sendRejectBatch(['a'])).resolves.toEqual(failure);
    await expect(sendPatientUpdate('p1', { name: 'Ana' })).resolves.toEqual(failure);
  });
});
