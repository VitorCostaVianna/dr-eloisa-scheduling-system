import type { PendingAppointmentDto } from '@sistema-agendamento/shared-types';
import {
  approvalDeadline,
  isLastMinuteRequest,
} from '../../domain/appointment-rules';
import { patientDiffers } from '../../domain/contact-edit';
import type { PendingRecord } from '../../infra/appointment.repository';

/** Sem telefone, e-mail, observação nem token. */
export function toPendingAppointmentDto(
  record: PendingRecord,
): PendingAppointmentDto {
  const { startAt, createdAt } = record;
  // RN-23/RN-24: o pedido em cima da hora não cancela às 24h; expira no início.
  const lastMinute = isLastMinuteRequest(createdAt, startAt);
  return {
    id: record.id,
    startAt: startAt.toISOString(),
    endAt: record.endAt.toISOString(),
    createdAt: createdAt.toISOString(),
    serviceId: record.serviceId,
    procedureName: record.procedureName,
    contactName: record.contactName,
    deadline: {
      kind: lastMinute ? 'EXPIRES' : 'AUTO_CANCEL',
      at: (lastMinute ? startAt : approvalDeadline(startAt)).toISOString(),
    },
    differs: patientDiffers(
      { name: record.contactName, email: record.contactEmail },
      record.patient,
    ),
  };
}
