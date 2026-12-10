/**
 * Helpers compartilhados para ler a saída JSON dos modelos de IA.
 *
 * Os modelos devolvem JSON "quase sempre": às vezes vem com cerca
 * Markdown, às vezes com texto antes/depois. Estes helpers extraem e
 * normalizam os campos sem confiar no formato exato da resposta.
 */

/** Valores que os modelos escrevem quando "não há informação". */
export const EMPTY_PLACEHOLDERS = new Set([
  'null',
  'none',
  'n/a',
  'na',
  '-',
  '—',
  'não mencionado',
  'nao mencionado',
  'não informado',
  'nao informado',
  'não identificado',
  'nao identificado',
  'desconhecido',
  'not mentioned',
  'unknown',
  'no especificado',
  'sin información',
]);

/**
 * Limpa um campo de texto vindo do modelo: colapsa espaços, descarta
 * placeholders vazios e corta no limite pedido.
 */
export function normalizeAiField(
  value: unknown,
  maxLength: number = 320
): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  if (EMPTY_PLACEHOLDERS.has(cleaned.toLowerCase())) return null;
  return cleaned.length > maxLength
    ? `${cleaned.slice(0, maxLength - 1)}…`
    : cleaned;
}

/**
 * Extrai o primeiro objeto JSON da saída do modelo.
 *
 * Aceita JSON puro, cercado por ```json ... ``` ou embutido em texto
 * (recorta da primeira `{` até a última `}`). Retorna `null` quando não
 * há um objeto válido.
 */
export function extractJsonObject(raw: string): Record<string, unknown> | null {
  let text = raw.trim();

  // Remove cercas ```json ... ``` ou ``` ... ```
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenced?.[1]) {
    text = fenced[1].trim();
  }

  // Tenta parse direto primeiro
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Segue para tentativa por recorte entre primeira `{` e última `}`
  }

  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      const parsed = JSON.parse(text.slice(start, end + 1));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }

  return null;
}
