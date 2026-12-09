"use client";

/**
 * The "Show advanced" disclosure that both editor views render under
 * a node's config form.
 *
 * Lifted out of `flow-builder.tsx` when the canvas side-sheet gained
 * parity with the list card: the two views mount the same per-node
 * form (`NodeConfigForm`), and now the same advanced section too —
 * one component means the canvas can never quietly lose the
 * `node_key` editor that the list view has.
 *
 * Controlled on purpose. The list view passes one `showAdvanced`
 * flag to both `NodeConfigForm` (which reveals the reply-id hints
 * inline next to the interactive fields) and this section, so a
 * single toggle still drives both — which is what it did before the
 * extraction. An uncontrolled internal state here would have
 * silently decoupled the two halves.
 */

import { ChevronDown, ChevronUp } from "lucide-react";

import { Input } from "@/components/ui/input";
import { slugify, type BuilderNode } from "../shared";

export function NodeAdvancedSection({
  node,
  showAdvanced,
  onToggle,
  onUpdate,
  t,
}: {
  node: BuilderNode;
  showAdvanced: boolean;
  onToggle: () => void;
  /** Writes non-config fields (the node_key rename). */
  onUpdate: (patch: Partial<BuilderNode>) => void;
  t: ReturnType<typeof import("next-intl").useTranslations>;
}) {
  const hasReplyIds =
    node.node_type === "send_buttons" || node.node_type === "send_list";
  return (
    <div className="border-border border-t pt-3">
      <button
        type="button"
        onClick={onToggle}
        className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-xs"
      >
        {showAdvanced ? (
          <ChevronUp className="h-3 w-3" />
        ) : (
          <ChevronDown className="h-3 w-3" />
        )}
        {showAdvanced ? t("hideAdvanced") : t("showAdvanced")}
      </button>
      {showAdvanced && (
        <div className="mt-3 flex flex-col gap-3">
          <div>
            <label className="text-muted-foreground mb-1 block text-xs">
              {t("nodeKeyLabel")}
            </label>
            <Input
              value={node.node_key}
              onChange={(e) =>
                onUpdate({ node_key: slugify(e.target.value, node.node_key) })
              }
              className="bg-muted font-mono text-xs"
            />
          </div>
          {hasReplyIds && (
            <p className="text-muted-foreground text-[10px]">
              {t("replyIdsHint")}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
