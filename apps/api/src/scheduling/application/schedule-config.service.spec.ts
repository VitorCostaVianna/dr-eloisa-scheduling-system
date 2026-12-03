import { Logger } from '@nestjs/common';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import { DomainError } from '../../common/errors/domain-error';
import type { Clock } from '../../common/time/clock';
import type { PrismaService } from '../../prisma/prisma.service';
import type { AppointmentRepository } from '../infra/appointment.repository';
import type { ScheduleRepository } from '../infra/schedule.repository';
import { ScheduleConfigService } from './schedule-config.service';

describe('ScheduleConfigService.deleteBlock', () => {
  const professionalId = 'prof-1';
  let repo: { deleteBlock: jest.Mock };
  let service: ScheduleConfigService;
  let log: jest.SpyInstance;

  beforeEach(() => {
    log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    repo = { deleteBlock: jest.fn() };
    service = new ScheduleConfigService(
      repo as unknown as ScheduleRepository,
      {} as PrismaService,
      {} as AppointmentRepository,
      {} as EventEmitter2,
      {} as Clock,
    );
  });

  afterEach(() => jest.restoreAllMocks());

  it('registra block.deleted só com o blockId, sem o motivo', async () => {
    repo.deleteBlock.mockResolvedValue(1);

    await service.deleteBlock(professionalId, 'block-1');

    expect(repo.deleteBlock).toHaveBeenCalledWith(professionalId, 'block-1');
    expect(log.mock.calls).toStrictEqual([
      [{ event: 'block.deleted', blockId: 'block-1' }],
    ]);
  });

  it('bloqueio inexistente → NOT_FOUND, sem log', async () => {
    repo.deleteBlock.mockResolvedValue(0);

    await expect(
      service.deleteBlock(professionalId, 'block-1'),
    ).rejects.toEqual(new DomainError('NOT_FOUND'));
    expect(log).not.toHaveBeenCalled();
  });
});
