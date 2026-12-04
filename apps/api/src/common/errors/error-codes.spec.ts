import { errorBody } from './domain-error';
import { ERROR_MESSAGE, ERROR_STATUS } from './error-codes';

describe('códigos de erro', () => {
  const expected = {
    VALIDATION_FAILED: 400,
    NOT_FOUND: 404,
    UNSUPPORTED_MEDIA_TYPE: 415,
    PROCEDURE_NAME_TAKEN: 409,
    INVALID_DURATION: 422,
    PROCEDURE_INACTIVE: 422,
    NOT_A_HOLIDAY: 422,
    APPOINTMENT_OVERLAP: 409,
    INVALID_STATE: 409,
    BLOCK_AFFECTED_CHANGED: 409,
    IDEMPOTENCY_KEY_REUSED: 422,
    START_IN_PAST: 422,
    ALREADY_STARTED: 422,
    OUTCOME_TOO_EARLY: 422,
    INVALID_KEEP_IDS: 422,
    BLOCK_TOO_MANY_AFFECTED: 422,
    SLOT_UNAVAILABLE: 409,
    BOOKING_NOT_ALLOWED: 422,
    INVALID_LINK: 404,
    APPROVAL_EXPIRED: 409,
    CAPTCHA_FAILED: 422,
  };

  it('ERROR_STATUS e ERROR_MESSAGE têm as mesmas chaves e cobrem os 21 códigos', () => {
    const codes = Object.keys(expected).sort();
    expect(Object.keys(ERROR_STATUS).sort()).toEqual(codes);
    expect(Object.keys(ERROR_MESSAGE).sort()).toEqual(codes);
  });

  it('cada código mapeia para o status HTTP combinado', () => {
    expect(ERROR_STATUS).toEqual(expected);
  });

  it('toda mensagem é um texto não vazio', () => {
    for (const msg of Object.values(ERROR_MESSAGE)) {
      expect(msg.trim().length).toBeGreaterThan(0);
    }
  });

  it('nenhuma mensagem tem chaves nem interpolação', () => {
    for (const msg of Object.values(ERROR_MESSAGE)) {
      expect(msg).not.toMatch(/[{}]|\$\{/);
    }
  });
});

describe('[RN-18] mensagem de BOOKING_NOT_ALLOWED', () => {
  const original = process.env.CLINIC_PHONE;
  afterEach(() => {
    if (original === undefined) delete process.env.CLINIC_PHONE;
    else process.env.CLINIC_PHONE = original;
  });

  it('é a frase da RN-18 com o telefone de CLINIC_PHONE', () => {
    process.env.CLINIC_PHONE = '(31) 3333-4444';
    expect(errorBody('BOOKING_NOT_ALLOWED').message).toBe(
      'Não foi possível concluir seu pedido pelo site. Entre em contato com a clínica pelo telefone (31) 3333-4444.',
    );
  });

  it.each([undefined, '', '   '])(
    'sem telefone configurado (%p) não deixa a frase quebrada',
    (value) => {
      if (value === undefined) delete process.env.CLINIC_PHONE;
      else process.env.CLINIC_PHONE = value;
      expect(errorBody('BOOKING_NOT_ALLOWED').message).toBe(
        'Não foi possível concluir seu pedido pelo site. Entre em contato com a clínica por telefone.',
      );
    },
  );

  it('os demais códigos ignoram CLINIC_PHONE', () => {
    process.env.CLINIC_PHONE = '(31) 3333-4444';
    expect(errorBody('SLOT_UNAVAILABLE').message).toBe(
      ERROR_MESSAGE.SLOT_UNAVAILABLE,
    );
  });
});
