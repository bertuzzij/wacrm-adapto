"use client";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Pipeline, PipelineStage } from "@/types";
import { Label } from "@/components/ui/label";
import { Zap } from "lucide-react";
import { useTranslations } from "next-intl";

export interface PipelineIntakeDraft {
  auto_intake_enabled: boolean;
  auto_intake_stage_id: string | null;
  auto_advance_on_bot_reply_stage_id: string | null;
  auto_advance_on_reply_stage_id: string | null;
  auto_intake_ignore_groups: boolean;
}

export function pipelineIntakeDraftFrom(pipeline: Pipeline): PipelineIntakeDraft {
  return {
    auto_intake_enabled: Boolean(pipeline.auto_intake_enabled),
    auto_intake_stage_id: pipeline.auto_intake_stage_id ?? null,
    auto_advance_on_bot_reply_stage_id:
      pipeline.auto_advance_on_bot_reply_stage_id ?? null,
    auto_advance_on_reply_stage_id: pipeline.auto_advance_on_reply_stage_id ?? null,
    auto_intake_ignore_groups: pipeline.auto_intake_ignore_groups ?? true,
  };
}

/**
 * Ensures at most one pipeline per account has `auto_intake_enabled = true`
 * before updating the target pipeline (respecting the DB unique partial index).
 */
export async function clearOtherAutoIntakePipelines(
  supabase: SupabaseClient,
  pipelineId: string,
  accountId?: string | null,
): Promise<{ error: { message: string } | null }> {
  let query = supabase
    .from("pipelines")
    .update({ auto_intake_enabled: false })
    .eq("auto_intake_enabled", true)
    .neq("id", pipelineId);
  if (accountId) {
    query = query.eq("account_id", accountId);
  }
  const { error } = await query;
  return { error };
}

interface PipelineIntakeSettingsProps {
  draft: PipelineIntakeDraft;
  onChange: (next: PipelineIntakeDraft) => void;
  stages: PipelineStage[];
}

export function PipelineIntakeSettings({
  draft,
  onChange,
  stages,
}: PipelineIntakeSettingsProps) {
  const t = useTranslations("Pipelines.autoIntake");

  const effectiveInitialStageId =
    draft.auto_intake_stage_id && stages.some((s) => s.id === draft.auto_intake_stage_id)
      ? draft.auto_intake_stage_id
      : stages[0]?.id ?? "";

  return (
    <div className="space-y-3 rounded-lg border border-border bg-muted/40 p-3">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-0.5">
          <div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
            <Zap className="h-3.5 w-3.5 text-primary" />
            <span>{t("title")}</span>
          </div>
          <p className="text-xs text-muted-foreground">{t("description")}</p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={draft.auto_intake_enabled}
          onClick={() =>
            onChange({
              ...draft,
              auto_intake_enabled: !draft.auto_intake_enabled,
              auto_intake_stage_id:
                !draft.auto_intake_enabled && !draft.auto_intake_stage_id
                  ? stages[0]?.id ?? null
                  : draft.auto_intake_stage_id,
            })
          }
          className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-transparent transition-colors ${
            draft.auto_intake_enabled ? "bg-primary" : "bg-muted-foreground/30"
          }`}
        >
          <span
            className={`pointer-events-none block h-4 w-4 rounded-full bg-background shadow-sm transition-transform ${
              draft.auto_intake_enabled ? "translate-x-4" : "translate-x-0.5"
            }`}
          />
        </button>
      </div>

      {draft.auto_intake_enabled && (
        <div className="space-y-3 border-t border-border/60 pt-3">
          <div className="grid gap-1.5">
            <Label className="text-xs text-muted-foreground">
              {t("initialStageLabel")}
            </Label>
            <select
              value={effectiveInitialStageId}
              onChange={(e) => {
                const nextInitial = e.target.value || null;
                onChange({
                  ...draft,
                  auto_intake_stage_id: nextInitial,
                  auto_advance_on_bot_reply_stage_id:
                    draft.auto_advance_on_bot_reply_stage_id === nextInitial
                      ? null
                      : draft.auto_advance_on_bot_reply_stage_id,
                  auto_advance_on_reply_stage_id:
                    draft.auto_advance_on_reply_stage_id === nextInitial
                      ? null
                      : draft.auto_advance_on_reply_stage_id,
                });
              }}
              className="h-9 w-full rounded-lg border border-border bg-muted px-2.5 text-sm text-foreground outline-none focus:border-primary"
            >
              {stages.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>

          <div className="grid gap-1.5">
            <Label className="text-xs text-muted-foreground">
              {t("advanceOnBotReplyLabel")}
            </Label>
            <select
              value={draft.auto_advance_on_bot_reply_stage_id ?? ""}
              onChange={(e) =>
                onChange({
                  ...draft,
                  auto_advance_on_bot_reply_stage_id: e.target.value || null,
                })
              }
              className="h-9 w-full rounded-lg border border-border bg-muted px-2.5 text-sm text-foreground outline-none focus:border-primary"
            >
              <option value="">{t("advanceDisabled")}</option>
              {stages
                .filter((s) => s.id !== effectiveInitialStageId)
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
            </select>
            <p className="text-[11px] text-muted-foreground">
              {t("advanceOnBotReplyHint")}
            </p>
          </div>

          <div className="grid gap-1.5">
            <Label className="text-xs text-muted-foreground">
              {t("advanceOnReplyLabel")}
            </Label>
            <select
              value={draft.auto_advance_on_reply_stage_id ?? ""}
              onChange={(e) =>
                onChange({
                  ...draft,
                  auto_advance_on_reply_stage_id: e.target.value || null,
                })
              }
              className="h-9 w-full rounded-lg border border-border bg-muted px-2.5 text-sm text-foreground outline-none focus:border-primary"
            >
              <option value="">{t("advanceDisabled")}</option>
              {stages
                .filter((s) => s.id !== effectiveInitialStageId)
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
            </select>
            <p className="text-[11px] text-muted-foreground">
              {t("advanceOnReplyHint")}
            </p>
          </div>

          <label className="flex cursor-pointer items-center justify-between gap-3 pt-1">
            <span className="text-xs text-foreground">{t("ignoreGroupsLabel")}</span>
            <input
              type="checkbox"
              checked={draft.auto_intake_ignore_groups}
              onChange={(e) =>
                onChange({
                  ...draft,
                  auto_intake_ignore_groups: e.target.checked,
                })
              }
              className="h-4 w-4 accent-primary"
            />
          </label>

          <p className="text-[11px] text-muted-foreground/90">
            {t("singleActiveNote")}
          </p>
        </div>
      )}
    </div>
  );
}
