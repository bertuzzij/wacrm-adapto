"use client";

import { useState, useEffect, useCallback } from "react";
import { createClient } from "@/lib/supabase/client";
import { useEntitlements } from "@/adapto/entitlements/context";
import type { Contact, Conversation, Deal, ContactNote, Tag } from "@/types";
import {
  Phone,
  Mail,
  Copy,
  Check,
  Tag as TagIcon,
  Trash2,
  Loader2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { useTranslations } from "next-intl";
import { contactHandle } from "@/lib/whatsapp/wa-identity";
import { InboxDealPanel } from "@/adapto/pipeline-intake/inbox-deal-panel";
import { ContactAgendaPanel } from "@/adapto/agenda/components/contact-agenda-panel";
import { ContactTasksPanel } from "@/adapto/tasks/components/contact-tasks-panel";
import { ConversationSummaryPanel } from "@/adapto/inbox/conversation-summary/conversation-summary-panel";
import { ContactNotesPanel } from "@/adapto/inbox/contact-notes-panel";
import { ContactSidebarTabs } from "@/adapto/lead-fields/components/sidebar-tabs";
import { LeadFieldsPanel } from "@/adapto/lead-fields/components/lead-fields-panel";
import { FlowAnswersPanel } from "@/adapto/lead-fields/components/flow-answers-panel";
import { useLeadFieldsCatalog } from "@/adapto/lead-fields/use-lead-fields-catalog";

interface ContactSidebarProps {
  contact: Contact | null;
  /** Conversa ativa na Inbox — habilita o painel de Resumo IA. */
  conversation?: Conversation | null;
  /** Quando presente, mostra o botão de excluir a conversa. */
  onDeleteConversation?: () => void;
  /** Desabilita o botão enquanto a exclusão está em andamento. */
  deleting?: boolean;
}

export function ContactSidebar({
  contact,
  conversation,
  onDeleteConversation,
  deleting,
}: ContactSidebarProps) {
  const tSidebar = useTranslations("Inbox.sidebar");
  const tThread = useTranslations("Inbox.messageThread");

  const { hasModule } = useEntitlements();
  const pipelinesEnabled = hasModule("pipelines");
  const aiAgentsEnabled = hasModule("ai_agents");
  // Sem o módulo de Fluxos, nenhuma resposta pode existir — a aba seria
  // sempre vazia, e a rota de leitura devolveria 403.
  const flowsEnabled = hasModule("flows");
  const leadFieldsCatalog = useLeadFieldsCatalog();
  const [copied, setCopied] = useState(false);
  const [deals, setDeals] = useState<Deal[]>([]);
  const [notes, setNotes] = useState<ContactNote[]>([]);
  const [tags, setTags] = useState<(Tag & { contact_tag_id: string })[]>([]);

  const fetchContactData = useCallback(async () => {
    if (!contact) return;

    const supabase = createClient();

    // Fetch deals, notes, and tags in parallel
    const [dealsRes, notesRes, tagsRes] = await Promise.all([
      pipelinesEnabled
        ? supabase
            .from("deals")
            .select(
              "*, stage:pipeline_stages(*), products:deal_products(id, product_id, product_name, quantity, unit_price)",
            )
            .eq("contact_id", contact.id)
            .is("archived_at", null)
            .order("created_at", { ascending: false })
        : Promise.resolve({ data: [] as Deal[] }),
      supabase
        .from("contact_notes")
        .select("*")
        .eq("contact_id", contact.id)
        .order("created_at", { ascending: false }),
      supabase
        .from("contact_tags")
        .select("id, tag_id, tags(*)")
        .eq("contact_id", contact.id),
    ]);

    if (dealsRes.data) setDeals(dealsRes.data);
    if (notesRes.data) setNotes(notesRes.data);
    if (tagsRes.data) {
      const mapped = tagsRes.data
        .filter((ct: Record<string, unknown>) => ct.tags)
        .map((ct: Record<string, unknown>) => ({
          ...(ct.tags as Tag),
          contact_tag_id: ct.id as string,
        }));
      setTags(mapped);
    }
  }, [contact, pipelinesEnabled]);

  // Load on contact change. setContactData/setTags run inside async
  // Supabase callbacks, not synchronously in the effect body.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchContactData();
  }, [fetchContactData]);

  const handleCopyPhone = useCallback(async () => {
    // Copies whatever the row displays — a BSUID-only contact has no
    // phone number to copy, but its @username still identifies them.
    const handle = contact ? contactHandle(contact) : '';
    if (!handle) return;
    await navigator.clipboard.writeText(handle);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
    // Dep is the whole `contact` object (not `contact?.phone`) so the
    // React Compiler's inference agrees with the manual dep list —
    // fixes the `preserve-manual-memoization` lint error.
  }, [contact]);

  if (!contact) {
    return (
      <div className="flex h-full min-h-0 w-72 shrink-0 items-center justify-center border-l border-border bg-card xl:w-80">
        <p className="text-sm text-muted-foreground">{tThread("selectConversation")}</p>
      </div>
    );
  }

  const displayName = contact.name || contactHandle(contact);
  const initials = displayName.charAt(0).toUpperCase();

  // Casca de abas: quando a conta não tem catálogo de campos, a
  // `ContactSidebarTabs` devolve só `contactTab` e a barra continua
  // exatamente como era (sem abas, sem altura a mais).
  return (
    <div className="flex h-full min-h-0 w-72 shrink-0 flex-col overflow-hidden border-l border-border bg-card xl:w-80">
      {/* Abas "Contato" / "Dados do lead". A casca vive em
          `src/adapto/lead-fields/` para que este arquivo do upstream
          ganhe só um import e um wrapper. */}
      <ContactSidebarTabs
        showContactTabLabel={leadFieldsCatalog.loading || leadFieldsCatalog.total > 0}
        leadBadge={leadFieldsCatalog.total > 0 ? String(leadFieldsCatalog.total) : null}
        leadTab={
          leadFieldsCatalog.total > 0 ? (
            <LeadFieldsPanel contactId={contact.id} contactName={displayName} />
          ) : null
        }
        answersTab={
          flowsEnabled ? <FlowAnswersPanel contactId={contact.id} /> : null
        }
        answersBadge={null}
        contactTab={
          <div className="min-w-0 p-4">
          {/* Contact Info */}
          <div className="flex flex-col items-center text-center">
            <div className="flex h-16 w-16 items-center justify-center rounded-full bg-muted text-lg font-semibold text-foreground">
              {contact.avatar_url ? (
                <img
                  src={contact.avatar_url}
                  alt={displayName}
                  className="h-16 w-16 rounded-full object-cover"
                />
              ) : (
                initials
              )}
            </div>
            <h3 className="mt-3 text-sm font-semibold text-foreground">
              {displayName}
            </h3>
            {contact.company && (
              <p className="text-xs text-muted-foreground">{contact.company}</p>
            )}
          </div>

          {/* Phone */}
          <div className="mt-4 space-y-2">
            <button
              onClick={handleCopyPhone}
              className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-muted-foreground transition-colors hover:bg-muted"
            >
              <Phone className="h-4 w-4 text-muted-foreground" />
              <span className="flex-1 text-left">
                {contactHandle(contact)}
              </span>
              {copied ? (
                <Check className="h-3 w-3 text-primary" />
              ) : (
                <Copy className="h-3 w-3 text-muted-foreground" />
              )}
            </button>

            {contact.email && (
              <div className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-muted-foreground">
                <Mail className="h-4 w-4 text-muted-foreground" />
                <span className="truncate">{contact.email}</span>
              </div>
            )}
          </div>

          {/* Divider */}
          <div className="my-4 border-t border-border" />

          {/* Tags */}
          <div>
            <div className="flex items-center gap-2 px-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
              <TagIcon className="h-3 w-3" />
              {tSidebar("tags")}
            </div>
            <div className="mt-2 flex flex-wrap gap-1">
              {tags.length === 0 ? (
                <p className="px-1 text-xs text-muted-foreground">{tSidebar("noTags")}</p>
              ) : (
                tags.map((tag) => (
                  <span
                    key={tag.contact_tag_id}
                    className="rounded-full px-2 py-0.5 text-[10px] font-medium"
                    style={{
                      backgroundColor: `${tag.color}20`,
                      color: tag.color,
                    }}
                  >
                    {tag.name}
                  </span>
                ))
              )}
            </div>
          </div>

          {aiAgentsEnabled && conversation ? (
            <>
              {/* Divider */}
              <div className="my-4 border-t border-border" />

              {/* Resumo IA da conversa */}
              <ConversationSummaryPanel
                contact={contact}
                conversation={conversation}
                onNoteSaved={fetchContactData}
              />
            </>
          ) : null}

          {pipelinesEnabled ? (
            <>
              {/* Divider */}
              <div className="my-4 border-t border-border" />

              {/* Active Deals */}
              <InboxDealPanel
                contact={contact}
                deals={deals}
                onDealsChanged={fetchContactData}
              />
            </>
          ) : null}

          {/* Divider */}
          <div className="my-4 border-t border-border" />

          {/* Agenda do contato */}
          <ContactAgendaPanel contact={contact} />

          {/* Divider */}
          <div className="my-4 border-t border-border" />

          {/* Tarefas do contato */}
          <ContactTasksPanel
            contact={contact}
            conversationId={conversation?.id}
          />

          {/* Divider */}
          <div className="my-4 border-t border-border" />

          {/* Notes */}
          <ContactNotesPanel
            contact={contact}
            notes={notes}
            onNotesChange={setNotes}
          />

          {/* Excluir conversa.
              Fica no rodapé da sidebar, longe do fluxo normal de leitura,
              porque é irreversível: apaga a conversa, as mensagens, as
              reações e as notificações ligadas a ela. O negócio vinculado
              NÃO é apagado — só perde o vínculo — para não destruir
              histórico comercial por causa de uma limpeza de inbox. */}
          {onDeleteConversation ? (
            <div className="mt-6 border-t border-border pt-4">
              <Button
                variant="outline"
                size="sm"
                className="w-full text-destructive hover:bg-destructive/10 hover:text-destructive"
                onClick={onDeleteConversation}
                disabled={deleting}
              >
                {deleting ? (
                  <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 className="mr-2 h-3.5 w-3.5" />
                )}
                {tSidebar("deleteConversation")}
              </Button>
              <p className="mt-1.5 text-center text-[10px] text-muted-foreground">
                {tSidebar("deleteConversationHint")}
              </p>
            </div>
          ) : null}
          </div>
        }
      />
    </div>
  );
}
