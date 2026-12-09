import { describe, expect, it } from 'vitest';
import type { PipelineReportLead } from './types';
import {
  buildReportCsv,
  filterLeads,
  formatDateTimePt,
  formatDurationPt,
  isReportRange,
  isStuck,
  leadSituation,
  resolveRangeWindow,
  searchLeads,
  situationLabelPt,
  splitSeconds,
  STUCK_AFTER_SECONDS,
} from './rules';

function lead(over: Partial<PipelineReportLead> = {}): PipelineReportLead {
  return {
    dealId: 'deal-1',
    title: 'Eduardo',
    value: 0,
    currency: 'BRL',
    status: 'open',
    archivedAt: null,
    closedAt: null,
    pipelineId: 'pipe-1',
    stageId: 'stage-1',
    stageName: 'Em atendimento',
    stageColor: '#f97316',
    contactId: 'c-1',
    contactName: 'Eduardo Silva',
    contactPhone: '+5511999990001',
    assignedTo: null,
    assigneeName: null,
    conversationId: null,
    pipelineEnteredAt: '2026-12-07T12:00:00.000Z',
    stageEnteredAt: '2026-12-08T12:00:00.000Z',
    secondsInStage: 3600,
    secondsInPipeline: 7200,
    sortAt: '2026-12-09T12:00:00.000Z',
    ...over,
  };
}

describe('resolveRangeWindow', () => {
  it('counts back whole days from now, not from midnight', () => {
    const now = new Date('2026-12-09T15:30:00.000Z');
    const { from, to } = resolveRangeWindow(7, now);
    expect(to.getTime()).toBe(now.getTime());
    expect(from.toISOString()).toBe('2026-12-02T15:30:00.000Z');
  });
});

describe('isReportRange', () => {
  it('accepts only the offered ranges', () => {
    expect(isReportRange(1)).toBe(true);
    expect(isReportRange(7)).toBe(true);
    expect(isReportRange(30)).toBe(true);
    expect(isReportRange(90)).toBe(true);
    expect(isReportRange(6)).toBe(false);
    expect(isReportRange('7')).toBe(false);
    expect(isReportRange(null)).toBe(false);
  });
});

describe('splitSeconds / formatDurationPt', () => {
  it('breaks seconds into days, hours and minutes', () => {
    expect(splitSeconds(0)).toEqual({
      days: 0,
      hours: 0,
      minutes: 0,
      lessThanMinute: true,
    });
    expect(splitSeconds(90061)).toEqual({
      days: 1,
      hours: 1,
      minutes: 1,
      lessThanMinute: false,
    });
  });

  it('never renders a negative duration', () => {
    expect(splitSeconds(-5)).toEqual({
      days: 0,
      hours: 0,
      minutes: 0,
      lessThanMinute: false,
    });
    expect(formatDurationPt(-5)).toBe('—');
    expect(formatDurationPt(null)).toBe('—');
  });

  it('formats compactly in Portuguese', () => {
    expect(formatDurationPt(30)).toBe('<1 min');
    expect(formatDurationPt(60 * 45)).toBe('45 min');
    expect(formatDurationPt(3600 * 3)).toBe('3h');
    expect(formatDurationPt(3600 * 3 + 60 * 20)).toBe('3h 20m');
    expect(formatDurationPt(86400 * 2)).toBe('2d');
    expect(formatDurationPt(86400 * 2 + 3600 * 5)).toBe('2d 5h');
  });
});

describe('leadSituation', () => {
  it('archived wins over status, and won/lost are their own situations', () => {
    expect(leadSituation(lead())).toBe('open');
    expect(leadSituation(lead({ archivedAt: '2026-12-09T00:00:00Z' }))).toBe(
      'archived',
    );
    expect(leadSituation(lead({ status: 'won' }))).toBe('won');
    expect(leadSituation(lead({ status: 'lost' }))).toBe('lost');
  });
});

