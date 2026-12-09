"use client";

/**
 * Flow-level panels: the trigger (when does this flow run) and the
 * entry-node picker (which node does it start at).
 *
 * These used to live only inside the list view, so a user working on
 * the canvas had no way to change the trigger without switching views
 * — and the trigger is the one field that decides whether a flow runs
 * at all. They're extracted here so both views mount the same
 * component, and the canvas can also show the trigger issues that the
 * list view renders under its trigger panel.
 *
 * The canvas nests this inside a collapsible panel on the canvas
 * itself; the list renders it as the two cards above the node list.
 */

import { useCallback, useState } from "react";
import { CornerDownRight } from "lucide-react";

import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { ValidationIssue } from "@/lib/flows/validate";
import { IssueLine } from "./validation-panel";
import { NodeKeySelect } from "./forms/fields";
import type { BuilderState } from "./flow-editor-state";

type T = ReturnType<typeof import("next-intl").useTranslations>;

function KeywordsInput({
  keywords,
  onChange,
  t,
}: {
  keywords: string[];
  onChange: (keywords: string[]) => void;
  t: T;
}) {
  // Seeded once on mount, same as the list view's original — the
  // parent remounts this input when the trigger type changes, which is
  // the only moment the persisted list can change out from under an
  // in-progress edit.
  const [draft, setDraft] = useState(keywords.join(", "));

  const commit = useCallback(() => {
    const parsed = draft
      .split(",")
      .map((k) => k.trim())
      .filter(Boolean);
    setDraft(parsed.join(", "));
    onChange(parsed);
  }, [draft, onChange]);

  return (
    <Input
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          commit();
        }
      }}
      placeholder={t("keywordsPlaceholder")}
      className="bg-muted"
    />
  );
}

export function FlowTriggerPanel({
  state,
  setState,
  triggerIssues,
  t,
  bare = false,
}: {
  state: BuilderState;
  setState: React.Dispatch<React.SetStateAction<BuilderState>>;
  triggerIssues: ValidationIssue[];
  t: T;
  /**
   * Drop the outer card + heading. The canvas mounts this inside a
   * surface that already supplies both (the node sheet's own header,
   * and the floating settings panel), where a nested card would read
   * as a box inside a box.
   */
  bare?: boolean;
}) {
  const body = (
    <>
      {/* One column until there's genuinely room for two. The list view
          renders this at page width (md:grid-cols-2 fits); the canvas
          renders the same component inside a narrow sheet, where two
          half-width columns squeeze the 361px trigger until it overlaps
          the keywords field beside it. Container queries express that
          honestly, where a viewport breakpoint can't. */}
      <div className="@container">
        <div className="grid grid-cols-1 gap-3 @md:grid-cols-2">
        <div>
          <label className="text-muted-foreground mb-1 block text-xs">
            {t("whenLabel")}
          </label>
          <Select
            value={state.trigger_type}
            onValueChange={(v) =>
              setState((s) => ({
                ...s,
                trigger_type: v as BuilderState["trigger_type"],
                trigger_config:
                  v === "keyword" ? { keywords: [] } : v === "manual" ? {} : {},
              }))
            }
          >
            <SelectTrigger className="bg-muted max-w-full data-[size=default]:h-auto data-[size=default]:min-h-8 data-[size=default]:whitespace-normal *:data-[slot=select-value]:line-clamp-none">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="keyword">
                {t("triggerKeywordTitle")}
              </SelectItem>
              <SelectItem value="first_inbound_message">
                {t("triggerFirstInboundTitle")}
              </SelectItem>
              <SelectItem value="manual">{t("triggerManualTitle")}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {state.trigger_type === "keyword" && (
          <div>
            <label className="text-muted-foreground mb-1 block text-xs">
              {t("keywordsLabel")}
            </label>
            <KeywordsInput
              keywords={
                Array.isArray(state.trigger_config.keywords)
                  ? (state.trigger_config.keywords as string[])
                  : []
              }
              onChange={(keywords) =>
                setState((s) => ({
                  ...s,
                  trigger_config: { ...s.trigger_config, keywords },
                }))
              }
              t={t}
            />
          </div>
        )}
        </div>
      </div>
      {triggerIssues.length > 0 && (
        <div className="mt-3 flex flex-col gap-1">
          {triggerIssues.map((i, ix) => (
            <IssueLine key={ix} issue={i} />
          ))}
        </div>
      )}
    </>
  );

  if (bare) return body;

  return (
    <section className="border-border bg-card rounded-lg border p-4">
      <h2 className="text-foreground mb-3 text-sm font-semibold">
        {t("triggerTitle")}
      </h2>
      {body}
    </section>
  );
}

export function FlowEntryPicker({
  state,
  setState,
  t,
}: {
  state: BuilderState;
  setState: React.Dispatch<React.SetStateAction<BuilderState>>;
  t: T;
}) {
  if (state.nodes.length === 0) return null;
  return (
    <section className="border-border bg-card flex items-center gap-3 rounded-lg border p-3">
      <CornerDownRight className="text-primary h-4 w-4 shrink-0" />
      <span className="text-muted-foreground text-xs">
        {t("entryNodeTitle")}
      </span>
      <NodeKeySelect
        value={state.entry_node_id}
        nodes={state.nodes}
        onChange={(key) => setState((s) => ({ ...s, entry_node_id: key }))}
        placeholder={t("entryNodePlaceholder")}
        className="max-w-xs flex-1"
      />
    </section>
  );
}
