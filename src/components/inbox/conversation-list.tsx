"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import {
  CONVERSATION_SELECT,
  matchesContactFilters,
  normalizeConversations,
} from "@/lib/inbox/conversations";
import { applyInboxFilter, type InboxFilter } from "@/lib/inbox/inbox-filters";
import { sortConversations, isPinned } from "@/adapto/inbox/sort";
import { expiringFilterApplies } from "@/adapto/messaging-window/config";
import { useMessagingWindowEnabled } from "@/adapto/messaging-window/use-messaging-window";
import { cn } from "@/lib/utils";
import {
  STATUS_DOT_COLORS,
  shouldShowStatusDot,
  statusLabelKey,
} from "@/adapto/inbox/conversation-status";
import type { Conversation, Tag } from "@/types";
import {
  Search,
  X,
  Pin,
  ListFilter,
  SlidersHorizontal,
  Tag as TagIcon,
  Building2,
} from "lucide-react";
import { toast } from "sonner";
import { formatDistanceToNow } from "date-fns";
import { useTranslations } from "next-intl";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { ScrollArea } from "@/components/ui/scroll-area";

interface ConversationListProps {
  activeConversationId: string | null;
  onSelect: (conversation: Conversation) => void;
  conversations: Conversation[];
  onConversationsLoaded: (conversations: Conversation[]) => void;
  /**
   * Increment to force the fetch effect below to refire. The parent
   * bumps this on realtime reconnect / tab visibility → visible so the
   * list catches up on any events sent while the WS was disconnected
   * or the tab was throttled. Optional so existing callers keep working.
   */
  resyncToken?: number;
  initialFilter?: InboxFilter;
}

// A bolinha ao lado do horário é o STATUS da conversa, não o "não lido".
// A regra de quando desenhá-la vive em
// src/adapto/inbox/conversation-status.ts, com testes — `open` não desenha
// nada porque é o estado normal, e o ponto verde em toda conversa fazia
// uma conversa já lida parecer não lida.
const STATUS_COLORS = STATUS_DOT_COLORS;
const ALL_COMPANIES_VALUE = "__all__";


