import { describe, expect, it } from 'vitest';
import { parseContactCsv } from '@/lib/contacts/parse-contact-csv';
import {
  UTF8_BOM,
  buildContactsCsv,
  buildExportFilename,
  buildImportTemplateCsv,
  escapeCsvCell,
} from './contacts-csv';

describe('escapeCsvCell', () => {
  it('returns empty string for nullish or blank values', () => {
    expect(escapeCsvCell(null)).toBe('');
    expect(escapeCsvCell(undefined)).toBe('');
    expect(escapeCsvCell('   ')).toBe('');
  });

  it('keeps plain values unquoted and preserves leading + in phone numbers', () => {
    expect(escapeCsvCell('+5511999990000')).toBe('+5511999990000');
    expect(escapeCsvCell('Maria Silva')).toBe('Maria Silva');
  });

  it('quotes cells containing commas or double quotes', () => {
    expect(escapeCsvCell('VIP, Lead')).toBe('"VIP, Lead"');
    expect(escapeCsvCell('Acme "BR" Ltda')).toBe('"Acme ""BR"" Ltda"');
  });

  it('normalizes embedded newlines into spaces', () => {
    expect(escapeCsvCell('Linha 1\r\nLinha 2\nLinha 3')).toBe(
      'Linha 1 Linha 2 Linha 3',
    );
  });
});

describe('buildImportTemplateCsv', () => {
  it('starts with UTF-8 BOM and expected header', () => {
    const csv = buildImportTemplateCsv();
    expect(csv.startsWith(UTF8_BOM)).toBe(true);
    const firstLine = csv.slice(1).split('\r\n')[0];
    expect(firstLine).toBe('phone,name,email,company,tags');
  });

  it('round-trips cleanly through parseContactCsv', () => {
    const csv = buildImportTemplateCsv();
    const parsed = parseContactCsv(csv);

    expect(parsed.hasPhoneColumn).toBe(true);
    expect(parsed.hasCompanyColumn).toBe(true);
    expect(parsed.hasTagsColumn).toBe(true);
    expect(parsed.rows).toEqual([
      {
        phone: '+5511999990000',
        name: 'Maria Silva',
        email: 'maria@exemplo.com',
        company: 'Acme Ltda',
        tagNames: ['VIP', 'Lead'],
      },
      {
        phone: '+5521988881111',
        name: 'João Santos',
        email: 'joao@exemplo.com',
        company: 'Empresa Exemplo',
        tagNames: ['Cliente'],
      },
    ]);
  });
});

describe('buildContactsCsv', () => {
  it('emits only the header row when the contact list is empty', () => {
    expect(buildContactsCsv([])).toBe(`${UTF8_BOM}phone,name,email,company,tags\r\n`);
  });

  it('serializes contacts and round-trips through parseContactCsv', () => {
    const csv = buildContactsCsv([
      {
        phone: '+5516992535543',
        name: 'Ana, Costa',
        email: 'ana@empresa.com',
        company: 'Clínica São José',
        tags: ['Ativo', 'VIP'],
      },
      {
        phone: '+5511988887777',
        name: null,
        email: undefined,
        company: '',
        tags: [],
      },
    ]);

    const parsed = parseContactCsv(csv);
    expect(parsed.hasPhoneColumn).toBe(true);
    expect(parsed.hasCompanyColumn).toBe(true);
    expect(parsed.hasTagsColumn).toBe(true);
    expect(parsed.rows).toEqual([
      {
        phone: '+5516992535543',
        name: 'Ana, Costa',
        email: 'ana@empresa.com',
        company: 'Clínica São José',
        tagNames: ['Ativo', 'VIP'],
      },
      {
        phone: '+5511988887777',
        name: undefined,
        email: undefined,
        company: undefined,
        tagNames: [],
      },
    ]);
  });
});

describe('buildExportFilename', () => {
  it('formats YYYY-MM-DD with zero-padded month and day', () => {
    const date = new Date(2026, 0, 5); // 2026-01-05
    expect(buildExportFilename(date)).toBe('contacts-2026-01-05.csv');
  });
});
