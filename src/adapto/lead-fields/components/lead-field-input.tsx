'use client';

import { useEffect, useId, useMemo, useState } from 'react';
import { Check, Loader2 } from 'lucide-react';

import { cn } from '@/lib/utils';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  normalizeFieldType,
  parseMultiValue,
  readChoices,
  serializeMultiValue,
} from '../rules';
import type { LeadField, LeadFieldType } from '../types';

export interface LeadFieldInputProps {
  field: LeadField;
  /** Valor atual (string crua do banco). */
  value: string;
  /**
   * Entrega o valor já normalizado. Devolver `false` sinaliza falha
   * (o componente mantém o texto digitado para o agente não perder a
   * digitação numa queda de rede).
   */
  onCommit: (value: string) => Promise<boolean> | boolean;
  disabled?: boolean;
  /** Mensagem de erro já traduzida, exibida abaixo do campo. */
  error?: string | null;
  /** Moeda usada pelo tipo `money` (vem da conta). */
  currency?: string;
}

/**
 * Um campo de "Dados do lead", renderizado conforme o tipo.
 *
 * ESTE É O COMPONENTE COMPARTILHADO entre a Inbox e a ficha do
 * contato — e, na Fase 2, a ficha do negócio. Os dois lugares passam
 * o mesmo `field`/`value`/`onCommit`; nenhum formulário de campo é
 * duplicado em outro arquivo. É por isso que a Fase 1 não vira
 * retrabalho quando o escopo por negócio entrar.
 *
 * Padrão de gravação: texto/número/moeda/data/e-mail/telefone/link
 * gravam no `blur` (ou Enter); lista e sim/não gravam na escolha,
 * porque não existe "sair do campo". Múltipla escolha grava a cada
 * marcação.
 */
