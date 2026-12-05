import { Injectable } from '@nestjs/common';
import { lockSchedule } from '../../common/prisma/advisory-lock';
import { PrismaService } from '../../prisma/prisma.service';
import { purgeCutoff } from '../domain/purge-policy';
import { AppointmentRepository } from '../infra/appointment.repository';
import { PatientRepository } from '../infra/patient.repository';
import { ProfessionalContextService } from './professional-context.service';

// timeout maior que o das outras transações: a primeira rodada, ou a seguinte a dias parados,
// apaga o acumulado de uma vez, e um estouro desfaz tudo e se repetiria todo dia.
const TX_OPTIONS = { timeout: 30_000, maxWait: 10_000 } as const;

export interface PurgeResult {
  purgedAppointments: number;
  purgedPatients: number;
}

/** T14 (RN-70, RN-71). */
@Injectable()
export class AppointmentPurgeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly context: ProfessionalContextService,
    private readonly appointments: AppointmentRepository,
    private readonly patients: PatientRepository,
  ) {}

  /**
   * Uma transação (arquitetura §2.8): lockSchedule, apaga os encerrados com
   * closedAt <= purgeCutoff(now) e depois os pacientes que ficaram sem agendamento.
   * Não emite evento.
   */
  async run(now: Date): Promise<PurgeResult> {
    const professionalId = await this.context.forPublic();
    return this.prisma.$transaction(async (tx) => {
      // Quem cria agendamento (T1, T2) toma o mesmo lock: ninguém reaproveita um paciente
      // que está sendo apagado (CA-3.30).
      await lockSchedule(tx, professionalId);
      const purged = await this.appointments.deleteClosedUpTo(
        tx,
        professionalId,
        purgeCutoff(now),
      );
      const purgedPatients = await this.patients.deleteOrphans(
        tx,
        purged.map((a) => a.patientId),
      );
      return { purgedAppointments: purged.length, purgedPatients };
    }, TX_OPTIONS);
  }
}
