import { Injectable } from '@nestjs/common';
import type { PatientLookupResponse } from '@sistema-agendamento/shared-types';
import { DomainError } from '../../common/errors/domain-error';
import { PrismaService } from '../../prisma/prisma.service';
import { normalizeBrPhone } from '../domain/phone';
import { PatientRepository } from '../infra/patient.repository';

@Injectable()
export class PatientLookupService {
  constructor(
    private readonly patients: PatientRepository,
    private readonly prisma: PrismaService,
  ) {}

  /** Só leitura; o telefone chega no corpo do POST, nunca na URL. */
  async lookup(phoneRaw: string): Promise<PatientLookupResponse> {
    const phone = normalizeBrPhone(phoneRaw);
    if (phone === null) {
      throw new DomainError('VALIDATION_FAILED', { fields: ['phone'] });
    }
    const patient = await this.patients.findByPhone(this.prisma, phone);
    return {
      patient: patient && {
        id: patient.id,
        name: patient.name,
        phone: patient.phone,
        email: patient.email,
      },
    };
  }
}
