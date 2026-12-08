import { describe, expect, it } from 'vitest';
import {
  extractLidFromPayload,
  extractPhoneFromPayload,
  normalizeLid,
  sanitizeJidToPhone,
} from './extract';

describe('sanitizeJidToPhone', () => {
  it('extrai dígitos de JIDs @s.whatsapp.net e @c.us', () => {
    expect(sanitizeJidToPhone('5511999998888@s.whatsapp.net')).toBe('5511999998888');
    expect(sanitizeJidToPhone('5511999998888@c.us')).toBe('5511999998888');
  });

  it('remove sufixo de dispositivo (:device) sem corromper o número', () => {
    expect(sanitizeJidToPhone('5511999998888:12@s.whatsapp.net')).toBe('5511999998888');
    expect(sanitizeJidToPhone('554991559280:0@s.whatsapp.net')).toBe('554991559280');
  });

  it('rejeita LID, grupo, newsletter e status', () => {
    expect(sanitizeJidToPhone('25229342556178@lid')).toBeNull();
    expect(sanitizeJidToPhone('5511999998888-123456@g.us')).toBeNull();
    expect(sanitizeJidToPhone('120363000000@newsletter')).toBeNull();
    expect(sanitizeJidToPhone('status@broadcast')).toBeNull();
    expect(sanitizeJidToPhone('123')).toBeNull();
  });
});

describe('normalizeLid', () => {
  it('normaliza LID com e sem sufixo de dispositivo', () => {
    expect(normalizeLid('25229342556178@lid')).toBe('25229342556178@lid');
    expect(normalizeLid('25229342556178:4@lid')).toBe('25229342556178@lid');
    expect(normalizeLid('5511999998888@s.whatsapp.net')).toBeNull();
  });
});

describe('extractPhoneFromPayload', () => {
  it('extrai _data.Info.SenderAlt (GOWS) em mensagem inbound vinda com @lid', () => {
    const res = extractPhoneFromPayload(
      '25229342556178@lid',
      {
        from: '25229342556178@lid',
        _data: {
          Info: {
            Sender: '25229342556178@lid',
            SenderAlt: '554991559280:0@s.whatsapp.net',
          },
        },
      },
      { direction: 'inbound', myPhone: '5511000000009' },
    );
    expect(res).toEqual({
      phone: '554991559280',
      source: '_data.Info.SenderAlt',
    });
  });

  it('extrai _data.Info.RecipientAlt (GOWS) em mensagem outbound (fromMe)', () => {
    const res = extractPhoneFromPayload(
      '11223344556677@lid',
      {
        from: '89288276484171@lid',
        _data: {
          Info: {
            Chat: '11223344556677@lid',
            RecipientAlt: '556791646364:2@s.whatsapp.net',
          },
        },
      },
      { direction: 'outbound', myPhone: '5511000000009' },
    );
    expect(res).toEqual({
      phone: '556791646364',
      source: '_data.Info.RecipientAlt',
    });
  });

  it('usa _data.key.remoteJidAlt (Baileys) como fallback', () => {
    const res = extractPhoneFromPayload(
      '25229342556178@lid',
      {
        from: '25229342556178@lid',
        _data: {
          key: {
            remoteJidAlt: '5511988887777@s.whatsapp.net',
          },
        },
      },
      { direction: 'inbound', myPhone: '5511000000009' },
    );
    expect(res).toEqual({
      phone: '5511988887777',
      source: '_data.key.remoteJidAlt',
    });
  });

  it('nunca devolve o próprio número (myPhone) via campo alternativo quando chatId é @lid', () => {
    const res = extractPhoneFromPayload(
      '25229342556178@lid',
      {
        from: '25229342556178@lid',
        _data: {
          Info: {
            SenderAlt: '5511000000009@s.whatsapp.net',
          },
        },
      },
      { direction: 'inbound', myPhone: '5511000000009' },
    );
    expect(res).toBeNull();
  });

  it('permite o próprio número quando chatId já é o JID telefônico (conversa consigo mesmo / sms-relay)', () => {
    const inboundSelf = extractPhoneFromPayload(
      '5516996066156@s.whatsapp.net',
      {
        from: '5516996066156@s.whatsapp.net',
      },
      { direction: 'inbound', myPhone: '5516996066156' },
    );
    expect(inboundSelf).toEqual({
      phone: '5516996066156',
      source: 'chatId',
    });

    const outboundSelf = extractPhoneFromPayload(
      '5516996066156@s.whatsapp.net',
      {
        from: '89288276484171@lid',
        to: '5516996066156@s.whatsapp.net',
      },
      { direction: 'outbound', myPhone: '5516996066156' },
    );
    expect(outboundSelf).toEqual({
      phone: '5516996066156',
      source: 'chatId',
    });
  });
});

describe('extractLidFromPayload', () => {
  it('encontra o LID canônico tanto em inbound quanto em outbound', () => {
    expect(
      extractLidFromPayload('25229342556178:1@lid', {}, 'inbound'),
    ).toBe('25229342556178@lid');
    expect(
      extractLidFromPayload(
        '556791646364@s.whatsapp.net',
        { _data: { Info: { Chat: '11223344556677@lid' } } },
        'outbound',
      ),
    ).toBe('11223344556677@lid');
  });
});
