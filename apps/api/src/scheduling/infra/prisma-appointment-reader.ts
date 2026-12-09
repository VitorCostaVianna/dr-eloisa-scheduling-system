import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import type {
  AppointmentReader,
  AppointmentSnapshot,
} from '../contracts/appointment-reader';

// Só o que o contrato expõe: `notes` e telefone nunca saem daqui.
const SNAPSHOT_SELECT = {
  id: true,
  status: true,
  startAt: true,
  endAt: true,
  contactName: true,
  contactEmail: true,
  cancellationToken: true,
  rejectionMessage: true,
  suggestedStartAt: true,
  service: { select: { name: true } },
} satisfies Prisma.AppointmentSelect;

type Row = Prisma.AppointmentGetPayload<{ select: typeof SNAPSHOT_SELECT }>;

const toSnapshot = ({ service, ...row }: Row): AppointmentSnapshot => ({
  ...row,
  procedureName: service?.name ?? null,
});

@Injectable()
export class PrismaAppointmentReader implements AppointmentReader {
  constructor(private readonly prisma: PrismaService) {}

  async getSnapshot(id: string): Promise<AppointmentSnapshot | null> {
    const row = await this.prisma.appointment.findUnique({
      where: { id },
      select: SNAPSHOT_SELECT,
    });
    return row && toSnapshot(row);
  }

  async listConfirmedStartingBetween(
    from: Date,
    to: Date,
  ): Promise<AppointmentSnapshot[]> {
    const rows = await this.prisma.appointment.findMany({
      where: { status: 'CONFIRMED', startAt: { gte: from, lte: to } },
      orderBy: { startAt: 'asc' },
      select: SNAPSHOT_SELECT,
    });
    return rows.map(toSnapshot);
  }
}
