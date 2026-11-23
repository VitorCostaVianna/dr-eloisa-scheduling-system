import { Inject, Injectable } from '@nestjs/common';
import { DomainError } from '../../common/errors/domain-error';
import { CLOCK, type Clock } from '../../common/time/clock';
import { PrismaService } from '../../prisma/prisma.service';
import { AppointmentRepository } from '../infra/appointment.repository';
import { PatientRepository } from '../infra/patient.repository';
import { ProcedureRepository } from '../infra/procedure.repository';
import type { AppointmentView } from './direct-booking.service';

@Injectable()
export class AppointmentDetailService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly appointments: AppointmentRepository,
    private readonly patients: PatientRepository,
    private readonly procedures: ProcedureRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Detalhe de qualquer status; de outra profissional ou inexistente → NOT_FOUND. */
  async detail(professionalId: string, id: string): Promise<AppointmentView> {
    const now = this.clock.now();
    const appointment = await this.appointments.findById(
      this.prisma,
      professionalId,
      id,
    );
    if (!appointment) throw new DomainError('NOT_FOUND');
    const patient = await this.patients.findById(
      this.prisma,
      appointment.patientId,
    );
    if (!patient) throw new DomainError('NOT_FOUND');
    const procedure = appointment.serviceId
      ? await this.procedures.findOne(professionalId, appointment.serviceId)
      : null;
    return {
      appointment,
      patient,
      procedureName: procedure?.name ?? null,
      now,
    };
  }
}
