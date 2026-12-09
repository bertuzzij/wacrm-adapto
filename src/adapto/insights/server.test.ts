import { describe, expect, it, vi } from 'vitest'

import {
  isValidInsightWindow,
  loadInsights,
  normalizeInsights,
  parseInsightDate,
  parseInsightRange,
} from './server'

describe('parseInsightRange', () => {
  it('aceita os presets e cai no padrão de 30 dias', () => {
    expect(parseInsightRange('7')).toBe(7)
    expect(parseInsightRange('90')).toBe(90)
    expect(parseInsightRange('45')).toBe(30)
    expect(parseInsightRange(null)).toBe(30)
  })
})

describe('parseInsightDate', () => {
  it('converte uma data válida para ISO', () => {
    expect(parseInsightDate('2026-11-01')).toBe('2026-11-01T00:00:00.000Z')
  })

  it('devolve null para lixo — o RPC cairia no preset em silêncio', () => {
    expect(parseInsightDate('2026-13-45')).toBeNull()
    expect(parseInsightDate('amanhã')).toBeNull()
    expect(parseInsightDate('')).toBeNull()
    expect(parseInsightDate(null)).toBeNull()
  })
})

describe('isValidInsightWindow', () => {
  it('exige início antes do fim', () => {
    expect(isValidInsightWindow('2026-11-01T00:00:00.000Z', '2026-11-02T00:00:00.000Z')).toBe(true)
    expect(isValidInsightWindow('2026-11-02T00:00:00.000Z', '2026-11-01T00:00:00.000Z')).toBe(false)
    expect(isValidInsightWindow('2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')).toBe(false)
  })

  it('exige as duas pontas', () => {
    expect(isValidInsightWindow(null, '2026-11-02T00:00:00.000Z')).toBe(false)
    expect(isValidInsightWindow('2026-11-01T00:00:00.000Z', null)).toBe(false)
  })
})

describe('normalizeInsights', () => {
  const fallback = { channel: 'all' as const, group: 'all' as const, days: 30 }

  it('sobrevive a um payload vazio sem quebrar a tela', () => {
    const out = normalizeInsights(null, fallback)
    expect(out.steps).toHaveLength(5)
    expect(out.steps.every((s) => s.count === 0)).toBe(true)
    expect(out.sample).toEqual([])
    expect(out.groups).toEqual({ new: 0, active: 0 })
    expect(out.groupSteps.new.arrived).toBe(0)
  })

  it('mantém os valores do banco e completa o que faltar', () => {
    const out = normalizeInsights(
      {
        steps: [
          { key: 'arrived', count: 274, previousCount: 0 },
          { key: 'replied', count: 143, previousCount: 0 },
        ],
        groups: { new: 270, active: 4 },
        groupSteps: { new: { arrived: 270 }, active: { arrived: 4 } },
      },
      fallback,
    )
    expect(out.steps.find((s) => s.key === 'arrived')?.count).toBe(274)
    expect(out.steps.find((s) => s.key === 'firstMessage')?.count).toBe(0)
    expect(out.steps.find((s) => s.key === 'replied')?.count).toBe(143)
    expect(out.groups).toEqual({ new: 270, active: 4 })
    expect(out.groupSteps.new.firstMessage).toBe(0)
  })

  it('usa o canal e o grupo pedidos quando o banco não os devolve', () => {
    const out = normalizeInsights({}, { channel: 'whatsapp', group: 'active', days: 7 })
    expect(out.channel).toBe('whatsapp')
    expect(out.group).toBe('active')
    expect(out.days).toBe(7)
  })

  it('descarta canal/grupo desconhecidos vindos do banco', () => {
    const out = normalizeInsights(
      { channel: 'telegram' as never, group: 'ontem' as never },
      fallback,
    )
    expect(out.channel).toBe('all')
    expect(out.group).toBe('all')
  })
})

describe('loadInsights', () => {
  it('passa os parâmetros do RPC e cai no preset quando a janela é inválida', async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: { steps: [{ key: 'arrived', count: 3, previousCount: 0 }], channel: 'all' },
      error: null,
    })
    const db = { rpc } as never

    const out = await loadInsights(db, {
      days: 30,
      timeZone: 'America/Sao_Paulo',
      channel: 'whatsapp',
      group: 'new',
      start: '2026-12-01T00:00:00.000Z',
      end: '2026-11-01T00:00:00.000Z',
      step: 'quote',
    })

    expect(rpc).toHaveBeenCalledWith('dashboard_insights', {
      p_days: 30,
      p_tz: 'America/Sao_Paulo',
      p_channel: 'whatsapp',
      p_group: 'new',
      p_start: null,
      p_end: null,
      p_step: 'quote',
    })
    expect(out.steps.find((s) => s.key === 'arrived')?.count).toBe(3)
  })

  it('envia a janela personalizada quando ela é válida', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: {}, error: null })
    const db = { rpc } as never

    await loadInsights(db, {
      days: 30,
      timeZone: 'UTC',
      start: '2026-11-01T00:00:00.000Z',
      end: '2026-11-27T00:00:00.000Z',
    })

    expect(rpc).toHaveBeenCalledWith(
      'dashboard_insights',
      expect.objectContaining({
        p_start: '2026-11-01T00:00:00.000Z',
        p_end: '2026-11-27T00:00:00.000Z',
        p_step: 'arrived',
      }),
    )
  })

  it('propaga o erro do banco — a aba mostra o estado de falha em vez de zeros', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: new Error('boom') })
    await expect(loadInsights({ rpc } as never, { days: 30, timeZone: 'UTC' })).rejects.toThrow(
      'boom',
    )
  })
})
