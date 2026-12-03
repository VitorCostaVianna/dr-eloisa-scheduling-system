import type { EventEmitter2 } from '@nestjs/event-emitter';
import type { PrismaService } from '../../prisma/prisma.service';
import type { AppointmentRepository } from '../infra/appointment.repository';
import type { PatientRepository } from '../infra/patient.repository';
import type { ProcedureRepository } from '../infra/procedure.repository';
import { DirectBookingService } from './direct-booking.service';

describe('DirectBookingService: repetição', () => {
  it('não devolve o telefone junto do registro do agendamento', async () => {
    const startAt = new Date('2027-01-05T13:00:00.000Z');
    const appointments = {
      findByIdempotencyKey: jest.fn().mockResolvedValue({
        id: 'appointment-1',
        startAt,
        endAt: new Date('2027-01-05T13:30:00.000Z'),
        serviceId: null,
        contactName: 'Paciente Teste',
        contactEmail: null,
        notes: null,
        patientPhone: '+5531999990000',
      }),
    };
    const patients = {
      findByPhone: jest.fn().mockResolvedValue({ id: 'patient-1' }),
    };
    const service = new DirectBookingService(
      {} as PrismaService,
      appointments as unknown as AppointmentRepository,
      patients as unknown as PatientRepository,
      {} as ProcedureRepository,
      {} as EventEmitter2,
      { now: () => new Date('2027-01-04T12:00:00.000Z') },
    );

    const view = await service.create('professional-1', {
      idempotencyKey: '4b0f6f0e-2a53-4c1e-9a57-0d6a3f1b2c11',
      startAt: startAt.toISOString(),
      durationMinutes: 30,
      name: 'Paciente Teste',
      phone: '31999990000',
      notifyPatient: false,
    });

    expect(view.appointment.id).toBe('appointment-1');
    expect(view.appointment).not.toHaveProperty('patientPhone');
  });
});
