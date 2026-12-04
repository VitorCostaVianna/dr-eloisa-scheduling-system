// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { publicBookingFormSchema } from '@sistema-agendamento/shared-types';
import {
  PUBLIC_BOOKING_EXAMPLES,
  publicBookingPayload,
} from '../../../../packages/shared-types/fixtures/public-booking-examples';

describe('[RN-11] publicBookingFormSchema contra a tabela de exemplos', () => {
  it.each(PUBLIC_BOOKING_EXAMPLES.filter((e) => !e.apiOnly))('[W] $title', ({ patch, valid }) => {
    const result = publicBookingFormSchema.safeParse(publicBookingPayload(patch));
    expect(result.success).toBe(valid);
    // Inválido: o erro aponta o campo mexido.
    if (!result.success) {
      expect(result.error.issues.map((i) => i.path[0])).toEqual(
        expect.arrayContaining(Object.keys(patch)),
      );
    }
  });
});
