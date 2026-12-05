import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/time/clock';
import { PrismaService } from '../../prisma/prisma.service';
import {
  AppointmentRepository,
  type PendingRecord,
} from '../infra/appointment.repository';

export interface PendingListView {
  items: PendingRecord[];
}

@Injectable()
export class PendingAppointmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly appointments: AppointmentRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** CA-3.22: pedidos abertos, ordenados por início; vencidos ficam fora (RN-26). */
  async list(professionalId: string): Promise<PendingListView> {
    const items = await this.appointments.findOpenPending(
      this.prisma,
      professionalId,
      this.clock.now(),
    );
    return { items };
  }

  /** Mesmo critério de `list`. */
  count(professionalId: string): Promise<number> {
    return this.appointments.countOpenPending(
      this.prisma,
      professionalId,
      this.clock.now(),
    );
  }
}
