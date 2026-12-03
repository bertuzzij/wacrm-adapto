import { describe, expect, it } from 'vitest';
import {
  SPELLCHECK_MAX_LENGTH,
  buildSpellcheckSystemPrompt,
  normalizeSpellcheckOutput,
  validateSpellcheckInput,
} from './rules';

describe('validateSpellcheckInput', () => {
  it('rejeita vazio, não-string, muito curto e muito longo', () => {
    expect(validateSpellcheckInput(null)).toBe('empty');
    expect(validateSpellcheckInput('   ')).toBe('empty');
    expect(validateSpellcheckInput('a')).toBe('too_short');
    expect(validateSpellcheckInput('a'.repeat(SPELLCHECK_MAX_LENGTH + 1))).toBe(
      'too_long',
    );
  });

  it('aceita textos válidos', () => {
    expect(validateSpellcheckInput('oi')).toBeNull();
    expect(validateSpellcheckInput('ola tudo bem vc pode mandar o boletu?')).toBeNull();
  });
});

describe('buildSpellcheckSystemPrompt', () => {
  it('instrui o modelo a corrigir apenas ortografia/gramática sem mexer na formatação', () => {
    const prompt = buildSpellcheckSystemPrompt();
    expect(prompt).toContain('spelling');
    expect(prompt).toContain('grammar');
    expect(prompt).toContain('Do NOT add or remove any text formatting');
  });
});

describe('normalizeSpellcheckOutput', () => {
  it('detecta quando houve correção', () => {
    expect(
      normalizeSpellcheckOutput('ola tudo bem', 'Olá, tudo bem?'),
    ).toEqual({
      corrected: 'Olá, tudo bem?',
      changed: true,
    });
  });

  it('retorna changed=false quando o texto já está igual', () => {
    expect(
      normalizeSpellcheckOutput('Olá, tudo bem?', '  Olá, tudo bem?  '),
    ).toEqual({
      corrected: 'Olá, tudo bem?',
      changed: false,
    });
  });

  it('remove aspas envolventes acidentais quando o original não tinha', () => {
    expect(
      normalizeSpellcheckOutput('ola mundo', '"Olá, mundo"'),
    ).toEqual({
      corrected: 'Olá, mundo',
      changed: true,
    });
  });

  it('preserva aspas quando o original já começava e terminava com aspas', () => {
    expect(
      normalizeSpellcheckOutput('"ola mundo"', '"Olá, mundo"'),
    ).toEqual({
      corrected: '"Olá, mundo"',
      changed: true,
    });
  });

  it('remove cercas de código acidentais', () => {
    expect(
      normalizeSpellcheckOutput('vc vai vim?', '```\nVocê vai vir?\n```'),
    ).toEqual({
      corrected: 'Você vai vir?',
      changed: true,
    });
  });
});
