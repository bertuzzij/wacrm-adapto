'use client';

import { useCallback, useState } from 'react';
import { Loader2, SpellCheck } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { GatedButton } from '@/components/ui/gated-button';
import { validateSpellcheckInput } from './rules';

export interface SpellcheckButtonProps {
  text: string;
  conversationId: string;
  readOnly: boolean;
  disabled: boolean;
  onApply: (correctedText: string) => void;
}

/**
 * Botão de corretor ortográfico e gramatical com IA na barra do composer.
 *
 * Usa o provedor de IA configurado na conta via `/api/adapto/ai/spellcheck`
 * e oferece "Desfazer" imediato no toast caso o atendente queira restaurar
 * o texto original.
 */
export function SpellcheckButton({
  text,
  conversationId,
  readOnly,
  disabled,
  onApply,
}: SpellcheckButtonProps) {
  const t = useTranslations('Inbox.composer');
  const tGate = useTranslations('GatedButton');
  const [checking, setChecking] = useState(false);

  const isInvalid = validateSpellcheckInput(text) !== null;

  const handleSpellcheck = useCallback(async () => {
    if (checking || disabled || isInvalid) return;

    const originalText = text;
    setChecking(true);
    try {
      const res = await fetch('/api/adapto/ai/spellcheck', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: originalText,
          conversation_id: conversationId,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        corrected?: string;
        changed?: boolean;
        error?: string;
        code?: string;
      };

      if (!res.ok) {
        if (data.code === 'ai_not_configured') {
          toast.error(t('aiNotConfigured'));
        } else {
          toast.error(data.error ?? t('spellcheck.failed'));
        }
        return;
      }

      if (!data.changed || typeof data.corrected !== 'string') {
        toast.info(t('spellcheck.noChanges'));
        return;
      }

      onApply(data.corrected);
      toast.success(t('spellcheck.applied'), {
        action: {
          label: t('spellcheck.undo'),
          onClick: () => {
            onApply(originalText);
          },
        },
      });
    } catch {
      toast.error(t('aiUnreachable'));
    } finally {
      setChecking(false);
    }
  }, [checking, disabled, isInvalid, text, conversationId, onApply, t]);

  return (
    <GatedButton
      variant="ghost"
      size="sm"
      canAct={!readOnly}
      gateReason={tGate('reasons.sendMessages')}
      disabled={disabled || checking || isInvalid}
      title={readOnly ? undefined : t('spellcheck.button')}
      aria-label={t('spellcheck.button')}
      className="h-9 w-9 shrink-0 p-0 text-muted-foreground hover:text-primary"
      onClick={handleSpellcheck}
    >
      {checking ? (
        <Loader2 className="h-4 w-4 animate-spin" />
      ) : (
        <SpellCheck className="h-4 w-4" />
      )}
    </GatedButton>
  );
}
