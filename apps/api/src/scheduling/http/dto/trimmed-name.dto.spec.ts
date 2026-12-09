import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { NAME_MAX } from '@sistema-agendamento/shared-types';
import { CreateAppointmentDto } from './create-appointment.dto';
import { EditContactDto } from './edit-contact.dto';
import { UpdatePatientDto } from './update-patient.dto';

// RN-11: o limite do nome vale depois do trim, como no DTO público.
describe.each<[string, new () => object, string]>([
  ['marcação direta (CreateAppointmentDto)', CreateAppointmentDto, 'name'],
  ['edição de contato (EditContactDto)', EditContactDto, 'contactName'],
  ['PATCH /patients/:id (UpdatePatientDto)', UpdatePatientDto, 'name'],
])('[RN-11] nome aparado antes de medir: %s', (_label, dto, field) => {
  // Só o campo do nome interessa: os demais obrigatórios ficam de fora do filtro.
  const nameRejected = async (value: unknown): Promise<boolean> => {
    const errors = await validate(plainToInstance(dto, { [field]: value }));
    return errors.some((e) => e.property === field);
  };

  it.each([
    [
      '100 caracteres úteis com espaços nas pontas',
      `  ${'a'.repeat(NAME_MAX)}  `,
    ],
    ['99 caracteres úteis com espaços nas pontas', ` ${'a'.repeat(99)} `],
    ['2 caracteres úteis com muitos espaços', `${' '.repeat(100)}Jo`],
  ])('aceita %s', async (_case, value) => {
    expect(await nameRejected(value)).toBe(false);
  });

  it.each([
    ['1 caractere útil', '  a  '],
    ['só espaços', '     '],
    ['101 caracteres úteis', 'a'.repeat(NAME_MAX + 1)],
    ['número', 12345],
  ])('recusa %s', async (_case, value) => {
    expect(await nameRejected(value)).toBe(true);
  });
});
