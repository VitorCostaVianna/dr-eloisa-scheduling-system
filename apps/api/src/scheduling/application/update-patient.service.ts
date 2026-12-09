import { Injectable } from '@nestjs/common';
import {
  NAME_MAX,
  NAME_MIN,
  type PatientSummaryDto,
  type UpdatePatientRequest,
} from '@sistema-agendamento/shared-types';
import { DomainError } from '../../common/errors/domain-error';
import { PrismaService } from '../../prisma/prisma.service';
import { normalizeEmail, normalizeName } from '../domain/contact-edit';
import { PatientRepository } from '../infra/patient.repository';

@Injectable()
export class UpdatePatientService {
  constructor(
    private readonly patients: PatientRepository,
    private readonly prisma: PrismaService,
  ) {}

  /** RN-15: atualiza nome/e-mail do cadastro; nenhum agendamento muda. */
  async update(
    id: string,
    req: UpdatePatientRequest,
  ): Promise<PatientSummaryDto> {
    const name = req.name === undefined ? undefined : normalizeName(req.name);
    // A borda vê o texto cru; o limite vale depois do trim (RN-11).
    if (
      name !== undefined &&
      (name.length < NAME_MIN || name.length > NAME_MAX)
    ) {
      throw new DomainError('VALIDATION_FAILED', { fields: ['name'] });
    }
    const patient = await this.patients.update(this.prisma, id, {
      name,
      // Omitido mantém; null ou '' remove.
      email: req.email === undefined ? undefined : normalizeEmail(req.email),
    });
    if (!patient) throw new DomainError('NOT_FOUND');
    return patient;
  }
}
