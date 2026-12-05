import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  PUBLIC_BOOKING_EXAMPLES,
  publicBookingPayload,
} from '../../../../../../packages/shared-types/fixtures/public-booking-examples';
import { PublicBookingDto } from './public-booking.dto';

// Mesmas opções do ValidationPipe de produção (configure-app).
async function invalidFields(
  payload: Record<string, unknown>,
): Promise<string[]> {
  const dto = plainToInstance(PublicBookingDto, payload);
  const errors = await validate(dto, {
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  return errors.map((e) => e.property);
}

describe('[RN-11] PublicBookingDto contra a tabela de exemplos', () => {
  it.each(PUBLIC_BOOKING_EXAMPLES)(
    '$title',
    async ({ patch, valid, formTrims }) => {
      const fields = await invalidFields(publicBookingPayload(patch));
      // Inválido: só o campo mexido é recusado.
      expect(fields).toEqual(valid && !formTrims ? [] : Object.keys(patch));
    },
  );

  it.each(['professionalId', 'status', 'source', 'durationMinutes'])(
    'recusa o campo extra %s',
    async (field) => {
      expect(
        await invalidFields(publicBookingPayload({ [field]: 'x' })),
      ).toEqual([field]);
    },
  );
});
