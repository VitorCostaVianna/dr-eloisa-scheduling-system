import { toAppointmentDto } from './appointment.presenter';
import type { AppointmentRecord } from '../../infra/appointment.repository';

const appointment: AppointmentRecord = {
  id: 'a1',
  professionalId: 'p1',
  patientId: 'pt1',
  serviceId: null,
  status: 'CONFIRMED',
  source: 'DENTIST',
  startAt: new Date('2026-11-09T13:00:00Z'),
  endAt: new Date('2026-11-09T13:30:00Z'),
  contactName: 'Maria Nova',
  contactEmail: null,
  notes: null,
  cancellationToken: 'segredo-do-token',
  confirmedAt: new Date('2026-11-09T11:00:00Z'),
  cancelledBy: null,
  cancelReason: null,
  closedAt: null,
  idempotencyKey: 'k',
  createdAt: new Date('2026-11-09T11:00:00Z'),
};
const patient = {
  id: 'pt1',
  name: 'Maria Antiga',
  phone: '+5511988887777',
  email: null,
};

describe('toAppointmentDto', () => {
  it('nunca expõe cancellationToken nem idempotencyKey', () => {
    const dto = toAppointmentDto(
      appointment,
      patient,
      null,
      new Date('2026-11-09T11:00:00Z'),
    );
    expect(JSON.stringify(dto)).not.toContain('segredo-do-token');
    expect(dto).not.toHaveProperty('cancellationToken');
    expect(dto).not.toHaveProperty('idempotencyKey');
  });

  // Temporário até a Tarefa 4: o caso de uso de editar contato ainda recusa PENDING.
  it('PENDING aberto não oferece EDIT_CONTACT enquanto o caso de uso o recusa', () => {
    const dto = toAppointmentDto(
      {
        ...appointment,
        status: 'PENDING',
        createdAt: new Date(appointment.startAt.getTime() - 48 * 3_600_000),
      },
      patient,
      null,
      new Date(appointment.startAt.getTime() - 30 * 3_600_000),
    );
    expect(dto.allowedActions).toEqual(['APPROVE', 'REJECT']);
  });

  it('allowedActions depende de "agora" e patientDiffers sinaliza o nome', () => {
    const before = toAppointmentDto(
      appointment,
      patient,
      null,
      new Date('2026-11-09T11:00:00Z'),
    );
    expect(before.allowedActions).toEqual([
      'RESCHEDULE',
      'CANCEL',
      'EDIT_CONTACT',
    ]);
    expect(before.patientDiffers).toEqual({ name: true, email: false });
    const after = toAppointmentDto(
      appointment,
      patient,
      null,
      new Date('2026-11-09T13:00:00Z'),
    );
    expect(after.allowedActions).toEqual(['COMPLETE', 'NO_SHOW']);
  });
});
