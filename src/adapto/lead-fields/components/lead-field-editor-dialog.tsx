'use client';

import { useMemo, useState } from 'react';
import { Loader2, Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';
import {
  CHOICE_LABEL_MAX,
  FIELD_NAME_MAX,
  FIELD_TYPE_LABELS,
  HELP_TEXT_MAX,
  MAX_CHOICES,
  PLACEHOLDER_MAX,
  SECTION_NAME_MAX,
  needsChoices,
  readChoices,
  sanitizeChoices,
} from '../rules';
import { LEAD_FIELD_TYPES, type LeadField, type LeadFieldType } from '../types';

export interface LeadFieldDraft {
  field_name: string;
  field_type: LeadFieldType;
  section: string;
  placeholder: string;
  help_text: string;
  is_required: boolean;
  show_in_inbox: boolean;
  choices: { value: string; label: string }[];
}

export function draftFromField(field: LeadField | null): LeadFieldDraft {
  return {
    field_name: field?.field_name ?? '',
    field_type: (field?.field_type ?? 'text') as LeadFieldType,
    section: field?.section ?? '',
    placeholder: field?.placeholder ?? '',
    help_text: field?.help_text ?? '',
    is_required: field?.is_required ?? false,
    show_in_inbox: field?.show_in_inbox ?? true,
    choices: field ? readChoices(field) : [],
  };
}

interface LeadFieldEditorDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** `null` = criar um campo novo. */
  field: LeadField | null;
  /** Nomes já usados (sem o próprio), para barrar duplicata. */
  existingNames: readonly string[];
  /** Seções já cadastradas, oferecidas como atalho. */
  existingSections: readonly string[];
  onSave: (draft: LeadFieldDraft) => Promise<boolean>;
}

/**
 * Cadastro/edição de UM campo do lead.
 *
 * Validar aqui não substitui a validação do banco: o `field_name` é
 * obrigatório e o nome duplicado é barrado porque dois campos
 * homônimos no painel viram duas caixas idênticas, impossíveis de
 * distinguir pelo agente.
 */
