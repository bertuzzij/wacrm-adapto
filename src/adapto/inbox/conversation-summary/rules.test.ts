import { describe, expect, it } from 'vitest';
import {
  buildConversationTranscript,
  buildSummarySystemPrompt,
  computeSummaryOutdated,
  formatSummaryAsPlainText,
  formatTranscriptMessage,
  isNewLeadMessageAfterSummary,
  normalizeSummaryLimit,
  parseSummaryOutput,
} from './rules';

describe('normalizeSummaryLimit', () => {
  it('aceita os presets suportados', () => {
    expect(normalizeSummaryLimit(15)).toBe(15);
    expect(normalizeSummaryLimit(20)).toBe(20);
    expect(normalizeSummaryLimit(30)).toBe(30);
    expect(normalizeSummaryLimit(50)).toBe(50);
    expect(normalizeSummaryLimit('30')).toBe(30);
  });

  it('retorna padrão 20 para valores fora dos presets', () => {
    expect(normalizeSummaryLimit(undefined)).toBe(20);
    expect(normalizeSummaryLimit(null)).toBe(20);
    expect(normalizeSummaryLimit(10)).toBe(20);
    expect(normalizeSummaryLimit(100)).toBe(20);
    expect(normalizeSummaryLimit('abc')).toBe(20);
  });
});

describe('formatTranscriptMessage & buildConversationTranscript', () => {
  it('ignora mensagens apagadas e inclui mídias com e sem legenda', () => {
    const deleted = formatTranscriptMessage(
      {
        sender_type: 'customer',
        content_type: 'deleted',
        content_text: null,
        created_at: '2026-12-06T14:20:00Z',
      },
      { isGroup: false, contactName: 'Maria' },
    );
    expect(deleted).toBeNull();

    const imgWithCaption = formatTranscriptMessage(
      {
        sender_type: 'customer',
        content_type: 'image',
        content_text: 'Foto da cozinha',
        created_at: '2026-12-06T14:21:00Z',
      },
      { isGroup: false, contactName: 'Maria' },
    );
    expect(imgWithCaption).toBe('[06/12 14:21] Lead (Maria): [Imagem: Foto da cozinha]');

    const audio = formatTranscriptMessage(
      {
        sender_type: 'customer',
        content_type: 'audio',
        content_text: null,
        created_at: '2026-12-06T14:22:00Z',
      },
      { isGroup: false, contactName: 'Maria' },
    );
    // Áudio sem transcrição continua visível — o modelo precisa saber
    // que existe uma fala que ele não conseguiu ler.
    expect(audio).toBe('[06/12 14:22] Lead (Maria): [Áudio sem transcrição]');
  });

  it('usa a transcrição persistida do áudio e diz que é fala transcrita', () => {
    const audio = formatTranscriptMessage(
      {
        sender_type: 'customer',
        content_type: 'audio',
        content_text: null,
        transcript: '  Queria saber se vocês atendem no sábado.  ',
        created_at: '2026-12-06T14:23:00Z',
      },
      { isGroup: false, contactName: 'Maria' },
    );
    expect(audio).toBe(
      '[06/12 14:23] Lead (Maria): [Áudio transcrito: Queria saber se vocês atendem no sábado.]',
    );
  });

  it('prefere a transcrição à legenda quando as duas existem', () => {
    const audio = formatTranscriptMessage(
      {
        sender_type: 'customer',
        content_type: 'audio',
        content_text: 'legenda antiga',
        transcript: 'fala real',
        created_at: '2026-12-06T14:24:00Z',
      },
      { isGroup: false, contactName: 'Maria' },
    );
    expect(audio).toBe('[06/12 14:24] Lead (Maria): [Áudio transcrito: fala real]');
  });

  it('identifica participantes em conversas de grupo e nome do agente', () => {
    const { transcript, count } = buildConversationTranscript(
      [
        {
          sender_type: 'customer',
          content_type: 'text',
          content_text: 'Precisamos fechar até sexta',
          author_name: 'Carlos',
          created_at: '2026-12-06T15:00:00Z',
        },
        {
          sender_type: 'agent',
          sender_id: 'agent-1',
          content_type: 'text',
          content_text: 'Vou enviar o contrato hoje.',
          created_at: '2026-12-06T15:02:00Z',
        },
        {
          sender_type: 'customer',
          content_type: 'text',
          content_text: 'Perfeito!',
          author_phone: '+5511999990000',
          created_at: '2026-12-06T15:05:00Z',
        },
      ],
      {
        isGroup: true,
        agentNamesById: { 'agent-1': 'Ana' },
      },
    );

    expect(count).toBe(3);
    expect(transcript).toContain('Participante (Carlos): Precisamos fechar até sexta');
    expect(transcript).toContain('Atendente (Ana): Vou enviar o contrato hoje.');
    expect(transcript).toContain('Participante (+5511999990000): Perfeito!');
  });

  it('trunca preservando as mensagens mais recentes quando excede o limite', () => {
    const messages = Array.from({ length: 10 }, (_, idx) => ({
      sender_type: 'customer' as const,
      content_type: 'text',
      content_text: `Mensagem numero ${idx + 1} com conteúdo extenso`,
      created_at: `2026-12-06T15:${String(idx).padStart(2, '0')}:00Z`,
    }));

    const { transcript, count } = buildConversationTranscript(
      messages,
      { isGroup: false },
      180,
    );

    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThan(10);
    expect(transcript).toContain('Mensagem numero 10');
    expect(transcript).not.toContain('Mensagem numero 1 ');
  });
});

