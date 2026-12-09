import { Inject, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type {
  CancellationConfirmResponse,
  CancellationLookupResponse,
} from '@sistema-agendamento/shared-types';
import { DomainError } from '../../common/errors/domain-error';
import { CLOCK, type Clock } from '../../common/time/clock';
import { PrismaService } from '../../prisma/prisma.service';
import {
  AppointmentEvents,
  type AppointmentCancelled,
} from '../contracts/appointment-events';
import {
  effectiveStatus,
  openRequestStartBound,
  patientCancelPath,
} from '../domain/appointment-rules';
import {
  AppointmentRepository,
  type AppointmentRecord,
} from '../infra/appointment.repository';
import { ProcedureRepository } from '../infra/procedure.repository';
import { ProfessionalContextService } from './professional-context.service';

const TX_OPTIONS = { timeout: 10_000, maxWait: 10_000 } as const;

const TIMED_OUT: CancellationConfirmResponse = {
  status: 'CANCELLED',
  cancelReason: 'APPROVAL_TIMEOUT',
};

type CancelPath = 'T5' | 'T5b' | 'T10';

/** Cancelamento pelo link do paciente: lookup, T5, T5b e T10. */
@Injectable()
export class PatientCancellationService {
  private readonly logger = new Logger(PatientCancellationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly context: ProfessionalContextService,
    private readonly appointments: AppointmentRepository,
    private readonly procedures: ProcedureRepository,
    private readonly events: EventEmitter2,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Estado efetivo, sem gravar nada (RN-51, RN-54). Token sem agendamento: INVALID_LINK. */
  async lookup(token: string): Promise<CancellationLookupResponse> {
    const professionalId = await this.context.forPublic();
    const a = await this.findByLink(professionalId, token);
    const now = this.clock.now();
    const path = patientCancelPath(a, now);
    const procedure = a.serviceId
      ? await this.procedures.findOne(professionalId, a.serviceId)
      : null;
    return {
      startAt: a.startAt.toISOString(),
      endAt: a.endAt.toISOString(),
      procedureName: procedure?.name ?? null,
      ...effectiveStatus(a, now),
      // T5b não é botão: o paciente já vê o cancelamento por falta de aprovação (RN-54).
      canCancel: path === 'T5' || path === 'T10',
    };
  }

  /**
   * patientCancelPath: T5/T10 (PATIENT) ou T5b (cancelForApprovalTimeout); DENIED →
   * INVALID_STATE; token sem agendamento: INVALID_LINK. Evento depois do commit.
   */
  async confirm(token: string): Promise<CancellationConfirmResponse> {
    const professionalId = await this.context.forPublic();
    const a = await this.findByLink(professionalId, token);
    const now = this.clock.now();
    const path = patientCancelPath(a, now);
    if (path === 'DENIED') throw this.invalidState(a);

    const auditEventId = await this.apply(a, path, token, now);
    if (!auditEventId) return this.lostRace(professionalId, token, path);

    const reason = path === 'T5b' ? 'APPROVAL_TIMEOUT' : 'PATIENT';
    // Só depois do commit.
    await this.emitCancelled({
      appointmentId: a.id,
      auditEventId,
      occurredAt: now.toISOString(),
      actor: path === 'T5b' ? 'SYSTEM' : 'PATIENT',
      reason,
      previousStatus: path === 'T10' ? 'CONFIRMED' : 'PENDING',
      notifyPatient: true,
    });
    return { status: 'CANCELLED', cancelReason: reason };
  }

  /**
   * Sem lockSchedule nem FOR UPDATE: cancelar não muda intervalo, é uma linha só e o UPDATE
   * condicional decide a corrida (arquitetura §2.8). null: outra transação chegou antes.
   */
  private apply(
    a: AppointmentRecord,
    path: CancelPath,
    token: string,
    now: Date,
  ): Promise<string | null> {
    return this.prisma.$transaction(async (tx) => {
      if (path === 'T5b') {
        const timedOut = await this.appointments.cancelForApprovalTimeout(
          tx,
          a.id,
          now,
        );
        return timedOut?.auditEventId ?? null;
      }
      const result = await this.appointments.cancelByPatient(
        tx,
        {
          professionalId: a.professionalId,
          id: a.id,
          from: path === 'T5' ? 'PENDING' : 'CONFIRMED',
          startAt: path === 'T5' ? openRequestStartBound(a, now) : { gt: now },
          token,
        },
        now,
      );
      return result.ok ? result.auditEventId : null;
    }, TX_OPTIONS);
  }

  private async lostRace(
    professionalId: string,
    token: string,
    path: CancelPath,
  ): Promise<CancellationConfirmResponse> {
    const current = await this.findByLink(professionalId, token);
    // RN-54: o job chegou primeiro ao mesmo desfecho; o evento é dele.
    if (
      path === 'T5b' &&
      current.status === 'CANCELLED' &&
      current.cancelReason === 'APPROVAL_TIMEOUT'
    ) {
      return TIMED_OUT;
    }
    throw this.invalidState(current);
  }

  // Única saída para token sem agendamento: inexistente, malformado ou expurgado (CA-3.20).
  private async findByLink(
    professionalId: string,
    token: string,
  ): Promise<AppointmentRecord> {
    const a = await this.appointments.findByCancellationToken(
      this.prisma,
      professionalId,
      token,
    );
    if (!a) throw new DomainError('INVALID_LINK');
    return a;
  }

  private invalidState(a: AppointmentRecord): DomainError {
    return new DomainError('INVALID_STATE', { currentStatus: a.status });
  }

  private async emitCancelled(payload: AppointmentCancelled): Promise<void> {
    try {
      await this.events.emitAsync(AppointmentEvents.Cancelled, payload);
    } catch (err) {
      // O cancelamento já foi gravado: falha de listener não o desfaz.
      this.logger.error({
        event: 'appointment.cancelled.listener_failed',
        appointmentId: payload.appointmentId,
        error: err instanceof Error ? err.name : 'unknown',
      });
    }
  }
}
