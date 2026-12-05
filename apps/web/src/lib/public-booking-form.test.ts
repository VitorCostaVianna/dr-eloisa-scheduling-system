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

describe('[RN-11] o form envia nome e e-mail aparados', () => {
  it('[W] "  Maria Silva  " e "  maria@example.com  " saem sem os espaços das bordas', () => {
    const parsed = publicBookingFormSchema.parse(
      publicBookingPayload({ name: '  Maria Silva  ', email: '  maria@example.com  ' }),
    );
    expect(parsed.name).toBe('Maria Silva');
    expect(parsed.email).toBe('maria@example.com');
  });
});
