import { describe, expect, it } from 'vitest'
import { modelsEndpointFor, parseModelsResponse } from './list-models'

describe('modelsEndpointFor', () => {
  it('usa os endpoints nativos de OpenAI e Anthropic', () => {
    expect(modelsEndpointFor('openai', null)).toBe(
      'https://api.openai.com/v1/models',
    )
    expect(modelsEndpointFor('anthropic', null)).toBe(
      'https://api.anthropic.com/v1/models?limit=1000',
    )
  })

  it('deriva /models da URL do chat no openai_compatible', () => {
    expect(
      modelsEndpointFor('openai_compatible', 'https://api.groq.com/openai/v1'),
    ).toBe('https://api.groq.com/openai/v1/models')
    expect(
      modelsEndpointFor(
        'openai_compatible',
        'https://api.groq.com/openai/v1/chat/completions',
      ),
    ).toBe('https://api.groq.com/openai/v1/models')
  })

  it('aceita base com barra final', () => {
    expect(
      modelsEndpointFor('openai_compatible', 'https://example.com/v1/'),
    ).toBe('https://example.com/v1/models')
  })
})

describe('parseModelsResponse', () => {
  it('lê o formato OpenAI/Groq ({ data: [{ id }] })', () => {
    const models = parseModelsResponse({
      data: [{ id: 'model-b' }, { id: 'model-a' }],
    })
    expect(models).toEqual([
      { id: 'model-a', label: null },
      { id: 'model-b', label: null },
    ])
  })

  it('lê o formato Anthropic com display_name', () => {
    const models = parseModelsResponse({
      data: [
        { id: 'claude-x', display_name: 'Claude X' },
        { id: 'claude-y' },
      ],
    })
    expect(models).toEqual([
      { id: 'claude-x', label: 'Claude X' },
      { id: 'claude-y', label: null },
    ])
  })

  it('aceita lista de strings e o invólucro { models }', () => {
    expect(parseModelsResponse({ models: ['b', 'a'] })).toEqual([
      { id: 'a', label: null },
      { id: 'b', label: null },
    ])
  })

  it('descarta entradas sem id utilizável', () => {
    const models = parseModelsResponse({
      data: [{ id: 'ok' }, { id: '  ' }, {}, null, 42, { name: 'by-name' }],
    })
    expect(models).toEqual([
      { id: 'by-name', label: null },
      { id: 'ok', label: null },
    ])
  })

  it('devolve lista vazia quando a resposta não tem lista', () => {
    expect(parseModelsResponse({})).toEqual([])
    expect(parseModelsResponse({ data: 'nope' } as never)).toEqual([])
  })
})
