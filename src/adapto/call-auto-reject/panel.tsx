'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Loader2, PhoneOff } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  DEFAULT_CALL_AUTO_REJECT_CONFIG,
  normalizeCallAutoRejectConfig,
  type CallAutoRejectConfig,
} from './rules';

const COMMON_TIMEZONES = [
  'America/Sao_Paulo',
  'America/Manaus',
  'America/Cuiaba',
  'America/Fortaleza',
  'America/Recife',
  'America/Belem',
  'America/Rio_Branco',
  'Europe/Lisbon',
  'America/New_York',
  'UTC',
];

const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6] as const;

export function WahaCallRejectCard() {
  const { accountId, canEditSettings, profileLoading } = useAuth();
  const t = useTranslations('Settings.wahaCalls');

  const [saved, setSaved] = useState<CallAutoRejectConfig | null>(null);
  const [draft, setDraft] = useState<CallAutoRejectConfig>(DEFAULT_CALL_AUTO_REJECT_CONFIG);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    createClient()
      .from('accounts')
      .select('call_auto_reject')
      .eq('id', accountId)
      .maybeSingle()
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) {
          toast.error(t('loadFailed'));
          return;
        }
        const normalized = normalizeCallAutoRejectConfig(data?.call_auto_reject);
        setSaved(normalized);
        setDraft(normalized);
      });
    return () => {
      cancelled = true;
    };
  }, [accountId, t]);

  const dirty =
    saved !== null && JSON.stringify(draft) !== JSON.stringify(saved);

  const disabled = !canEditSettings || profileLoading || saved === null;

  const toggleDay = (day: number) => {
    setDraft((prev) => {
      const exists = prev.activeDays.includes(day);
      const nextDays = exists
        ? prev.activeDays.filter((d) => d !== day)
        : [...prev.activeDays, day].sort((a, b) => a - b);
      return { ...prev, activeDays: nextDays };
    });
  };

  async function handleSave() {
    if (!accountId || !dirty) return;
    setSaving(true);
    const normalized = normalizeCallAutoRejectConfig(draft);
    const { error } = await createClient()
      .from('accounts')
      .update({ call_auto_reject: normalized })
      .eq('id', accountId);
    setSaving(false);
    if (error) {
      toast.error(t('saveFailed'));
      return;
    }
    setSaved(normalized);
    setDraft(normalized);
    toast.success(t('saveSuccess'));
  }

  const timezoneOptions = COMMON_TIMEZONES.includes(draft.timezone)
    ? COMMON_TIMEZONES
    : [draft.timezone, ...COMMON_TIMEZONES];

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-foreground">
          <PhoneOff className="size-4 text-primary" aria-hidden />
          {t('title')}
        </CardTitle>
        <CardDescription className="text-muted-foreground">
          {t('description')}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center justify-between gap-4 rounded-md border border-border p-3">
          <div className="space-y-0.5">
            <Label htmlFor="call-force-reject" className="text-sm font-medium text-foreground">
              {t('forceRejectLabel')}
            </Label>
            <p className="text-xs text-muted-foreground">{t('forceRejectDesc')}</p>
          </div>
          <Switch
            id="call-force-reject"
            checked={draft.forceReject}
            onCheckedChange={(v) => setDraft((prev) => ({ ...prev, forceReject: !!v }))}
            disabled={disabled}
            aria-label={t('forceRejectLabel')}
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor="call-start-time">{t('startTimeLabel')}</Label>
            <Input
              id="call-start-time"
              type="time"
              value={draft.startTime}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, startTime: e.target.value }))
              }
              disabled={disabled}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="call-end-time">{t('endTimeLabel')}</Label>
            <Input
              id="call-end-time"
              type="time"
              value={draft.endTime}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, endTime: e.target.value }))
              }
              disabled={disabled}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="call-timezone">{t('timezoneLabel')}</Label>
            <Select
              value={draft.timezone}
              onValueChange={(value) => {
                if (value) setDraft((prev) => ({ ...prev, timezone: value }));
              }}
              disabled={disabled}
            >
              <SelectTrigger id="call-timezone">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {timezoneOptions.map((tz) => (
                  <SelectItem key={tz} value={tz}>
                    {tz}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="space-y-1.5">
          <Label>{t('activeDaysLabel')}</Label>
          <div className="flex flex-wrap gap-1.5">
            {WEEKDAYS.map((day) => {
              const active = draft.activeDays.includes(day);
              return (
                <Button
                  key={day}
                  type="button"
                  size="sm"
                  variant={active ? 'default' : 'outline'}
                  disabled={disabled}
                  onClick={() => toggleDay(day)}
                  aria-pressed={active}
                >
                  {t(`day${day}`)}
                </Button>
              );
            })}
          </div>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="call-auto-reply">{t('autoReplyLabel')}</Label>
          <Textarea
            id="call-auto-reply"
            rows={3}
            value={draft.autoReplyText}
            onChange={(e) =>
              setDraft((prev) => ({ ...prev, autoReplyText: e.target.value }))
            }
            placeholder={t('autoReplyPlaceholder')}
            disabled={disabled}
          />
          <p className="text-xs text-muted-foreground">{t('autoReplyHint')}</p>
        </div>

        <div className="max-w-xs space-y-1.5">
          <Label htmlFor="call-cooldown">{t('cooldownLabel')}</Label>
          <Input
            id="call-cooldown"
            type="number"
            min={0}
            max={1440}
            value={draft.cooldownMinutes}
            onChange={(e) => {
              const parsed = Number(e.target.value);
              setDraft((prev) => ({
                ...prev,
                cooldownMinutes: Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed) : 0,
              }));
            }}
            disabled={disabled}
          />
          <p className="text-xs text-muted-foreground">{t('cooldownHint')}</p>
        </div>

        {!canEditSettings ? (
          <p className="text-xs text-muted-foreground">{t('adminOnlyHint')}</p>
        ) : (
          <Button onClick={handleSave} disabled={saving || !dirty}>
            {saving ? <Loader2 className="mr-2 size-4 animate-spin" aria-hidden /> : null}
            {saving ? t('saving') : t('save')}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
