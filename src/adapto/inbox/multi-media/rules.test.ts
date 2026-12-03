import { describe, expect, it } from 'vitest';

import {
  MAX_MULTI_IMAGE_DRAFTS,
  buildMediaSendPayloads,
  isTransientGatewayError,
  nextActiveIndexAfterRemove,
  planImageBatch,
  uniqueBatchFileName,
  uniqueUploadFile,
  type ImageDraftItem,
} from './rules';

const MAX_5MB = 5 * 1024 * 1024;

function fakeFile(name: string, type: string, size = 1024) {
  return { name, type, size };
}

describe('planImageBatch', () => {
  it('aceita múltiplas imagens válidas até o limite', () => {
    const files = [
      fakeFile('a.png', 'image/png'),
      fakeFile('b.jpg', 'image/jpeg'),
      fakeFile('c.webp', 'image/webp'),
    ];
    const plan = planImageBatch(files, 0, MAX_5MB);

    expect(plan.accepted).toHaveLength(3);
    expect(plan.unsupported).toHaveLength(0);
    expect(plan.tooLarge).toHaveLength(0);
    expect(plan.overLimitCount).toBe(0);
  });

  it('separa formatos não suportados e arquivos > 5 MB sem descartar os válidos', () => {
    const files = [
      fakeFile('ok.png', 'image/png', 1000),
      fakeFile('vector.svg', 'image/svg+xml', 500),
      fakeFile('video.mp4', 'video/mp4', 1000),
      fakeFile('huge.jpg', 'image/jpeg', MAX_5MB + 1),
      fakeFile('ok2.webp', 'image/webp', 2000),
    ];
    const plan = planImageBatch(files, 0, MAX_5MB);

    expect(plan.accepted.map((f) => f.name)).toEqual(['ok.png', 'ok2.webp']);
    expect(plan.unsupported.map((f) => f.name)).toEqual(['vector.svg', 'video.mp4']);
    expect(plan.tooLarge.map((f) => f.name)).toEqual(['huge.jpg']);
    expect(plan.overLimitCount).toBe(0);
  });

  it('respeita o limite máximo considerando imagens já na fila', () => {
    const files = [
      fakeFile('1.png', 'image/png'),
      fakeFile('2.png', 'image/png'),
      fakeFile('3.png', 'image/png'),
      fakeFile('4.png', 'image/png'),
    ];
    const plan = planImageBatch(files, MAX_MULTI_IMAGE_DRAFTS - 2, MAX_5MB);

    expect(plan.accepted.map((f) => f.name)).toEqual(['1.png', '2.png']);
    expect(plan.overLimitCount).toBe(2);
  });

  it('quando a fila já está cheia, rejeita tudo como excesso', () => {
    const files = [fakeFile('extra.png', 'image/png')];
    const plan = planImageBatch(files, MAX_MULTI_IMAGE_DRAFTS, MAX_5MB);

    expect(plan.accepted).toHaveLength(0);
    expect(plan.overLimitCount).toBe(1);
  });
});

describe('uniqueBatchFileName & uniqueUploadFile', () => {
  it('insere sufixo único antes da extensão', () => {
    expect(uniqueBatchFileName('foto.png', 'a1b2')).toBe('foto-a1b2.png');
    expect(uniqueBatchFileName('minha.foto.final.jpg', 'x9')).toBe('minha.foto.final-x9.jpg');
  });

  it('lida com arquivo sem extensão ou vazio', () => {
    expect(uniqueBatchFileName('blob', 'z1')).toBe('blob-z1');
    expect(uniqueBatchFileName('', 'z1')).toBe('image-z1');
  });

  it('uniqueUploadFile preserva o tipo MIME e gera nomes distintos', () => {
    const original = new File(['abc'], 'foto.png', { type: 'image/png' });
    const f1 = uniqueUploadFile(original, '001');
    const f2 = uniqueUploadFile(original, '002');

    expect(f1.name).toBe('foto-001.png');
    expect(f2.name).toBe('foto-002.png');
    expect(f1.type).toBe('image/png');
    expect(f1.size).toBe(original.size);
  });
});

describe('nextActiveIndexAfterRemove', () => {
  it('recua o índice ativo quando remove um item anterior', () => {
    expect(nextActiveIndexAfterRemove(4, 2, 0)).toBe(1);
    expect(nextActiveIndexAfterRemove(4, 2, 1)).toBe(1);
  });

  it('mantém o índice ativo quando remove um item posterior', () => {
    expect(nextActiveIndexAfterRemove(4, 1, 3)).toBe(1);
  });

  it('recua para o novo último item ao remover o ativo no fim da lista', () => {
    expect(nextActiveIndexAfterRemove(3, 2, 2)).toBe(1);
  });

  it('mantém o índice ao remover o ativo no meio (passa para a próxima foto)', () => {
    expect(nextActiveIndexAfterRemove(3, 1, 1)).toBe(1);
  });

  it('devolve 0 quando a lista fica vazia', () => {
    expect(nextActiveIndexAfterRemove(1, 0, 0)).toBe(0);
  });
});

describe('buildMediaSendPayloads', () => {
  const makeDraft = (id: string, caption = ''): ImageDraftItem => ({
    id,
    kind: 'image',
    mediaUrl: `https://cdn.example/${id}.png`,
    path: `account-1/${id}.png`,
    filename: `${id}.png`,
    caption,
  });

  it('preserva a ordem, faz trim da legenda e envia replyTo apenas na primeira imagem', () => {
    const drafts = [
      makeDraft('1', '  Primeira foto  '),
      makeDraft('2', '   '),
      makeDraft('3', 'Terceira'),
    ];
    const payloads = buildMediaSendPayloads(drafts, 'msg-reply-99');

    expect(payloads).toEqual([
      {
        kind: 'image',
        mediaUrl: 'https://cdn.example/1.png',
        path: 'account-1/1.png',
        caption: 'Primeira foto',
        replyToId: 'msg-reply-99',
      },
      {
        kind: 'image',
        mediaUrl: 'https://cdn.example/2.png',
        path: 'account-1/2.png',
        caption: undefined,
        replyToId: undefined,
      },
      {
        kind: 'image',
        mediaUrl: 'https://cdn.example/3.png',
        path: 'account-1/3.png',
        caption: 'Terceira',
        replyToId: undefined,
      },
    ]);
  });
});

describe('isTransientGatewayError', () => {
  it('retorna true para 502/503/504 sem mensagem JSON da aplicação', () => {
    expect(isTransientGatewayError(502, false)).toBe(true);
    expect(isTransientGatewayError(503, false)).toBe(true);
    expect(isTransientGatewayError(504, false)).toBe(true);
  });

  it('retorna false quando a aplicação devolveu erro JSON estruturado', () => {
    expect(isTransientGatewayError(502, true)).toBe(false);
    expect(isTransientGatewayError(503, true)).toBe(false);
  });

  it('retorna false para outros status HTTP (400, 429, 500)', () => {
    expect(isTransientGatewayError(400, false)).toBe(false);
    expect(isTransientGatewayError(429, false)).toBe(false);
    expect(isTransientGatewayError(500, false)).toBe(false);
  });
});
