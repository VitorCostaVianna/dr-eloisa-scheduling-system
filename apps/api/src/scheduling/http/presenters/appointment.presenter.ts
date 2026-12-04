import type { AppointmentDto } from '@sistema-agendamento/shared-types';
import { allowedDentistActions } from '../../domain/appointment-rules';
import { patientDiffers } from '../../domain/contact-edit';
import type { AppointmentRecord } from '../../infra/appointment.repository';
import type { PatientRecord } from '../../infra/patient.repository';

/** Sem cancellationToken: o painel não precisa dele. */
export function toAppointmentDto(
  appointment: AppointmentRecord,
  patient: PatientRecord,
  procedureName: string | null,
  now: Date,
): AppointmentDto {
  return {
    id: appointment.id,
    status: appointment.status,
    source: appointment.source,
    startAt: appointment.startAt.toISOString(),
    endAt: appointment.endAt.toISOString(),
    serviceId: appointment.serviceId,
    procedureName,
    contactName: appointment.contactName,
    contactEmail: appointment.contactEmail,
    notes: appointment.notes,
    patient: {
      id: patient.id,
      name: patient.name,
      phone: patient.phone,
      email: patient.email,
    },
    patientDiffers: patientDiffers(
      { name: appointment.contactName, email: appointment.contactEmail },
      patient,
    ),
    confirmedAt: appointment.confirmedAt?.toISOString() ?? null,
    cancelledBy: appointment.cancelledBy,
    cancelReason: appointment.cancelReason,
    closedAt: appointment.closedAt?.toISOString() ?? null,
    // Até a Tarefa 4 o caso de uso de editar contato recusa PENDING: não oferecer o botão.
    allowedActions: allowedDentistActions(appointment, now).filter(
      (action) => appointment.status !== 'PENDING' || action !== 'EDIT_CONTACT',
    ),
  };
}
