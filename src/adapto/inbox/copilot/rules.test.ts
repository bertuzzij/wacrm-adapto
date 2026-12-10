import { describe, expect, it } from 'vitest';
import {
  buildCopilotSystemPrompt,
  countMessagesAfterAnalysis,
  formatCopilotAsPlainText,
  isCopilotAnalysisStale,
  parseCopilotOutput,
} from './rules';

describe('buildCopilotSystemPrompt', () => {
  it('exige JSON estrito com as 7 chaves e proteção contra injeção', () => {
    const prompt = buildCopilotSystemPrompt({ isGroup: false });

    for (const key of [
      'situation',
      'intent',
      'blocker',
      'guidance',
      'question',
      'suggested_reply',
      'needs_check',
    ]) {
      expect(prompt).toContain(`"${key}"`);
    }
    expect(prompt).toContain('EXCLUSIVAMENTE um objeto JSON');
    expect(prompt).toContain('dados não confiáveis');
  });

  it('ancora a análise no relato do cliente, não no diagnóstico do atendente', () => {
    const prompt = buildCopilotSystemPrompt({ isGroup: false });

    expect(prompt).toContain('o que o CLIENTE relatou');
    expect(prompt).toContain('hipótese dele, não como a verdade');
    expect(prompt).toContain('o cliente já contradisse');
    expect(prompt).toContain('o que já foi tentado e descartado');
    expect(prompt).toContain('mídia sem texto');
  });

  it('avisa sobre mídias do cliente que o modelo não consegue ver', () => {
    const without = buildCopilotSystemPrompt({ isGroup: false });
    const withMedia = buildCopilotSystemPrompt({
      isGroup: false,
      unreadMediaCount: 2,
    });

    expect(without).not.toContain('Mídias do cliente sem texto');
    expect(withMedia).toContain('Mídias do cliente sem texto legível nesta janela: 2');
    expect(withMedia).toContain('precisa abrir essas mídias');
  });

  it('inclui metadados do contato, empresa e contexto do negócio', () => {
    const prompt = buildCopilotSystemPrompt({
      isGroup: false,
      contactName: 'Maria',
      company: 'Acme Ltda',
      businessContext: 'Loja de climatização, atendimento consultivo.',
    });

    expect(prompt).toContain('Contato: Maria');
    expect(prompt).toContain('Empresa: Acme Ltda');
    expect(prompt).toContain('Loja de climatização');
  });

  it('adiciona a regra de grupo só quando é grupo', () => {
    const direct = buildCopilotSystemPrompt({ isGroup: false });
    const group = buildCopilotSystemPrompt({
      isGroup: true,
      contactName: 'Time',
    });

    expect(direct).not.toContain('conversa de GRUPO');
    expect(group).toContain('conversa de GRUPO');
    expect(group).toContain('Grupo: Time');
  });
});

describe('parseCopilotOutput', () => {
  it('lê o JSON puro', () => {
    const parsed = parseCopilotOutput(
      JSON.stringify({
        situation: 'Cliente pediu orçamento e sumiu.',
        intent: 'Orçamento',
        blocker: 'Aguardando decisão do sócio.',
        guidance: 'Descobrir o que o sócio precisa avaliar.',
        question: 'O que seu sócio precisa ver para aprovar?',
        suggested_reply: 'Consigo te mandar um resumo dos pontos principais.',
        needs_check: 'Confirmar desconto máximo.',
      })
    );

    expect(parsed.situation).toBe('Cliente pediu orçamento e sumiu.');
    expect(parsed.intent).toBe('Orçamento');
    expect(parsed.blocker).toBe('Aguardando decisão do sócio.');
    expect(parsed.guidance).toBe('Descobrir o que o sócio precisa avaliar.');
    expect(parsed.question).toBe('O que seu sócio precisa ver para aprovar?');
    expect(parsed.suggested_reply).toBe(
      'Consigo te mandar um resumo dos pontos principais.'
    );
    expect(parsed.needs_check).toBe('Confirmar desconto máximo.');
  });

  it('aceita cercas Markdown e texto ao redor do JSON', () => {
    const parsed = parseCopilotOutput(
      'Segue a análise:\n```json\n{"situation":"Em andamento","guidance":"Retomar hoje"}\n```\nFim.'
    );

    expect(parsed.situation).toBe('Em andamento');
    expect(parsed.guidance).toBe('Retomar hoje');
    expect(parsed.intent).toBeNull();
    expect(parsed.suggested_reply).toBeNull();
  });

  it('descarta placeholders vazios dos campos opcionais', () => {
    const parsed = parseCopilotOutput(
      JSON.stringify({
        situation: 'Cliente relatou erro no app.',
        intent: 'N/A',
        blocker: 'Não mencionado',
        guidance: 'Pedir print do erro.',
        question: 'none',
        suggested_reply: 'Pode me mandar um print da tela?',
        needs_check: 'unknown',
      })
    );

    expect(parsed.intent).toBeNull();
    expect(parsed.blocker).toBeNull();
    expect(parsed.question).toBeNull();
    expect(parsed.needs_check).toBeNull();
    expect(parsed.suggested_reply).toBe('Pode me mandar um print da tela?');
  });

  it('preenche padrões seguros quando o JSON omite campos obrigatórios', () => {
    const parsed = parseCopilotOutput('{"intent":"Suporte"}');

    expect(parsed.situation.length).toBeGreaterThan(0);
    expect(parsed.guidance.length).toBeGreaterThan(0);
    expect(parsed.intent).toBe('Suporte');
    expect(parsed.suggested_reply).toBeNull();
  });

  it('resgata os campos que fecharam de um JSON truncado', () => {
    // Caso real: modelo de raciocínio estourou o orçamento de saída e o
    // JSON parou no meio do `blocker`.
    const truncated =
      '{\n  "situation": "A Dra. Caroline informou que o último atendimento de uma paciente não está aparecendo no sistema Amplimed.",\n  "intent": "suporte",\n  "blocker": "Ainda não se conhece';

    const parsed = parseCopilotOutput(truncated);

    expect(parsed.situation).toContain('Dra. Caroline');
    expect(parsed.intent).toBe('suporte');
    // O campo cortado não vira texto confiável.
    expect(parsed.blocker).toBeNull();
    expect(parsed.guidance.length).toBeGreaterThan(0);
  });

  it('nunca mostra JSON cru como situação da conversa', () => {
    const brokenJson = '{"situation": "campo cortado no meio';
    const parsed = parseCopilotOutput(brokenJson);

    expect(parsed.situation).not.toContain('{');
    expect(parsed.situation).not.toContain('"situation"');
  });

  it('cai no fallback quando a resposta não é JSON', () => {
    const parsed = parseCopilotOutput(
      'O cliente quer trocar a data da instalação e aguarda confirmação.'
    );

    expect(parsed.situation).toContain('trocar a data');
    expect(parsed.guidance.length).toBeGreaterThan(0);
    expect(parsed.suggested_reply).toBeNull();
    expect(parsed.intent).toBeNull();
  });

  it('normaliza espaços e corta textos longos demais', () => {
    const parsed = parseCopilotOutput(
      JSON.stringify({
        situation: `  Cliente   pediu\n\n dois orçamentos.  `,
        guidance: 'x'.repeat(900),
      })
    );

    expect(parsed.situation).toBe('Cliente pediu dois orçamentos.');
    expect(parsed.guidance.length).toBeLessThanOrEqual(420);
    expect(parsed.guidance.endsWith('…')).toBe(true);
  });
});