export function ConversationList({
  activeConversationId,
  onSelect,
  conversations,
  onConversationsLoaded,
  resyncToken = 0,
  initialFilter = "all",
}: ConversationListProps) {
  const t = useTranslations("Inbox.conversationList");
  const { accountId } = useAuth();
  const enforceWindow = useMessagingWindowEnabled(accountId);
  // Com a janela de 24h desligada o filtro "Janela fechando" nunca
  // encheria, e uma opção permanentemente vazia parece defeito.
  const showExpiringFilter = expiringFilterApplies(enforceWindow);
  
  const FILTER_OPTIONS: { label: string; value: InboxFilter }[] = useMemo(() => [
    { label: t("filterAll"), value: "all" },
    { label: t("filterUnread"), value: "unread" },
    { label: t("filterWaiting"), value: "waiting" },
    { label: t("filterUnassigned"), value: "unassigned" },
    ...(showExpiringFilter
      ? [{ label: t("filterExpiring"), value: "expiring" as InboxFilter }]
      : []),
    { label: t("filterOpen"), value: "open" },
    { label: t("filterPending"), value: "pending" },
    { label: t("filterClosed"), value: "closed" },
  ], [t, showExpiringFilter]);

  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<InboxFilter>(initialFilter);
  // Eixo separado do status: individual, grupo ou todos. Antes isto era uma
  // opção dentro do seletor de status, o que impedia combinar "não lidas"
  // com "grupos".
  const [kindFilter, setKindFilter] = useState<"all" | "direct" | "groups">("all");
  const [now, setNow] = useState(() => Date.now());
  // Overrides de fixação feitos nesta sessão (ver handleTogglePin).
  const [pins, setPins] = useState<Map<string, string | null>>(new Map());

  // Se a janela foi desligada com o filtro "Janela fechando" selecionado,
  // a lista ficaria presa num filtro que não existe mais no seletor.
  useEffect(() => {
    if (!showExpiringFilter && filter === "expiring") setFilter("all");
  }, [showExpiringFilter, filter]);

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);
  const [loading, setLoading] = useState(true);
  // Contact-based filters (issue #272). Tags use OR logic (a conversation
  // matches if its contact carries any selected tag), consistent with
  // Broadcast audience filtering. Company is an exact match on the field.
  const [tags, setTags] = useState<Tag[]>([]);
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [selectedCompany, setSelectedCompany] = useState<string | null>(null);

  // Keep the latest callback in a ref so the fetch effect below can
  // have a stable, empty-dep identity. Previously the fetch useCallback
  // depended on `onConversationsLoaded`, which depends on the parent's
  // `deepLinkConvId` — so every URL change (including one the parent
  // triggered via router.replace after a click) caused a fresh
  // conversations fetch. That extra refetch was the trigger for the
  // deep-link auto-select running a second time and wiping the active
  // thread's messages.
  // Mutation lives in an effect (not render) per React 19's refs rule;
  // the fetch runs once on mount so it's fine to read the slightly
  // older value — the very next render updates the ref for any
  // subsequent async completion.
  const onConversationsLoadedRef = useRef(onConversationsLoaded);
  useEffect(() => {
    onConversationsLoadedRef.current = onConversationsLoaded;
  });

  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;

    (async () => {
      const { data, error } = await supabase
        .from("conversations")
        .select(CONVERSATION_SELECT)
        .order("last_message_at", { ascending: false });

      if (cancelled) return;

      if (error) {
        // Supabase errors have non-enumerable properties — log fields explicitly
        console.error("Failed to fetch conversations:", {
          message: error.message,
          details: error.details,
          hint: error.hint,
          code: error.code,
        });
        setLoading(false);
        return;
      }

      onConversationsLoadedRef.current(normalizeConversations(data ?? []));
      setLoading(false);
    })();

    return () => {
      cancelled = true;
    };
    // `resyncToken` is included so the parent can force a refetch when
    // the realtime channel reconnects or the tab regains focus — catches
    // up on any events sent while the WS was disconnected or throttled.
  }, [resyncToken]);

  // Tag definitions for the filter picker — loaded once so labels/colours
  // stay stable regardless of which conversations happen to be loaded.
  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;
    (async () => {
      const { data } = await supabase.from("tags").select("*").order("name");
      if (!cancelled && data) setTags(data as Tag[]);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Company options are derived from the loaded conversations — there's no
  // separate companies table, and only companies with a live conversation
  // are worth offering as an inbox filter.
  const companies = useMemo(() => {
    const set = new Set<string>();
    for (const c of conversations) {
      const co = c.contact?.company?.trim();
      if (co) set.add(co);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [conversations]);

  const tagsById = useMemo(() => {
    const m = new Map<string, Tag>();
    for (const t of tags) m.set(t.id, t);
    return m;
  }, [tags]);

  const filtered = useMemo(() => {
    let result = applyInboxFilter(conversations, filter, now);

    // Tipo de conversa, num eixo próprio.
    if (kindFilter !== "all") {
      result = result.filter((c) =>
        kindFilter === "groups"
          ? c.kind === "group"
          // `kind` ausente = conversa anterior à migração 063, que só tinha
          // individual. Tratar como 'direct' evita esconder histórico.
          : (c.kind ?? "direct") === "direct"
      );
    }

    // Contact-based filters (tags via OR logic, exact company match).
    if (selectedTagIds.length > 0 || selectedCompany !== null) {
      result = result.filter((c) =>
        matchesContactFilters(c, {
          tagIds: selectedTagIds,
          company: selectedCompany,
        })
      );
    }

    if (search.trim()) {
      const q = search.toLowerCase();
      result = result.filter((c) => {
        const name = c.contact?.name?.toLowerCase() ?? "";
        const phone = c.contact?.phone?.toLowerCase() ?? "";
        const lastMsg = c.last_message_text?.toLowerCase() ?? "";
        return name.includes(q) || phone.includes(q) || lastMsg.includes(q);
      });
    }

    // Aplica os pins desta sessão antes de ordenar, para o alfinete
    // recém-clicado já subir a conversa na mesma renderização.
    const withPins = result.map((c) =>
      pins.has(c.id) ? { ...c, pinned_at: pins.get(c.id) ?? null } : c
    );

    return sortConversations(withPins);
  }, [conversations, filter, now, search, selectedTagIds, selectedCompany, kindFilter, pins]);

  const toggleTag = useCallback((id: string) => {
    setSelectedTagIds((prev) =>
      prev.includes(id) ? prev.filter((t) => t !== id) : [...prev, id]
    );
  }, []);

  const clearContactFilters = useCallback(() => {
    setSelectedTagIds([]);
    setSelectedCompany(null);
  }, []);

  const hasContactFilters = selectedTagIds.length > 0 || selectedCompany !== null;

  const handleSearchChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setSearch(e.target.value);
    },
    []
  );

  const handleSelect = useCallback(
    (conv: Conversation) => {
      onSelect(conv);
    },
    [onSelect]
  );

  // Fixa/desafixa com atualização otimista.
  //
  // `pins` é um mapa à parte em vez de mutar a prop `conversations`: a lista
  // é do componente pai (que também a usa para outras telas), e escrever
  // nela aqui criaria duas fontes de verdade. O mapa guarda só o que mudou
  // nesta sessão; `sortConversations` recebe a visão combinada.
  const handleTogglePin = useCallback(
    async (conv: Conversation, pinned: boolean) => {
      const previous = pins.get(conv.id) ?? conv.pinned_at ?? null;
      const next = pinned ? new Date().toISOString() : null;

      setPins((prev) => {
        const copy = new Map(prev);
        copy.set(conv.id, next);
        return copy;
      });

      try {
        const res = await fetch(`/api/adapto/conversations/${conv.id}/pin`, {
          method: pinned ? "POST" : "DELETE",
        });
        if (!res.ok) throw new Error(String(res.status));
      } catch (err) {
        console.error("[conversation-list] pin failed:", err);
        setPins((prev) => {
          const copy = new Map(prev);
          copy.set(conv.id, previous);
          return copy;
        });
        toast.error(t("pinFailed"));
      }
    },
    [pins, t]
  );

  const activeFilter = FILTER_OPTIONS.find((o) => o.value === filter);
  const hasAnyContactFilterOption = tags.length > 0 || companies.length > 0;
  const activeContactFilterCount =
    selectedTagIds.length + (selectedCompany ? 1 : 0);
  const onlyTagsAvailable = tags.length > 0 && companies.length === 0;

  return (
    // w-full on mobile so the list occupies the whole viewport when it's
    // the single pane showing; fixed 320px on desktop where it shares the
    // row with the thread + contact sidebar.
    <div className="flex h-full w-full flex-col border-r border-border bg-card lg:w-80">
      {/* Search + Filters */}
      <TooltipProvider delay={300}>
        <div className="space-y-2 border-b border-border p-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={handleSearchChange}
              placeholder={t("searchPlaceholder")}
              className={cn(
                "border-border bg-muted pl-9 text-sm text-foreground placeholder-muted-foreground focus:border-primary/50",
                search && "pr-8"
              )}
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch("")}
                aria-label={t("clearSearch")}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-sm p-0.5 text-muted-foreground transition-colors hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {/* Tipo de conversa em abas segmentadas (Todos | Conversas | Grupos) */}
          <Tabs
            value={kindFilter}
            onValueChange={(value) => {
              if (value === "all" || value === "direct" || value === "groups") {
                setKindFilter(value);
              }
            }}
          >
            <TabsList
              aria-label={t("kindFilterLabel")}
              className="grid h-8 w-full grid-cols-3"
            >
              <Tooltip>
                <TooltipTrigger
                  render={<TabsTrigger value="all" className="text-xs" />}
                >
                  {t("kindAll")}
                </TooltipTrigger>
                <TooltipContent>{t("kindAllTooltip")}</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger
                  render={<TabsTrigger value="direct" className="text-xs" />}
                >
                  {t("kindDirect")}
                </TooltipTrigger>
                <TooltipContent>{t("kindDirectTooltip")}</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger
                  render={<TabsTrigger value="groups" className="text-xs" />}
                >
                  {t("kindGroups")}
                </TooltipTrigger>
                <TooltipContent>{t("kindGroupsTooltip")}</TooltipContent>
              </Tooltip>
            </TabsList>
          </Tabs>

          {/* Status (Select) + Filtros de contato: Tags / Empresa (Popover) */}
          <div className="flex items-center gap-1.5">
            <Select
              value={filter}
              onValueChange={(value) => {
                if (value) setFilter(value as InboxFilter);
              }}
            >
              <Tooltip>
                <TooltipTrigger
                  render={
                    <SelectTrigger
                      size="sm"
                      aria-label={t("statusFilterLabel")}
                      className={cn(
                        "min-w-0 flex-1 text-xs",
                        filter !== "all" && "border-primary/40 text-foreground"
                      )}
                    />
                  }
                >
                  <span className="flex min-w-0 items-center gap-1.5 truncate">
                    <ListFilter
                      className={cn(
                        "size-3.5 shrink-0",
                        filter !== "all"
                          ? "text-primary"
                          : "text-muted-foreground"
                      )}
                    />
                    <span className="shrink-0 text-muted-foreground">
                      {t("statusFilterLabel")}:
                    </span>
                    <SelectValue className="truncate font-medium">
                      {activeFilter?.label ?? t("filterAll")}
                    </SelectValue>
                  </span>
                </TooltipTrigger>
                <TooltipContent>{t("statusFilterTooltip")}</TooltipContent>
              </Tooltip>
              <SelectContent align="start" alignItemWithTrigger={false}>
                <SelectGroup>
                  <SelectLabel>{t("statusFilterLabel")}</SelectLabel>
                  {FILTER_OPTIONS.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>

            {hasAnyContactFilterOption && (
              <Popover>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <PopoverTrigger
                        render={
                          <Button
                            variant="outline"
                            size="sm"
                            aria-label={
                              onlyTagsAvailable ? t("tags") : t("filters")
                            }
                            className={cn(
                              "shrink-0 px-2 text-xs",
                              activeContactFilterCount > 0 &&
                                "border-primary/40 text-foreground"
                            )}
                          />
                        }
                      />
                    }
                  >
                    {onlyTagsAvailable ? (
                      <TagIcon
                        className={cn(
                          "size-3.5",
                          activeContactFilterCount > 0
                            ? "text-primary"
                            : "text-muted-foreground"
                        )}
                      />
                    ) : (
                      <SlidersHorizontal
                        className={cn(
                          "size-3.5",
                          activeContactFilterCount > 0
                            ? "text-primary"
                            : "text-muted-foreground"
                        )}
                      />
                    )}
                    <span>{onlyTagsAvailable ? t("tags") : t("filters")}</span>
                    {activeContactFilterCount > 0 && (
                      <Badge className="h-4 min-w-4 px-1 text-[10px] font-semibold">
                        {activeContactFilterCount}
                      </Badge>
                    )}
                  </TooltipTrigger>
                  <TooltipContent>
                    {onlyTagsAvailable ? t("tagsTooltip") : t("filtersTooltip")}
                  </TooltipContent>
                </Tooltip>

                <PopoverContent align="end" className="w-64 gap-0 p-0">
                  <div className="flex items-center justify-between border-b border-border px-3 py-2">
                    <span className="text-xs font-medium text-popover-foreground">
                      {onlyTagsAvailable ? t("tags") : t("filters")}
                    </span>
                    {hasContactFilters && (
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={clearContactFilters}
                        className="h-5 px-1.5 text-[11px] text-muted-foreground hover:text-foreground"
                      >
                        {t("clearAll")}
                      </Button>
                    )}
                  </div>

                  {tags.length > 0 && (
                    <div className="p-2">
                      {!onlyTagsAvailable && (
                        <div className="mb-1.5 flex items-center gap-1.5 px-1 text-[11px] font-medium text-muted-foreground">
                          <TagIcon className="size-3" />
                          <span>{t("tags")}</span>
                        </div>
                      )}
                      <div className="max-h-48 space-y-0.5 overflow-y-auto">
                        {tags.map((tag) => (
                          <label
                            key={tag.id}
                            className="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-sm text-popover-foreground hover:bg-muted/60"
                          >
                            <Checkbox
                              checked={selectedTagIds.includes(tag.id)}
                              onCheckedChange={() => toggleTag(tag.id)}
                              aria-label={tag.name}
                            />
                            <span
                              className="size-2 shrink-0 rounded-full"
                              style={{ backgroundColor: tag.color }}
                            />
                            <span className="truncate">{tag.name}</span>
                          </label>
                        ))}
                      </div>
                    </div>
                  )}

                  {tags.length > 0 && companies.length > 0 && <Separator />}

                  {companies.length > 0 && (
                    <div className="space-y-1.5 p-2.5">
                      <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                        <Building2 className="size-3" />
                        <span>{t("company")}</span>
                      </div>
                      <Select
                        value={selectedCompany ?? ALL_COMPANIES_VALUE}
                        onValueChange={(value) =>
                          setSelectedCompany(
                            !value || value === ALL_COMPANIES_VALUE
                              ? null
                              : value
                          )
                        }
                      >
                        <SelectTrigger
                          size="sm"
                          aria-label={t("company")}
                          className="w-full text-xs"
                        >
                          <SelectValue className="truncate">
                            {selectedCompany ?? t("allCompanies")}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent
                          align="start"
                          alignItemWithTrigger={false}
                        >
                          <SelectItem value={ALL_COMPANIES_VALUE}>
                            {t("allCompanies")}
                          </SelectItem>
                          {companies.map((co) => (
                            <SelectItem key={co} value={co}>
                              {co}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                </PopoverContent>
              </Popover>
            )}
          </div>

          {hasContactFilters && (
            <div className="flex flex-wrap items-center gap-1">
              {selectedTagIds.map((id) => {
                const tag = tagsById.get(id);
                const tagName = tag?.name ?? t("tags");
                return (
                  <Badge
                    key={id}
                    variant="secondary"
                    className="gap-1 pr-1 text-[11px] font-normal"
                  >
                    <span
                      className="size-1.5 shrink-0 rounded-full"
                      style={{
                        backgroundColor:
                          tag?.color ?? "var(--muted-foreground)",
                      }}
                    />
                    <span className="max-w-24 truncate">{tagName}</span>
                    <button
                      type="button"
                      onClick={() => toggleTag(id)}
                      aria-label={t("removeTagFilter", { name: tagName })}
                      className="rounded-full p-0.5 text-muted-foreground hover:bg-muted-foreground/20 hover:text-foreground"
                    >
                      <X className="size-2.5" />
                    </button>
                  </Badge>
                );
              })}
              {selectedCompany && (
                <Badge
                  variant="secondary"
                  className="gap-1 pr-1 text-[11px] font-normal"
                >
                  <Building2 className="size-2.5 shrink-0 text-muted-foreground" />
                  <span className="max-w-24 truncate">{selectedCompany}</span>
                  <button
                    type="button"
                    onClick={() => setSelectedCompany(null)}
                    aria-label={t("removeCompanyFilter")}
                    className="rounded-full p-0.5 text-muted-foreground hover:bg-muted-foreground/20 hover:text-foreground"
                  >
                    <X className="size-2.5" />
                  </button>
                </Badge>
              )}
              <Button
                variant="ghost"
                size="xs"
                onClick={clearContactFilters}
                className="h-5 px-1.5 text-[11px] text-muted-foreground hover:text-foreground"
              >
                {t("clearAll")}
              </Button>
            </div>
          )}
        </div>
      </TooltipProvider>

      {/* Conversation Items.
          `min-h-0` is load-bearing: a flex child defaults to
          min-height:auto, so without it this ScrollArea grows to fit
          every conversation instead of shrinking to the remaining
          space — the list then overflows and gets clipped by the
          parent's overflow-hidden with no scrollbar (issue #229). */}
      <ScrollArea className="min-h-0 flex-1">
        {loading ? (
          <div className="flex items-center justify-center py-12">
            <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          </div>
        ) : filtered.length === 0 ? (
          <div className="px-4 py-12 text-center">
            <p className="text-sm text-muted-foreground">{t("noConversations")}</p>
          </div>
        ) : (
          <div className="flex flex-col">
            {filtered.map((conv) => (
              <ConversationItem
                key={conv.id}
                conversation={conv}
                isActive={conv.id === activeConversationId}
                onSelect={handleSelect}
                onTogglePin={handleTogglePin}
                t={t}
              />
            ))}
          </div>
        )}
      </ScrollArea>
    </div>
  );
}

interface ConversationItemProps {
  conversation: Conversation;
  isActive: boolean;
  onSelect: (conversation: Conversation) => void;
  onTogglePin: (conversation: Conversation, pinned: boolean) => void;
  t: ReturnType<typeof useTranslations>;
}

function ConversationItem({
  conversation,
  isActive,
  onSelect,
  onTogglePin,
  t,
}: ConversationItemProps) {
  const contact = conversation.contact;
  const displayName = contact?.name || contact?.phone || t("unknown");
  const initials = displayName.charAt(0).toUpperCase();
  const pinned = isPinned(conversation);

  const handleClick = useCallback(() => {
    onSelect(conversation);
  }, [onSelect, conversation]);

  const handlePinClick = useCallback(
    (event: React.MouseEvent) => {
      // O item inteiro é um botão que abre a conversa; sem isto o clique no
      // alfinete também navegaria.
      event.stopPropagation();
      onTogglePin(conversation, !pinned);
    },
    [onTogglePin, conversation, pinned]
  );

  const timeAgo = conversation.last_message_at
    ? formatDistanceToNow(new Date(conversation.last_message_at), {
        addSuffix: false,
      })
    : "";

  return (
    <button
      onClick={handleClick}
      className={cn(
        "group flex w-full items-start gap-3 px-3 py-3 text-left transition-colors hover:bg-muted/50",
        isActive && "border-l-2 border-primary bg-muted/70"
      )}
    >
      {/* Avatar. O alfinete aparece sobreposto quando fixada; o botão de
          fixar/desafixar é um alvo próprio para não roubar o clique de
          abrir a conversa. */}
      <div className="relative shrink-0">
        <div className="flex h-10 w-10 items-center justify-center rounded-full bg-muted text-sm font-medium text-foreground">
          {contact?.avatar_url ? (
            <img
              src={contact.avatar_url}
              alt={displayName}
              className="h-10 w-10 rounded-full object-cover"
            />
          ) : (
            initials
          )}
        </div>
        <span
          role="button"
          tabIndex={0}
          onClick={handlePinClick}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              handlePinClick(e as unknown as React.MouseEvent);
            }
          }}
          title={pinned ? t("unpin") : t("pin")}
          aria-label={pinned ? t("unpin") : t("pin")}
          aria-pressed={pinned}
          className={cn(
            "absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full border border-border transition-opacity",
            pinned
              ? "bg-primary text-primary-foreground opacity-100"
              : "bg-card text-muted-foreground opacity-0 group-hover:opacity-100 focus:opacity-100"
          )}
        >
          <Pin className="h-2.5 w-2.5" fill={pinned ? "currentColor" : "none"} />
        </span>
      </div>

      {/* Content */}
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-sm font-medium text-foreground">
            {displayName}
          </span>
          <span className="shrink-0 text-[10px] text-muted-foreground">{timeAgo}</span>
        </div>
        <div className="mt-0.5 flex items-center justify-between gap-2">
          <p className="truncate text-xs text-muted-foreground">
            {conversation.last_message_text || t("noMessagesYet")}
          </p>
          <div className="flex shrink-0 items-center gap-1.5">
            {conversation.unread_count > 0 && (
              <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
                {conversation.unread_count}
              </span>
            )}
            {shouldShowStatusDot(conversation.status) && (
              <span
                className={cn(
                  "h-2 w-2 rounded-full",
                  STATUS_COLORS[conversation.status]
                )}
                title={t(statusLabelKey(conversation.status))}
                aria-label={t(statusLabelKey(conversation.status))}
                role="img"
              />
            )}
          </div>
        </div>
      </div>
    </button>
  );
}
