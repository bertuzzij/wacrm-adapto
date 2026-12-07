'use client';

import { useEffect, useState } from 'react';
import { Loader2, Search, UserCheck, UserPlus } from 'lucide-react';
import { toast } from 'sonner';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { LinkedContactSummary } from '@/adapto/channels/types';

export interface LinkContactTarget {
  externalUserId: string;
  username: string | null;
  displayName: string | null;
  avatarUrl?: string | null;
  conversationId?: string | null;
  commentId?: string | null;
}

interface LinkContactDialogProps {
  target: LinkContactTarget | null;
  onClose: () => void;
  onLinked: (contact: LinkedContactSummary) => void;
}

export function LinkContactDialog({
  target,
  onClose,
  onLinked,
}: LinkContactDialogProps) {
  const { accountId } = useAuth();
  const [search, setSearch] = useState('');
  const [contacts, setContacts] = useState<LinkedContactSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!target || !accountId) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const supabase = createClient();
        let query = supabase
          .from('contacts')
          .select('id, name, phone, email, company, avatar_url')
          .eq('account_id', accountId)
          .order('updated_at', { ascending: false })
          .limit(20);

        const term = search.trim();
        if (term) {
          query = query.or(
            `name.ilike.%${term}%,phone.ilike.%${term}%,email.ilike.%${term}%`,
          );
        }

        const { data } = await query;
        if (!cancelled) {
          setContacts((data as LinkedContactSummary[]) ?? []);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 200);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [target, accountId, search]);

  const submitLink = async (opts: {
    contactId?: string;
    createNew?: boolean;
  }) => {
    if (!target) return;
    setSubmitting(true);
    try {
      const res = await fetch('/api/adapto/instagram/link-contact', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          externalUserId: target.externalUserId,
          username: target.username,
          displayName: target.displayName,
          avatarUrl: target.avatarUrl ?? null,
          conversationId: target.conversationId ?? null,
          commentId: target.commentId ?? null,
          ...opts,
        }),
      });
      const data = (await res.json()) as {
        contact?: LinkedContactSummary;
        error?: string;
      };
      if (!res.ok || !data.contact) {
        throw new Error(data.error || 'Falha ao vincular contato.');
      }
      toast.success(
        opts.createNew
          ? 'Contato criado no CRM e vinculado ao Instagram.'
          : 'Perfil do Instagram vinculado ao contato do CRM.',
      );
      onLinked(data.contact);
      onClose();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Erro ao vincular contato.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const label =
    target?.displayName ||
    (target?.username ? `@${target.username}` : 'Perfil do Instagram');

  return (
    <Dialog open={Boolean(target)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[min(85dvh,640px)] flex-col gap-4 overflow-hidden sm:max-w-lg">
        <DialogHeader className="shrink-0">
          <DialogTitle className="truncate">Vincular {label} ao CRM</DialogTitle>
          <DialogDescription>
            Associe este perfil a um contato já existente (como um lead do
            WhatsApp) ou crie um novo cadastro em Contatos.
          </DialogDescription>
        </DialogHeader>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
          <Button
            type="button"
            variant="outline"
            className="w-full shrink-0 justify-start gap-2"
            disabled={submitting}
            onClick={() => void submitLink({ createNew: true })}
          >
            {submitting ? (
              <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
            ) : (
              <UserPlus className="h-4 w-4 shrink-0 text-primary" />
            )}
            <span className="truncate">Criar novo contato para {label}</span>
          </Button>

          <div className="relative shrink-0">
            <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar contato existente por nome, telefone ou e-mail…"
              className="pl-9"
            />
          </div>

          <div className="min-h-0 flex-1 divide-y divide-border overflow-y-auto rounded-lg border border-border">
            {loading ? (
              <div className="flex items-center justify-center py-6 text-xs text-muted-foreground">
                <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
                Buscando contatos…
              </div>
            ) : contacts.length === 0 ? (
              <div className="py-6 text-center text-xs text-muted-foreground">
                Nenhum contato encontrado.
              </div>
            ) : (
              contacts.map((contact) => (
                <button
                  key={contact.id}
                  type="button"
                  disabled={submitting}
                  onClick={() => void submitLink({ contactId: contact.id })}
                  className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left text-sm transition-colors hover:bg-muted/60 disabled:opacity-50"
                >
                  <div className="min-w-0">
                    <p className="truncate font-medium text-foreground">
                      {contact.name || contact.phone || 'Sem nome'}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      {[contact.phone, contact.email, contact.company]
                        .filter(Boolean)
                        .join(' · ') || 'Sem telefone'}
                    </p>
                  </div>
                  <UserCheck className="h-4 w-4 shrink-0 text-muted-foreground" />
                </button>
              ))
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
