import { ArgumentMetadata, PipeTransform } from '@nestjs/common';
import { DomainError } from '../errors/domain-error';
import { isStorableText } from './storable-text';

const ALLOW_UNSTORABLE_TEXT = Symbol('allowUnstorableText');

/** DTO cuja rota trata esse texto por conta própria (CA-3.20: o token é 404, não 400). */
export function AllowsUnstorableText(): ClassDecorator {
  return (target) =>
    Reflect.defineMetadata(ALLOW_UNSTORABLE_TEXT, true, target);
}

// O class-transformer é recursivo: um corpo aninhado demais estoura a pilha e vira 500.
const MAX_DEPTH = 32;

/** O contêiner da raiz é o nível 1. */
function exceedsMaxDepth(value: unknown): boolean {
  const pending: [unknown, number][] = [[value, 1]];
  while (pending.length > 0) {
    const [item, depth] = pending.pop()!;
    if (typeof item !== 'object' || item === null) continue;
    if (depth > MAX_DEPTH) return true;
    for (const child of Object.values(item)) pending.push([child, depth + 1]);
  }
  return false;
}

// Pilha explícita: um corpo muito aninhado não pode estourar a recursão.
function containsUnstorableText(value: unknown): boolean {
  const pending = [value];
  while (pending.length > 0) {
    const item = pending.pop();
    if (typeof item === 'string') {
      if (!isStorableText(item)) return true;
    } else if (typeof item === 'object' && item !== null) {
      for (const child of Object.values(item)) pending.push(child);
    }
  }
  return false;
}

/** Roda antes do ValidationPipe, em todo corpo. Só nomes de campo no erro, nunca valores. */
export class StorableBodyPipe implements PipeTransform {
  transform(value: unknown, metadata: ArgumentMetadata): unknown {
    if (metadata.type !== 'body') return value;
    // Antes da exceção por DTO: a profundidade vale para todo corpo.
    if (exceedsMaxDepth(value)) {
      throw new DomainError('VALIDATION_FAILED', {
        fields: [metadata.data ?? 'body'],
      });
    }
    if (!containsUnstorableText(value)) return value;
    const type: object | undefined = metadata.metatype;
    if (type && Reflect.getMetadata(ALLOW_UNSTORABLE_TEXT, type)) return value;

    const fields =
      typeof value === 'object' && value !== null
        ? Object.entries(value)
            .filter(([, child]) => containsUnstorableText(child))
            .map(([key]) => key)
        : [metadata.data ?? 'body'];
    throw new DomainError('VALIDATION_FAILED', { fields });
  }
}