describe('isStuck', () => {
  it('only flags live cards past the threshold', () => {
    expect(isStuck(lead({ secondsInStage: STUCK_AFTER_SECONDS }))).toBe(true);
    expect(isStuck(lead({ secondsInStage: STUCK_AFTER_SECONDS - 1 }))).toBe(
      false,
    );
    expect(
      isStuck(
        lead({
          secondsInStage: STUCK_AFTER_SECONDS * 3,
          archivedAt: '2026-12-09T00:00:00Z',
        }),
      ),
    ).toBe(false);
  });

  it('honours a custom threshold', () => {
    expect(isStuck(lead({ secondsInStage: 3600 }), 7200)).toBe(false);
  });
});

describe('filterLeads', () => {
  const list = [
    lead({ dealId: 'a' }),
    lead({ dealId: 'b', archivedAt: '2026-12-09T00:00:00Z' }),
    lead({ dealId: 'c', status: 'won' }),
    lead({ dealId: 'd', status: 'lost' }),
  ];

  it('splits board from attended', () => {
    expect(filterLeads(list, 'board').map((l) => l.dealId)).toEqual(['a']);
    expect(filterLeads(list, 'attended').map((l) => l.dealId)).toEqual(['b']);
    expect(filterLeads(list, 'all').map((l) => l.dealId)).toEqual([
      'a',
      'b',
      'c',
      'd',
    ]);
  });

  it('does not mutate the input', () => {
    const before = [...list];
    filterLeads(list, 'all');
    expect(list).toEqual(before);
  });
});

describe('searchLeads', () => {
  it('matches title, contact, phone, assignee and stage, case-insensitively', () => {
    const list = [
      lead({ dealId: 'a', title: 'Eduardo' }),
      lead({
        dealId: 'b',
        title: 'Neusa',
        contactName: 'Neusa Maria',
        contactPhone: '+5511988887777',
      }),
    ];
    expect(searchLeads(list, 'edu').map((l) => l.dealId)).toEqual(['a']);
    expect(searchLeads(list, 'maria').map((l) => l.dealId)).toEqual(['b']);
    expect(searchLeads(list, '9888').map((l) => l.dealId)).toEqual(['b']);
    expect(searchLeads(list, 'em atendimento').map((l) => l.dealId)).toEqual([
      'a',
      'b',
    ]);
    expect(searchLeads(list, '   ').length).toBe(2);
  });
});

describe('formatDateTimePt', () => {
  it('formats in the requested time zone and blanks invalid dates', () => {
    expect(
      formatDateTimePt('2026-12-09T15:30:00.000Z', 'America/Sao_Paulo'),
    ).toBe('09/12/2026, 12:30');
    expect(formatDateTimePt(null, 'America/Sao_Paulo')).toBe('');
    expect(formatDateTimePt('not-a-date', 'America/Sao_Paulo')).toBe('');
  });
});

describe('buildReportCsv', () => {
  it('writes a BOM, the header, CRLF rows and escaped cells', () => {
    const csv = buildReportCsv(
      [
        lead({
          title: 'Clínica, "Cardinali"',
          assigneeName: 'Jhow',
          value: 1234.5,
        }),
      ],
      'America/Sao_Paulo',
    );
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    const lines = csv.slice(1).trimEnd().split('\r\n');
    expect(lines[0]).toContain('lead,contato,telefone,etapa,situacao');
    expect(lines[1]).toContain('"Clínica, ""Cardinali"""');
    expect(lines[1]).not.toContain('Atendido'); // open card
    expect(lines[1]).toContain('No quadro');
    // pt-BR decimal comma, so the cell needs quoting when it carries one
    expect(lines[1]).toContain('"1234,50"');
  });

  it('labels each situation in the export', () => {
    expect(situationLabelPt('open')).toBe('No quadro');
    expect(situationLabelPt('archived')).toBe('Atendido');
    expect(situationLabelPt('won')).toBe('Ganho');
    expect(situationLabelPt('lost')).toBe('Perdido');
  });
});
