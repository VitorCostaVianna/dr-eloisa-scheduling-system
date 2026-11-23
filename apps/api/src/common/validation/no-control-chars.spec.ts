import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  NoControlChars,
  NoControlCharsExceptLineBreaks,
} from './no-control-chars';

class Sample {
  @NoControlChars()
  line: string;

  @NoControlCharsExceptLineBreaks()
  text: string;
}

async function errorsFor(line: string, text: string): Promise<string[]> {
  const errors = await validate(plainToInstance(Sample, { line, text }));
  return errors.map((e) => e.property).sort();
}

describe('NoControlChars', () => {
  it('linha única recusa qualquer controle, inclusive quebra de linha', async () => {
    expect(await errorsFor('a\nb', 'x')).toEqual(['line']);
    expect(await errorsFor('a\r\nb', 'x')).toEqual(['line']);
    expect(await errorsFor('a\u0007b', 'x')).toEqual(['line']);
    expect(await errorsFor('ok', 'x')).toEqual([]);
  });

  it('texto livre aceita \n e \r\n e recusa os demais controles', async () => {
    expect(await errorsFor('x', 'a\nb\r\nc')).toEqual([]);
    expect(await errorsFor('x', 'a\u0000b')).toEqual(['text']);
    expect(await errorsFor('x', 'a\tb')).toEqual(['text']);
    expect(await errorsFor('x', 'a\u007Fb')).toEqual(['text']);
  });
});
