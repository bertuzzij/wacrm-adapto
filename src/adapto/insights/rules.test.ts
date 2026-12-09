import { describe, expect, it } from 'vitest'

import {
  FUNNEL_STEPS,
  conversion,
  droppedBetween,
  funnelNote,
  normalizeSteps,
  parseInsightChannel,
  parseInsightGroup,
  percentLabel,
  periodLabel,
  ratio,
  ratioLabel,
  stepChange,
  type InsightStep,
} from './rules'

// Números medidos na conta de produção (30 dias, canal WhatsApp,
// grupo todos) no dia em que a aba foi desenhada. Servem de âncora:
// se a regra ou o RPC mudarem de significado, estes quebram.
const PROD_30D_WHATSAPP: InsightStep[] = [
  { key: 'arrived', count: 274, previousCount: 0 },
  { key: 'firstMessage', count: 274, previousCount: 0 },
  { key: 'replied', count: 143, previousCount: 0 },
  { key: 'quote', count: 13, previousCount: 0 },
  { key: 'won', count: 1, previousCount: 0 },
]

function steps(...values: [key: InsightStep['key'], count: number][]): InsightStep[] {
  return values.map(([key, count]) => ({ key, count, previousCount: 0 }))
}

describe('normalizeSteps', () => {
  it('devolve sempre os cinco degraus, na ordem do funil', () => {
    const out = normalizeSteps([])
    expect(out.map((s) => s.key)).toEqual([...FUNNEL_STEPS])
    expect(out.every((s) => s.count === 0)).toBe(true)
  })

  it('preserva os valores do banco e completa os que faltarem', () => {
    const out = normalizeSteps(steps(['arrived', 10], ['replied', 4]))
    expect(out.find((s) => s.key === 'arrived')?.count).toBe(10)
    expect(out.find((s) => s.key === 'firstMessage')?.count).toBe(0)
    expect(out.find((s) => s.key === 'replied')?.count).toBe(4)
  })

  it('ignora chave desconhecida em vez de vazar para a tela', () => {
    const out = normalizeSteps([
      { key: 'bogus' as InsightStep['key'], count: 99, previousCount: 0 },
      { key: 'arrived', count: 1, previousCount: 0 },
    ])
    expect(out.map((s) => s.count).reduce((a, b) => a + b, 0)).toBe(1)
  })
})

describe('conversion', () => {
  it('calcula a fração de chegada que avançou', () => {
    expect(conversion(22, 19)).toBeCloseTo(0.8636, 3)
    expect(conversion(19, 4)).toBeCloseTo(0.2105, 3)
  })

  it('é null quando o denominador é zero — a tela mostra "—", não 0%', () => {
    expect(conversion(0, 0)).toBeNull()
    expect(conversion(0, 5)).toBeNull()
  })

  it('não quebra com número negativo defensivo', () => {
    expect(conversion(-1, 5)).toBeNull()
  })
})

describe('droppedBetween', () => {
  it('conta quem ficou para trás', () => {
    expect(droppedBetween(22, 22)).toBe(0)
    expect(droppedBetween(22, 19)).toBe(3)
    expect(droppedBetween(19, 4)).toBe(15)
  })

  it('nunca devolve negativo (funil invertido é bug de dados, não "-3" na tela)', () => {
    expect(droppedBetween(4, 19)).toBe(0)
  })
})

describe('ratio — "a cada N conversas, uma virou orçamento"', () => {
  it('reproduz o 4,8 da referência (19 conversas / 4 orçamentos)', () => {
    expect(ratio(19, 4)).toBeCloseTo(4.75, 2)
  })

  it('é null sem orçamento — a tela diz "Nenhum orçamento ainda"', () => {
    expect(ratio(19, 0)).toBeNull()
    expect(ratio(0, 0)).toBeNull()
  })
})

describe('rótulos numéricos', () => {
  it('percentual arredonda como a referência (86%)', () => {
    expect(percentLabel(conversion(22, 19))).toBe('86%')
    expect(percentLabel(conversion(161, 161))).toBe('100%')
    expect(percentLabel(conversion(19, 4))).toBe('21%')
  })

  it('percentual nulo vira travessão', () => {
    expect(percentLabel(null)).toBe('—')
  })

  it('razão mostra uma casa decimal (4,8)', () => {
    // `toLocaleString('pt-BR')` usa vírgula; normaliza para o teste não
    // depender do locale do runner.
    expect(ratioLabel(ratio(19, 4)).replace(',', '.')).toBe('4.8')
  })

  it('razão nula vira travessão, não "Infinity"', () => {
    expect(ratioLabel(ratio(19, 0))).toBe('—')
  })
})

