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
  };

  it('ERROR_STATUS e ERROR_MESSAGE têm as mesmas chaves e cobrem os 16 códigos', () => {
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
