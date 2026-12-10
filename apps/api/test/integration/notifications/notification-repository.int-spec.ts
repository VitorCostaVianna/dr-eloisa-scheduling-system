import { NotificationRepository } from '../../../src/notifications/infra/notification.repository';
import { createTestApp, type TestApp } from '../../support/app';
import { clinicInstant } from '../../support/clock';
import { truncateAll } from '../../support/db';
import {
  makeAppointment,
  makeNotification,
  seedProfessional,
} from '../../support/factories';

describe('Repositório de notificações — integração', () => {
  let ctx: TestApp;
  let repository: NotificationRepository;
  let appointmentId: string;

  const since = clinicInstant('2026-11-10 07:00');

  beforeAll(async () => {
    ctx = await createTestApp();
    repository = ctx.app.get(NotificationRepository);
  });

  beforeEach(async () => {
    await truncateAll(ctx.prisma);
    const { professionalId } = await seedProfessional(ctx.prisma);
    ({ id: appointmentId } = await makeAppointment(ctx.prisma, {
      professionalId,
      startAt: clinicInstant('2026-11-10 14:00'),
    }));
  });

  afterAll(async () => {
    await truncateAll(ctx.prisma);
    await ctx.app.close();
  });

  describe('[RN-63] e-mail com o horário depois do momento do lembrete', () => {
    it('conta o que está PENDING', async () => {
      await makeNotification(ctx.prisma, {
        appointmentId,
        kind: 'confirmed',
        nextAttemptAt: since,
      });

      expect(await repository.hasScheduleEmailSince(appointmentId, since)).toBe(
        true,
      );
    });

    // O paciente não recebeu nem vai receber: não pode calar o lembrete.
    it('não conta a linha descartada sem envio (SKIPPED_STALE)', async () => {
      const { id } = await makeNotification(ctx.prisma, {
        appointmentId,
        kind: 'confirmed',
        nextAttemptAt: since,
      });

      await repository.markSkipped(id);

      expect(await repository.hasScheduleEmailSince(appointmentId, since)).toBe(
        false,
      );
    });
  });
});
