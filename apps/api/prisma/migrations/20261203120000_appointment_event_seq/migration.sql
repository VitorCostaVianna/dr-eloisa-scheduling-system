-- Ordem da trilha (AppointmentEvent.seq). Editado à mão: o Prisma geraria BIGSERIAL, que
-- numera as linhas existentes na ordem física. Aqui o backfill segue ("createdAt", "id") e o
-- estado final é o mesmo do BIGSERIAL (mesmo nome de sequence, OWNED BY, DEFAULT nextval).

-- AlterTable
ALTER TABLE "AppointmentEvent" ADD COLUMN "seq" BIGINT;

CREATE SEQUENCE "AppointmentEvent_seq_seq" AS BIGINT OWNED BY "AppointmentEvent"."seq";

-- Backfill das linhas existentes
UPDATE "AppointmentEvent" AS e
SET "seq" = o."position"
FROM (
    SELECT "id", row_number() OVER (ORDER BY "createdAt", "id") AS "position"
    FROM "AppointmentEvent"
) AS o
WHERE e."id" = o."id";

-- Próximo valor = maior seq + 1 (1 em tabela vazia)
SELECT setval('"AppointmentEvent_seq_seq"', COALESCE(MAX("seq"), 0) + 1, false)
FROM "AppointmentEvent";

ALTER TABLE "AppointmentEvent"
    ALTER COLUMN "seq" SET DEFAULT nextval('"AppointmentEvent_seq_seq"'),
    ALTER COLUMN "seq" SET NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "AppointmentEvent_seq_key" ON "AppointmentEvent"("seq");
