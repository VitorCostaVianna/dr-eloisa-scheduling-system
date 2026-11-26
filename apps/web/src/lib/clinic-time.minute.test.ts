// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { formatMinuteOfDay } from './clinic-time';

// Camada W. Apoio da Tarefa 10: minuto local do dia -> 'HH:mm' (grade e slot picker).
// RN-30: marcação direta em passos de 15 min; formatMinuteOfDay dá a hora do clique na grade.
describe('[RN-30] formatMinuteOfDay (hora do clique na grade)', () => {
  it('[W] formata com dois dígitos', () => {
    expect(formatMinuteOfDay(0)).toBe('00:00');
    expect(formatMinuteOfDay(7 * 60)).toBe('07:00');
    expect(formatMinuteOfDay(18 * 60 + 45)).toBe('18:45');
  });

  it('[W] fora de 0..1439 ou não inteiro lança', () => {
    expect(() => formatMinuteOfDay(-1)).toThrow();
    expect(() => formatMinuteOfDay(1440)).toThrow();
    expect(() => formatMinuteOfDay(1.5)).toThrow();
  });
});
