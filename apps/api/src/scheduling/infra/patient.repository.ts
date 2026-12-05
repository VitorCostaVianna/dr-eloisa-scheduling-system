import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { Db } from './appointment.repository';

export interface PatientRecord {
  id: string;
  name: string;
  phone: string;
  email: string | null;
}

const PATIENT_SELECT = {
  id: true,
  name: true,
  phone: true,
  email: true,
} satisfies Prisma.PatientSelect;

@Injectable()
export class PatientRepository {
  /** O telefone já chega em E.164 (domain/phone.ts). */
  findByPhone(db: Db, phone: string): Promise<PatientRecord | null> {
    return db.patient.findUnique({ where: { phone }, select: PATIENT_SELECT });
  }

  findById(db: Db, id: string): Promise<PatientRecord | null> {
    return db.patient.findUnique({ where: { id }, select: PATIENT_SELECT });
  }

  /** RN-15: campo omitido não muda; nunca o telefone. Inexistente → null. */
  async update(
    db: Db,
    id: string,
    data: { name?: string; email?: string | null },
  ): Promise<PatientRecord | null> {
    const { count } = await db.patient.updateMany({ where: { id }, data });
    return count === 0 ? null : this.findById(db, id);
  }

  /** T14: apaga, entre estes ids, quem ficou sem nenhum agendamento. Devolve quantos. */
  deleteOrphans(tx: Prisma.TransactionClient, ids: string[]): Promise<number> {
    return tx.$executeRaw`
      DELETE FROM "Patient" p
      WHERE p."id" = ANY(${ids}::text[])
        AND NOT EXISTS (SELECT 1 FROM "Appointment" a WHERE a."patientId" = p."id")`;
  }

  create(
    tx: Prisma.TransactionClient,
    p: { name: string; phone: string; email: string | null },
  ): Promise<PatientRecord> {
    return tx.patient.create({ data: p, select: PATIENT_SELECT });
  }
}