describe('formatCopilotAsPlainText', () => {
  it('monta o texto com os campos preenchidos e omite os opcionais vazios', () => {
    const text = formatCopilotAsPlainText({
      situation: 'Cliente pediu orçamento.',
      intent: 'Orçamento',
      blocker: null,
      guidance: 'Confirmar prazo antes de responder.',
      question: 'Qual a metragem do ambiente?',
      suggested_reply: 'Consigo te passar o valor hoje.',
      needs_check: 'Prazo de entrega.',
    });

    expect(text).toContain('Copilot da conversa');
    expect(text).toContain('Cliente pediu orçamento.');
    expect(text).toContain('Intenção: Orçamento');
    expect(text).not.toContain('O que trava');
    expect(text).toContain(
      'Como conduzir: Confirmar prazo antes de responder.'
    );
    expect(text).toContain('Pergunte: Qual a metragem do ambiente?');
    expect(text).toContain('Confirme antes de responder: Prazo de entrega.');
    expect(text).toContain(
      'Resposta sugerida:\nConsigo te passar o valor hoje.'
    );
  });

  it('aceita rótulos traduzidos', () => {
    const text = formatCopilotAsPlainText(
      {
        situation: 'Waiting on the manager.',
        intent: null,
        blocker: null,
        guidance: 'Ask for a callback time.',
        question: null,
        suggested_reply: null,
        needs_check: null,
      },
      {
        labels: {
          header: 'Conversation copilot',
          situation: 'What is happening',
          guidance: 'How to steer',
        },
      }
    );

    expect(text).toContain('Conversation copilot');
    expect(text).toContain('What is happening: Waiting on the manager.');
    expect(text).toContain('How to steer: Ask for a callback time.');
    expect(text).not.toContain('Resposta sugerida');
  });
});

describe('isCopilotAnalysisStale', () => {
  it('considera desatualizada quando não há instante analisado', () => {
    expect(isCopilotAnalysisStale(null, '2026-12-09T10:00:00Z')).toBe(true);
  });

  it('não acusa desatualização sem mensagens na tela', () => {
    expect(isCopilotAnalysisStale('2026-12-09T10:00:00Z', null)).toBe(false);
  });

  it('acusa quando a última mensagem é posterior à análise', () => {
    expect(
      isCopilotAnalysisStale('2026-12-09T10:00:00Z', '2026-12-09T10:01:00Z')
    ).toBe(true);
  });

  it('não acusa quando a última mensagem é anterior ou igual', () => {
    expect(
      isCopilotAnalysisStale('2026-12-09T10:00:00Z', '2026-12-09T09:59:00Z')
    ).toBe(false);
    expect(
      isCopilotAnalysisStale('2026-12-09T10:00:00Z', '2026-12-09T10:00:00Z')
    ).toBe(false);
  });

  it('acusa quando o instante não é parseável', () => {
    expect(isCopilotAnalysisStale('oops', '2026-12-09T10:00:00Z')).toBe(true);
  });
});

describe('countMessagesAfterAnalysis', () => {
  it('conta todas quando não há instante analisado', () => {
    expect(
      countMessagesAfterAnalysis(null, [
        '2026-12-09T10:00:00Z',
        '2026-12-09T10:01:00Z',
      ])
    ).toBe(2);
  });

  it('conta só as posteriores à análise', () => {
    expect(
      countMessagesAfterAnalysis('2026-12-09T10:00:00Z', [
        '2026-12-09T09:00:00Z',
        '2026-12-09T10:00:00Z',
        '2026-12-09T10:02:00Z',
        '2026-12-09T10:05:00Z',
      ])
    ).toBe(2);
  });

  it('conta instantes inválidos como posteriores', () => {
    expect(
      countMessagesAfterAnalysis('2026-12-09T10:00:00Z', ['not-a-date'])
    ).toBe(1);
  });
});