export function LeadFieldInput({
  field,
  value,
  onCommit,
  disabled = false,
  error = null,
  currency = 'BRL',
}: LeadFieldInputProps) {
  const inputId = useId();
  const type = normalizeFieldType(field.field_type);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  // `draft` é o que está na tela; `value` é o que está no banco.
  // Quando o pai troca de contato, o rascunho precisa acompanhar.
  const [draft, setDraft] = useState(value);
  useEffect(() => {
    setDraft(value);
  }, [value]);

  const commit = async (next: string) => {
    if (next === value) return true;
    setSaving(true);
    const ok = await onCommit(next);
    setSaving(false);
    if (ok) {
      setSaved(true);
      setTimeout(() => setSaved(false), 1400);
    } else {
      setDraft(value);
    }
    return ok;
  };

  const handleTypographyBlur = () => {
    void commit(draft);
  };

  const choices = useMemo(() => readChoices(field), [field]);
  const multiSelected = useMemo(
    () => new Set(parseMultiValue(value)),
    [value],
  );

  const shared = {
    id: inputId,
    disabled: disabled || saving,
    'aria-invalid': error ? true : undefined,
  } as const;

  let control: React.ReactNode;

  switch (type) {
    case 'textarea':
      control = (
        <Textarea
          {...shared}
          value={draft}
          rows={3}
          placeholder={field.placeholder ?? undefined}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={handleTypographyBlur}
          className={cn(
            'min-h-[64px] resize-y border-border bg-muted text-sm text-foreground',
            error && 'border-destructive',
          )}
        />
      );
      break;

    case 'select':
      control = (
        <Select
          value={draft || ''}
          onValueChange={(next) => {
            const chosen = (next ?? '') as string;
            setDraft(chosen);
            void commit(chosen);
          }}
          disabled={shared.disabled}
        >
          <SelectTrigger
            id={inputId}
            aria-invalid={error ? true : undefined}
            className={cn(
              'h-8 w-full border-border bg-muted text-sm text-foreground',
              error && 'border-destructive',
            )}
          >
            <SelectValue placeholder={field.placeholder ?? undefined}>
              {(value) => {
                const chosen = choices.find((c) => c.value === value);
                return chosen?.label ?? field.placeholder ?? '';
              }}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {choices.map((choice) => (
              <SelectItem key={choice.value} value={choice.value}>
                {choice.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      );
      break;

    case 'multiselect':
      control = (
        <div
          role="group"
          aria-labelledby={inputId}
          className={cn(
            'flex flex-wrap gap-1.5 rounded-lg border border-border bg-muted p-2',
            error && 'border-destructive',
          )}
        >
          {choices.length === 0 ? (
            <span className="px-1 text-xs text-muted-foreground">—</span>
          ) : (
            choices.map((choice) => {
              const active = multiSelected.has(choice.value);
              return (
                <button
                  key={choice.value}
                  type="button"
                  disabled={shared.disabled}
                  aria-pressed={active}
                  onClick={() => {
                    const next = new Set(multiSelected);
                    if (active) next.delete(choice.value);
                    else next.add(choice.value);
                    void commit(serializeMultiValue(Array.from(next)));
                  }}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors disabled:opacity-60',
                    active
                      ? 'border-primary/40 bg-primary/15 text-primary'
                      : 'border-border bg-background text-muted-foreground hover:text-foreground',
                  )}
                >
                  {active ? <Check className="h-2.5 w-2.5" /> : null}
                  {choice.label}
                </button>
              );
            })
          )}
        </div>
      );
      break;

    case 'checkbox':
      control = (
        <button
          type="button"
          id={inputId}
          role="switch"
          aria-checked={draft === 'true'}
          disabled={shared.disabled}
          onClick={() => {
            const next = draft === 'true' ? 'false' : 'true';
            setDraft(next);
            void commit(next);
          }}
          className={cn(
            'inline-flex h-7 items-center gap-2 rounded-full border px-2.5 text-xs font-medium transition-colors disabled:opacity-60',
            draft === 'true'
              ? 'border-primary/40 bg-primary/15 text-primary'
              : 'border-border bg-muted text-muted-foreground',
          )}
        >
          <span
            aria-hidden
            className={cn(
              'h-2 w-2 rounded-full',
              draft === 'true' ? 'bg-primary' : 'bg-muted-foreground/50',
            )}
          />
          {draft === 'true' ? 'Sim' : 'Não'}
        </button>
      );
      break;

    case 'date':
      control = (
        <Input
          {...shared}
          type="date"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={handleTypographyBlur}
          className={cn(
            'h-8 border-border bg-muted text-sm text-foreground',
            error && 'border-destructive',
          )}
        />
      );
      break;

    case 'datetime':
      control = (
        <Input
          {...shared}
          type="datetime-local"
          value={toDatetimeLocal(draft)}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={handleTypographyBlur}
          className={cn(
            'h-8 border-border bg-muted text-sm text-foreground',
            error && 'border-destructive',
          )}
        />
      );
      break;

    case 'money':
      control = (
        <div className="relative">
          <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-[11px] font-medium text-muted-foreground">
            {currency}
          </span>
          <Input
            {...shared}
            inputMode="decimal"
            value={draft}
            placeholder={field.placeholder ?? undefined}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={handleTypographyBlur}
            className={cn(
              'h-8 border-border bg-muted pl-11 text-sm text-foreground tabular-nums',
              error && 'border-destructive',
            )}
          />
        </div>
      );
      break;

    case 'number':
      control = (
        <Input
          {...shared}
          inputMode="decimal"
          value={draft}
          placeholder={field.placeholder ?? undefined}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={handleTypographyBlur}
          className={cn(
            'h-8 border-border bg-muted text-sm text-foreground tabular-nums',
            error && 'border-destructive',
          )}
        />
      );
      break;

    default:
      control = (
        <Input
          {...shared}
          type={
            type === 'email' ? 'email' : type === 'phone' ? 'tel' : type === 'url' ? 'url' : 'text'
          }
          value={draft}
          placeholder={field.placeholder ?? undefined}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={handleTypographyBlur}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              e.currentTarget.blur();
            }
          }}
          className={cn(
            'h-8 border-border bg-muted text-sm text-foreground',
            error && 'border-destructive',
          )}
        />
      );
      break;
  }

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1.5">
        <label
          htmlFor={inputId}
          className="min-w-0 flex-1 text-[11px] font-medium text-muted-foreground"
        >
          {field.field_name}
          {field.is_required ? (
            <span aria-hidden className="ml-0.5 text-destructive">
              *
            </span>
          ) : null}
        </label>
        {saving ? (
          <Loader2 className="h-3 w-3 shrink-0 animate-spin text-muted-foreground" />
        ) : saved ? (
          <Check className="h-3 w-3 shrink-0 text-primary" />
        ) : null}
      </div>

      {control}

      {error ? (
        <p className="text-[10px] text-destructive">{error}</p>
      ) : field.help_text ? (
        <p className="text-[10px] text-muted-foreground">{field.help_text}</p>
      ) : null}
    </div>
  );
}

/**
 * `<input type="datetime-local">` só aceita `YYYY-MM-DDTHH:mm`.
 * O banco pode guardar segundos; corta para não invalidar o valor
 * exibido (um input com valor inválido aparece vazio e o agente
 * pensa que o dado sumiu).
 */
function toDatetimeLocal(raw: string): string {
  const match = raw.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})/);
  return match ? match[1] : '';
}

export type { LeadFieldType };