describe('stepChange', () => {
  it('compara chegadas com o período anterior no grupo "todos"', () => {
    const change = stepChange(
      { key: 'arrived', count: 120, previousCount: 100 },
      { group: 'all', custom: false },
    )
    expect(change).toEqual({ percent: 20, trend: 'up', comparable: true })
  })

  it('marca queda', () => {
    const c = stepChange(
      { key: 'arrived', count: 80, previousCount: 100 },
      { group: 'all', custom: false },
    )
    expect(c.trend).toBe('down')
    expect(c.percent).toBe(-20)
  })

  it('não compara "em acompanhamento" — o coorte é anterior por definição', () => {
    const c = stepChange(
      { key: 'arrived', count: 9, previousCount: 0 },
      { group: 'active', custom: false },
    )
    expect(c.comparable).toBe(false)
    expect(c.percent).toBeNull()
  })

  it('não compara período personalizado: a janela anterior raramente é equivalente', () => {
    const c = stepChange(
      { key: 'arrived', count: 50, previousCount: 40 },
      { group: 'all', custom: true },
    )
    expect(c.comparable).toBe(false)
  })

  it('não publica percentual quando a base anterior é minúscula', () => {
    // 1 lead no período anterior e 281 agora daria "+28.000%", que não é
    // leitura — só a direção.
    const c = stepChange(
      { key: 'arrived', count: 281, previousCount: 1 },
      { group: 'all', custom: false },
    )
    expect(c.percent).toBeNull()
    expect(c.trend).toBe('up')
    expect(c.comparable).toBe(true)
  })

  it('publica percentual quando a base anterior é representativa', () => {
    const c = stepChange(
      { key: 'arrived', count: 120, previousCount: 100 },
      { group: 'all', custom: false },
    )
    expect(c.percent).toBe(20)
  })

  it('só o primeiro degrau tem comparação — os demais são do mesmo coorte, não do período', () => {
    const c = stepChange(
      { key: 'replied', count: 143, previousCount: 140 },
      { group: 'all', custom: false },
    )
    expect(c.comparable).toBe(false)
  })
})

describe('periodLabel', () => {
  it('formata o intervalo como a referência', () => {
    expect(
      periodLabel({
        periodStart: '2026-11-01T03:00:00+00:00',
        periodEnd: '2026-11-27T03:00:00+00:00',
        timeZone: 'America/Sao_Paulo',
      }),
    ).toBe('01/11 a 27/11')
  })

  it('não duplica o rótulo quando é o mesmo dia', () => {
    expect(
      periodLabel({
        periodStart: '2026-12-09T12:00:00+00:00',
        periodEnd: '2026-12-09T18:00:00+00:00',
        timeZone: 'America/Sao_Paulo',
      }),
    ).toBe('09/12')
  })
})

describe('funnelNote', () => {
  it('avisa quando parte do topo é prospecção nossa', () => {
    const note = funnelNote({ arrived: 278, initiatedByUs: 131, channel: 'all' })
    expect(note.key).toBe('noteWithOutbound')
    expect(note.values).toEqual({ arrived: 278, outbound: 131 })
  })

  it('usa o rodapé simples quando todo mundo escreveu primeiro', () => {
    expect(funnelNote({ arrived: 22, initiatedByUs: 0, channel: 'all' }).key).toBe('note')
  })

  it('explica o caso do Instagram, que hoje não tem contato vinculado', () => {
    expect(funnelNote({ arrived: 7, initiatedByUs: 0, channel: 'instagram' }).key).toBe(
      'noteInstagram',
    )
  })
})

describe('parsers de query string', () => {
  it('cai no padrão quando o valor é inválido', () => {
    expect(parseInsightChannel('telegram')).toBe('all')
    expect(parseInsightChannel(null)).toBe('all')
    expect(parseInsightGroup('bogus')).toBe('all')
    expect(parseInsightGroup(undefined)).toBe('all')
  })

  it('aceita os valores conhecidos', () => {
    expect(parseInsightChannel('whatsapp')).toBe('whatsapp')
    expect(parseInsightChannel('instagram')).toBe('instagram')
    expect(parseInsightGroup('new')).toBe('new')
    expect(parseInsightGroup('active')).toBe('active')
  })
})

describe('invariantes do funil sobre os números de produção', () => {
  it('os degraus são monotônicos — nunca crescem ao descer', () => {
    const counts = PROD_30D_WHATSAPP.map((s) => s.count)
    for (let i = 1; i < counts.length; i += 1) {
      expect(counts[i]).toBeLessThanOrEqual(counts[i - 1])
    }
  })

  it('a taxa de resposta do funil bate com a conta mostrada no cartão', () => {
    const counts = Object.fromEntries(PROD_30D_WHATSAPP.map((s) => [s.key, s.count]))
    const rate = conversion(counts.firstMessage, counts.replied)
    expect(percentLabel(rate)).toBe('52%')
  })

  it('"a cada N conversas" usa respondedores/orçamentos, não chegadas/orçamentos', () => {
    const counts = Object.fromEntries(PROD_30D_WHATSAPP.map((s) => [s.key, s.count]))
    // 143 / 13 = 11,0 — se a fórmula usasse "chegaram", daria 21,1 e o
    // cartão passaria a medir outra coisa sem ninguém notar.
    expect(ratioLabel(ratio(counts.replied, counts.quote))).toBe('11,0')
  })
})
