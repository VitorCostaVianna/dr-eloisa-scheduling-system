import { randomUUID } from 'node:crypto';
import type { PublicBookingRequest } from '@sistema-agendamento/shared-types';
import { FAKE_CAPTCHA_PASS_TOKEN } from '../../src/scheduling/infra/captcha/fake-captcha-verifier';

/** Corpo válido de POST /public/appointments; cada chamada gera outra chave. */
export function makePublicBookingBody(
  p: Partial<PublicBookingRequest> & { startAt: string },
): PublicBookingRequest {
  return {
    idempotencyKey: randomUUID(),
    name: 'Maria Silva',
    phone: '(31) 98888-7777',
    email: 'maria@example.com',
    captchaToken: FAKE_CAPTCHA_PASS_TOKEN,
    website: '',
    ...p,
  };
}