describe('buildSummarySystemPrompt', () => {
  it('inclui instrução específica de grupo quando isGroup=true', () => {
    const prompt = buildSummarySystemPrompt({
      isGroup: true,
      contactName: 'Obra Cozinha',
      businessContext: 'Marmoraria especializada em bancadas.',
    });
    expect(prompt).toContain('GRUPO');
    expect(prompt).toContain('Obra Cozinha');
    expect(prompt).toContain('Marmoraria');
  });
});

describe('parseSummaryOutput', () => {
  it('faz parse de JSON envolto em bloco markdown e normaliza placeholders para null', () => {
    const raw = [
      '```json',
      JSON.stringify({
        context: 'Cliente deseja orçar mármores para cozinha.',
        objective: 'Iniciar cotação para cozinha.',
        need: 'Seis soleiras para áreas Gourmet/Piscina.',
        timing: 'Esse mês',
        authority: 'Não mencionado',
        solution: 'Soleiras em São Gabriel',
        next_step: 'Aguardar retorno sobre o orçamento enviado.',
      }),
      '```',
    ].join('\n');

    const result = parseSummaryOutput(raw);
    expect(result).toEqual({
      context: 'Cliente deseja orçar mármores para cozinha.',
      objective: 'Iniciar cotação para cozinha.',
      need: 'Seis soleiras para áreas Gourmet/Piscina.',
      timing: 'Esse mês',
      authority: null,
      solution: 'Soleiras em São Gabriel',
      next_step: 'Aguardar retorno sobre o orçamento enviado.',
    });
  });

  it('usa fallback limpo quando o modelo retorna texto livre sem JSON', () => {
    const result = parseSummaryOutput('Cliente pediu orçamento de 6 soleiras para dezembro.');
    expect(result.context).toContain('orçamento de 6 soleiras');
    expect(result.objective).toBeNull();
    expect(result.next_step.length).toBeGreaterThan(0);
  });
});

describe('formatSummaryAsPlainText', () => {
  it('omite campos null e mantém cabeçalho, itens preenchidos e próximo passo', () => {
    const text = formatSummaryAsPlainText(
      {
        context: 'Lead quer cotar mármore.',
        objective: 'Orçamento de cozinha.',
        need: null,
        timing: 'Dezembro',
        authority: null,
        solution: null,
        next_step: 'Enviar proposta atualizada.',
      },
      { messagesAnalyzed: 20 },
    );

    expect(text).toContain('Resumo IA da conversa (20 msgs)');
    expect(text).toContain('• Contexto: Lead quer cotar mármore.');
    expect(text).toContain('• Objetivo: Orçamento de cozinha.');
    expect(text).toContain('• Timing: Dezembro');
    expect(text).not.toContain('Necessidade:');
    expect(text).toContain('→ Próximo passo: Enviar proposta atualizada.');
  });
});

describe('computeSummaryOutdated & isNewLeadMessageAfterSummary', () => {
  it('marca como desatualizado quando há contagem do servidor, ao vivo ou last_inbound_at mais novo', () => {
    expect(
      computeSummaryOutdated(
        { last_message_at: '2026-12-06T12:00:00Z' },
        '2026-12-06T12:00:00Z',
        0,
      ),
    ).toEqual({ outdated: false, newMessagesCount: 0 });

    expect(
      computeSummaryOutdated(
        { last_message_at: '2026-12-06T12:00:00Z' },
        '2026-12-06T12:00:00Z',
        3,
        2,
      ),
    ).toEqual({ outdated: true, newMessagesCount: 5 });

    expect(
      computeSummaryOutdated(
        { last_message_at: '2026-12-06T12:00:00Z' },
        '2026-12-06T12:05:00Z',
        0,
      ),
    ).toEqual({ outdated: true, newMessagesCount: 0 });
  });

  it('sinaliza apenas mensagens novas do lead (ignora agente, bot e apagadas)', () => {
    const summary = {
      conversation_id: 'conv-1',
      last_message_at: '2026-12-06T12:00:00Z',
    };

    expect(
      isNewLeadMessageAfterSummary(summary, {
        conversation_id: 'conv-1',
        sender_type: 'customer',
        content_type: 'text',
        created_at: '2026-12-06T12:01:00Z',
      }),
    ).toBe(true);

    expect(
      isNewLeadMessageAfterSummary(summary, {
        conversation_id: 'conv-1',
        sender_type: 'agent',
        content_type: 'text',
        created_at: '2026-12-06T12:01:00Z',
      }),
    ).toBe(false);

    expect(
      isNewLeadMessageAfterSummary(summary, {
        conversation_id: 'conv-1',
        sender_type: 'customer',
        content_type: 'deleted',
        created_at: '2026-12-06T12:01:00Z',
      }),
    ).toBe(false);

    expect(
      isNewLeadMessageAfterSummary(summary, {
        conversation_id: 'conv-1',
        sender_type: 'customer',
        content_type: 'text',
        created_at: '2026-12-06T11:59:00Z',
      }),
    ).toBe(false);
  });
});
