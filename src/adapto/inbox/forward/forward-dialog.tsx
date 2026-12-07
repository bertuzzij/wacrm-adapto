"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Check,
  Forward,
  Loader2,
  Phone,
  Search,
  User,
  Users,
  X,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { isGroupPhoneKey } from "@/adapto/whatsapp-groups/identity";
import { MAX_FORWARD_TARGETS, normalizePhoneTarget } from "./rules";

type TargetFilter = "all" | "direct" | "group";

interface PickerEntry {
  /** Chave única para seleção na lista (`conv:<id>` | `contact:<id>` | `phone:<digits>`). */
  key: string;
  kind: "conversation" | "contact" | "phone";
  isGroup: boolean;
  label: string;
  subtitle: string;
  avatarUrl?: string | null;
  conversationId?: string;
  contactId?: string;
  phone?: string;
}

interface ForwardDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  messageIds: string[];
  onForwarded: () => void;
}

export function ForwardDialog({
  open,
  onOpenChange,
  messageIds,
  onForwarded,
}: ForwardDialogProps) {
  const t = useTranslations("Inbox.forward");

  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<TargetFilter>("all");
  const [entries, setEntries] = useState<PickerEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<PickerEntry[]>([]);
  const [sending, setSending] = useState(false);

  // Carrega conversas recentes (contatos + grupos) e contatos sem conversa
  // toda vez que o modal abre, respeitando a RLS da conta atual.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const supabase = createClient();

    (async () => {
      setLoading(true);
      try {
        const [{ data: convs }, { data: contacts }] = await Promise.all([
          supabase
            .from("conversations")
            .select(
              "id, kind, last_message_at, contacts!inner(id, name, phone, avatar_url)",
            )
            .order("last_message_at", { ascending: false, nullsFirst: false })
            .limit(150),
          supabase
            .from("contacts")
            .select("id, name, phone, avatar_url")
            .order("name", { ascending: true, nullsFirst: false })
            .limit(200),
        ]);

        if (cancelled) return;

        const list: PickerEntry[] = [];
        const seenContactIds = new Set<string>();

        for (const row of convs ?? []) {
          const contact = Array.isArray(row.contacts)
            ? row.contacts[0]
            : row.contacts;
          if (!contact?.id || !contact.phone) continue;
          seenContactIds.add(contact.id);
          const isGroup =
            row.kind === "group" || isGroupPhoneKey(contact.phone);
          list.push({
            key: `conv:${row.id}`,
            kind: "conversation",
            isGroup,
            label: contact.name?.trim() || (isGroup ? t("unnamedGroup") : contact.phone),
            subtitle: isGroup ? t("groupLabel") : contact.phone,
            avatarUrl: contact.avatar_url,
            conversationId: row.id,
            contactId: contact.id,
          });
        }

        for (const c of contacts ?? []) {
          if (!c.id || !c.phone || seenContactIds.has(c.id)) continue;
          const isGroup = isGroupPhoneKey(c.phone);
          list.push({
            key: `contact:${c.id}`,
            kind: "contact",
            isGroup,
            label: c.name?.trim() || (isGroup ? t("unnamedGroup") : c.phone),
            subtitle: isGroup ? t("groupLabel") : c.phone,
            avatarUrl: c.avatar_url,
            contactId: c.id,
          });
        }

        setEntries(list);
      } catch (err) {
        console.error("[forward-dialog] load targets failed:", err);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [open, t]);

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      setQuery("");
      setFilter("all");
      setSelected([]);
    }
    onOpenChange(nextOpen);
  };

  const selectedKeys = useMemo(
    () => new Set(selected.map((s) => s.key)),
    [selected],
  );

  const filteredEntries = useMemo(() => {
    const q = query.trim().toLowerCase();
    const digitsQuery = q.replace(/\D/g, "");

    return entries.filter((entry) => {
      if (filter === "direct" && entry.isGroup) return false;
      if (filter === "group" && !entry.isGroup) return false;
      if (!q) return true;
      if (entry.label.toLowerCase().includes(q)) return true;
      if (entry.subtitle.toLowerCase().includes(q)) return true;
      if (
        digitsQuery.length >= 4 &&
        entry.subtitle.replace(/\D/g, "").includes(digitsQuery)
      ) {
        return true;
      }
      return false;
    });
  }, [entries, filter, query]);

  // Se o usuário digitou um telefone válido (≥10 dígitos) que não aparece exato
  // na lista, oferece a opção rápida para encaminhar direto para esse número.
  const customPhoneEntry = useMemo<PickerEntry | null>(() => {
    if (filter === "group") return null;
    const digits = normalizePhoneTarget(query);
    if (!digits) return null;
    const alreadyExists = entries.some(
      (e) => !e.isGroup && e.subtitle.replace(/\D/g, "") === digits,
    );
    if (alreadyExists) return null;
    return {
      key: `phone:${digits}`,
      kind: "phone",
      isGroup: false,
      label: `+${digits}`,
      subtitle: t("newPhoneHint"),
      phone: digits,
    };
  }, [entries, filter, query, t]);

  const toggleTarget = (entry: PickerEntry) => {
    setSelected((prev) => {
      if (prev.some((p) => p.key === entry.key)) {
        return prev.filter((p) => p.key !== entry.key);
      }
      if (prev.length >= MAX_FORWARD_TARGETS) {
        toast.error(t("maxTargetsReached", { max: MAX_FORWARD_TARGETS }));
        return prev;
      }
      return [...prev, entry];
    });
  };

  const handleConfirm = async () => {
    if (selected.length === 0 || messageIds.length === 0 || sending) return;
    setSending(true);
    try {
      const targets = selected.map((s) => {
        if (s.kind === "conversation" && s.conversationId) {
          return { kind: "conversation" as const, conversation_id: s.conversationId };
        }
        if (s.kind === "contact" && s.contactId) {
          return { kind: "contact" as const, contact_id: s.contactId };
        }
        return { kind: "phone" as const, phone: s.phone ?? "" };
      });

      const res = await fetch("/api/adapto/messages/forward", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message_ids: messageIds, targets }),
      });
      const data = (await res.json().catch(() => null)) as {
        error?: string;
        forwardedCount?: number;
        targetCount?: number;
        failures?: Array<{ target: string; error: string }>;
      } | null;

      if (!res.ok) {
        toast.error(data?.error ?? t("forwardFailed"));
        return;
      }

      const failCount = data?.failures?.length ?? 0;
      if (failCount > 0) {
        toast.warning(
          t("forwardPartial", {
            messages: data?.forwardedCount ?? 0,
            targets: data?.targetCount ?? 0,
            failed: failCount,
          }),
        );
      } else {
        toast.success(
          t("forwardSuccess", {
            messages: messageIds.length,
            targets: data?.targetCount ?? selected.length,
          }),
        );
      }

      handleOpenChange(false);
      onForwarded();
    } catch {
      toast.error(t("forwardFailed"));
    } finally {
      setSending(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="flex max-h-[85dvh] flex-col gap-3 overflow-hidden sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("dialogTitle")}</DialogTitle>
        </DialogHeader>

        {/* Busca por nome, grupo ou número avulso */}
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("searchPlaceholder")}
            autoFocus
            className="w-full rounded-lg border border-border bg-muted py-2 pr-3 pl-9 text-sm text-foreground placeholder-muted-foreground outline-none focus:border-primary/50"
          />
        </div>

        {/* Filtros: Todos / Contatos / Grupos */}
        <div className="flex items-center gap-1.5">
          {(["all", "direct", "group"] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setFilter(tab)}
              className={cn(
                "rounded-full px-3 py-1 text-xs font-medium transition-colors",
                filter === tab
                  ? "bg-primary text-primary-foreground"
                  : "bg-muted text-muted-foreground hover:text-foreground",
              )}
            >
              {tab === "all"
                ? t("filterAll")
                : tab === "direct"
                  ? t("filterContacts")
                  : t("filterGroups")}
            </button>
          ))}
        </div>

        {/* Chips dos destinos selecionados */}
        {selected.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {selected.map((s) => (
              <span
                key={s.key}
                className="inline-flex items-center gap-1 rounded-full bg-primary/15 px-2.5 py-0.5 text-xs font-medium text-primary"
              >
                <span className="max-w-[140px] truncate">{s.label}</span>
                <button
                  type="button"
                  onClick={() => toggleTarget(s)}
                  className="rounded-full hover:bg-primary/20"
                  aria-label={t("removeTarget")}
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
        )}

        {/* Lista de contatos/grupos */}
        <div className="min-h-[220px] flex-1 overflow-y-auto rounded-lg border border-border">
          {loading ? (
            <div className="flex items-center justify-center py-10">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            </div>
          ) : (
            <div className="divide-y divide-border/60">
              {customPhoneEntry && (
                <TargetRow
                  entry={customPhoneEntry}
                  checked={selectedKeys.has(customPhoneEntry.key)}
                  onToggle={() => toggleTarget(customPhoneEntry)}
                />
              )}
              {filteredEntries.length === 0 && !customPhoneEntry ? (
                <p className="py-10 text-center text-xs text-muted-foreground">
                  {t("noTargetsFound")}
                </p>
              ) : (
                filteredEntries.map((entry) => (
                  <TargetRow
                    key={entry.key}
                    entry={entry}
                    checked={selectedKeys.has(entry.key)}
                    onToggle={() => toggleTarget(entry)}
                  />
                ))
              )}
            </div>
          )}
        </div>

        <DialogFooter className="flex items-center justify-between gap-2 sm:justify-between">
          <span className="text-xs text-muted-foreground">
            {t("summary", {
              messages: messageIds.length,
              targets: selected.length,
              max: MAX_FORWARD_TARGETS,
            })}
          </span>
          <Button
            size="sm"
            disabled={selected.length === 0 || sending}
            onClick={handleConfirm}
            className="gap-1.5"
          >
            {sending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Forward className="h-4 w-4" />
            )}
            {t("sendForward")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function TargetRow({
  entry,
  checked,
  onToggle,
}: {
  entry: PickerEntry;
  checked: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className={cn(
        "flex w-full items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-muted/70",
        checked && "bg-primary/10",
      )}
    >
      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
        {entry.kind === "phone" ? (
          <Phone className="h-4 w-4 text-primary" />
        ) : entry.isGroup ? (
          <Users className="h-4 w-4" />
        ) : (
          <User className="h-4 w-4" />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-foreground">
          {entry.label}
        </p>
        <p className="truncate text-xs text-muted-foreground">
          {entry.subtitle}
        </p>
      </div>
      <div
        className={cn(
          "flex h-5 w-5 shrink-0 items-center justify-center rounded-full border transition-colors",
          checked
            ? "border-primary bg-primary text-primary-foreground"
            : "border-muted-foreground/40",
        )}
      >
        {checked && <Check className="h-3 w-3" />}
      </div>
    </button>
  );
}
