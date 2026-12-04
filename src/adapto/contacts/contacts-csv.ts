// ============================================================
// Geração de CSV para exportação de contatos e modelo de importação.
//
// Compatível 100% com `parseContactCsv` (`src/lib/contacts/parse-contact-csv.ts`):
// - Cabeçalho exato: phone,name,email,company,tags
// - Prefixo UTF-8 BOM (`\uFEFF`) para acentos abrirem corretamente no Excel
//   (removido automaticamente pelo `.trim()` do parser na reimportação)
// - Escape RFC 4180 para vírgulas, aspas duplas e quebras de linha
// ============================================================

export const CONTACT_CSV_HEADERS = [
  'phone',
  'name',
  'email',
  'company',
  'tags',
] as const;

export const UTF8_BOM = '\uFEFF';

export interface ExportableContact {
  phone: string;
  name?: string | null;
  email?: string | null;
  company?: string | null;
  tags?: readonly string[];
}

const TEMPLATE_EXAMPLE_ROWS: readonly ExportableContact[] = [
  {
    phone: '+5511999990000',
    name: 'Maria Silva',
    email: 'maria@exemplo.com',
    company: 'Acme Ltda',
    tags: ['VIP', 'Lead'],
  },
  {
    phone: '+5521988881111',
    name: 'João Santos',
    email: 'joao@exemplo.com',
    company: 'Empresa Exemplo',
    tags: ['Cliente'],
  },
];

/**
 * Escapa uma célula CSV segundo RFC 4180.
 *
 * Quebras de linha em campos de contato são normalizadas para espaço
 * para manter 1 registro por linha caso o arquivo seja reimportado
 * pelo `parseContactCsv` (que divide por `\r?\n`).
 */
export function escapeCsvCell(value: string | null | undefined): string {
  const normalized = (value ?? '').replace(/\r?\n/g, ' ').trim();
  if (normalized === '') return '';
  if (/[",]/.test(normalized)) {
    return `"${normalized.replace(/"/g, '""')}"`;
  }
  return normalized;
}

function serializeContactRow(contact: ExportableContact): string {
  const tagsCell = (contact.tags ?? [])
    .map((t) => t.trim())
    .filter(Boolean)
    .join(', ');

  return [
    escapeCsvCell(contact.phone),
    escapeCsvCell(contact.name),
    escapeCsvCell(contact.email),
    escapeCsvCell(contact.company),
    escapeCsvCell(tagsCell),
  ].join(',');
}

/**
 * Gera o conteúdo CSV pronto para exportação de contatos.
 */
export function buildContactsCsv(contacts: readonly ExportableContact[]): string {
  const headerLine = CONTACT_CSV_HEADERS.join(',');
  const dataLines = contacts.map(serializeContactRow);
  return `${UTF8_BOM}${[headerLine, ...dataLines].join('\r\n')}\r\n`;
}

/**
 * Gera o conteúdo CSV do modelo de importação com exemplos válidos.
 */
export function buildImportTemplateCsv(): string {
  return buildContactsCsv(TEMPLATE_EXAMPLE_ROWS);
}

/**
 * Gera um nome de arquivo com a data local no formato `contacts-YYYY-MM-DD.csv`.
 */
export function buildExportFilename(now: Date = new Date()): string {
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return `contacts-${yyyy}-${mm}-${dd}.csv`;
}

/**
 * Dispara o download de um arquivo CSV no navegador.
 */
export function downloadCsvFile(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}