export function LeadFieldEditorDialog({
  open,
  onOpenChange,
  field,
  existingNames,
  existingSections,
  onSave,
}: LeadFieldEditorDialogProps) {
  const t = useTranslations('Settings.leadFields.editor');
  const [draft, setDraft] = useState<LeadFieldDraft>(() => draftFromField(field));
  const [saving, setSaving] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);

  // Padrão recomendado pelo React para "estado que acompanha uma prop":
  // ajusta durante o render, sem efeito e sem cascata. A chave fica
  // `open` + id para que reabrir o MESMO campo depois de cancelar
  // volte ao valor salvo, em vez de reter a edição descartada.
  const draftKey = `${open ? 'open' : 'closed'}:${field?.id ?? 'new'}`;
  const [syncedKey, setSyncedKey] = useState(draftKey);
  if (syncedKey !== draftKey) {
    setSyncedKey(draftKey);
    setDraft(draftFromField(field));
    setNameError(null);
  }

  const showChoices = needsChoices(draft.field_type);

  const sections = useMemo(() => {
    const set = new Set(existingSections.map((s) => s.trim()).filter(Boolean));
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [existingSections]);

  const handleTypeChange = (next: string | null) => {
    const type = (next ?? 'text') as LeadFieldType;
    setDraft((prev) => ({
      ...prev,
      field_type: type,
      // Ao entrar num tipo de lista, nasce com uma opção vazia
      // pronta para digitar; ao sair, mantém as opções caso o
      // admin volte — nada de apagar trabalho por escolha errada.
      choices:
        needsChoices(type) && prev.choices.length === 0
          ? [{ value: '', label: '' }]
          : prev.choices,
    }));
  };

  const updateChoice = (index: number, label: string) => {
    setDraft((prev) => {
      const choices = prev.choices.map((choice, i) =>
        i === index ? { value: label, label } : choice,
      );
      return { ...prev, choices };
    });
  };

  const handleSave = async () => {
    const name = draft.field_name.trim();
    if (!name) {
      setNameError(t('nameRequired'));
      return;
    }
    const lower = name.toLowerCase();
    if (existingNames.some((n) => n.toLowerCase() === lower)) {
      setNameError(t('nameDuplicate', { name }));
      return;
    }
    setNameError(null);

    setSaving(true);
    const ok = await onSave({
      ...draft,
      field_name: name.slice(0, FIELD_NAME_MAX),
      section: draft.section.trim().slice(0, SECTION_NAME_MAX),
      placeholder: draft.placeholder.trim().slice(0, PLACEHOLDER_MAX),
      help_text: draft.help_text.trim().slice(0, HELP_TEXT_MAX),
      choices: sanitizeChoices(draft.choices) ?? [],
    });
    setSaving(false);

    if (ok) onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="border-border bg-popover text-popover-foreground sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {field ? t('editTitle', { name: field.field_name }) : t('createTitle')}
          </DialogTitle>
          <DialogDescription className="text-muted-foreground">
            {t('description')}
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[62vh] space-y-3 overflow-y-auto pr-1">
          <div className="space-y-1.5">
            <Label className="text-muted-foreground">{t('name')}</Label>
            <Input
              autoFocus
              value={draft.field_name}
              maxLength={FIELD_NAME_MAX}
              onChange={(e) => {
                setDraft((prev) => ({ ...prev, field_name: e.target.value }));
                setNameError(null);
              }}
              placeholder={t('namePlaceholder')}
              className={cn(
                'border-border bg-muted text-foreground',
                nameError && 'border-destructive',
              )}
            />
            {nameError ? (
              <p className="text-xs text-destructive">{nameError}</p>
            ) : null}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label className="text-muted-foreground">{t('type')}</Label>
              <Select
                value={draft.field_type}
                onValueChange={handleTypeChange}
              >
                <SelectTrigger className="w-full border-border bg-muted text-foreground">
                  {/* Base UI mostra o valor cru (`text`) sem este
                      callback — ele não recebe `items`, e o valor
                      gravado é o código do tipo, não o rótulo. */}
                  <SelectValue>
                    {(value) =>
                      FIELD_TYPE_LABELS[value as LeadFieldType] ??
                      FIELD_TYPE_LABELS.text
                    }
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {LEAD_FIELD_TYPES.map((type) => (
                    <SelectItem key={type} value={type}>
                      {FIELD_TYPE_LABELS[type]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label className="text-muted-foreground">{t('section')}</Label>
              <Input
                value={draft.section}
                maxLength={SECTION_NAME_MAX}
                list="lead-field-sections"
                onChange={(e) =>
                  setDraft((prev) => ({ ...prev, section: e.target.value }))
                }
                placeholder={t('sectionPlaceholder')}
                className="border-border bg-muted text-foreground"
              />
              <datalist id="lead-field-sections">
                {sections.map((section) => (
                  <option key={section} value={section} />
                ))}
              </datalist>
            </div>
          </div>

          {showChoices ? (
            <div className="space-y-1.5 rounded-lg border border-border p-2">
              <div className="flex items-center justify-between gap-2">
                <Label className="text-muted-foreground">{t('choices')}</Label>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={draft.choices.length >= MAX_CHOICES}
                  onClick={() =>
                    setDraft((prev) => ({
                      ...prev,
                      choices: [...prev.choices, { value: '', label: '' }],
                    }))
                  }
                  className="h-6 gap-1 px-1.5 text-[11px]"
                >
                  <Plus className="h-3 w-3" />
                  {t('addChoice')}
                </Button>
              </div>

              <div className="space-y-1.5">
                {draft.choices.map((choice, index) => (
                  <div key={index} className="flex items-center gap-1.5">
                    <Input
                      value={choice.label}
                      maxLength={CHOICE_LABEL_MAX}
                      onChange={(e) => updateChoice(index, e.target.value)}
                      placeholder={t('choicePlaceholder', { n: index + 1 })}
                      className="h-7 border-border bg-muted text-sm text-foreground"
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      onClick={() =>
                        setDraft((prev) => ({
                          ...prev,
                          choices: prev.choices.filter((_, i) => i !== index),
                        }))
                      }
                      className="shrink-0 text-muted-foreground hover:text-red-400"
                      aria-label={t('removeChoice')}
                    >
                      <Trash2 className="h-3 w-3" />
                    </Button>
                  </div>
                ))}
                {draft.choices.length === 0 ? (
                  <p className="px-1 py-1 text-[11px] text-muted-foreground">
                    {t('noChoices')}
                  </p>
                ) : null}
              </div>
            </div>
          ) : null}

          <div className="space-y-1.5">
            <Label className="text-muted-foreground">{t('placeholder')}</Label>
            <Input
              value={draft.placeholder}
              maxLength={PLACEHOLDER_MAX}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, placeholder: e.target.value }))
              }
              placeholder={t('placeholderExample')}
              className="border-border bg-muted text-foreground"
            />
          </div>

          <div className="space-y-1.5">
            <Label className="text-muted-foreground">{t('helpText')}</Label>
            <Input
              value={draft.help_text}
              maxLength={HELP_TEXT_MAX}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, help_text: e.target.value }))
              }
              placeholder={t('helpTextExample')}
              className="border-border bg-muted text-foreground"
            />
          </div>

          <div className="space-y-2 rounded-lg border border-border p-2">
            <ToggleRow
              checked={draft.is_required}
              onChange={(v) =>
                setDraft((prev) => ({ ...prev, is_required: v }))
              }
              label={t('required')}
              hint={t('requiredHint')}
            />
            <ToggleRow
              checked={draft.show_in_inbox}
              onChange={(v) =>
                setDraft((prev) => ({ ...prev, show_in_inbox: v }))
              }
              label={t('showInInbox')}
              hint={t('showInInboxHint')}
            />
          </div>
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={saving}
            className="border-border"
          >
            {t('cancel')}
          </Button>
          <Button
            onClick={() => void handleSave()}
            disabled={saving}
            className="bg-primary text-primary-foreground hover:bg-primary/90"
          >
            {saving ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
            {t('save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ToggleRow({
  checked,
  onChange,
  label,
  hint,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  hint: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="flex w-full items-start gap-2 rounded-md px-1 py-1 text-left transition-colors hover:bg-muted/60"
    >
      <span
        aria-hidden
        className={cn(
          'mt-0.5 flex h-4 w-7 shrink-0 items-center rounded-full border transition-colors',
          checked
            ? 'border-primary/50 bg-primary/25'
            : 'border-border bg-muted',
        )}
      >
        <span
          className={cn(
            'h-3 w-3 rounded-full bg-foreground transition-transform',
            checked ? 'translate-x-3.5' : 'translate-x-0.5',
          )}
        />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-xs font-medium text-foreground">{label}</span>
        <span className="block text-[10px] text-muted-foreground">{hint}</span>
      </span>
    </button>
  );
}
