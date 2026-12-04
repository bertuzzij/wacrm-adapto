'use client';

// ============================================================
// Botão para exportar contatos em CSV na tela /contacts.
//
// Respeita os filtros ativos (busca, tags e tipo de nome) e pagina
// todas as páginas no Supabase para não ficar limitado aos 25 itens
// visíveis nem ao teto padrão de 1000 linhas do PostgREST.
// ============================================================

import { useState } from 'react';
import { Download, Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { createClient } from '@/lib/supabase/client';
import { fetchAllInChunks, fetchAllPages } from '@/lib/supabase/paged-query';
import {
  contactSearchFilter,
  contactSearchPattern,
} from '@/lib/contacts/search-filter';
import { Button } from '@/components/ui/button';
import type { Contact, Tag } from '@/types';
import type { ContactNameFilter } from '@/adapto/contacts/name-filter';
import {
  buildContactsCsv,
  buildExportFilename,
  downloadCsvFile,
  type ExportableContact,
} from '@/adapto/contacts/contacts-csv';

interface ExportContactsButtonProps {
  search: string;
  selectedTagIds: string[];
  nameFilter: ContactNameFilter;
  tagsMap: Record<string, Tag>;
  totalCount: number;
  disabled?: boolean;
}

type ContactExportRow = Pick<
  Contact,
  'id' | 'phone' | 'name' | 'email' | 'company'
>;

export function ExportContactsButton({
  search,
  selectedTagIds,
  nameFilter,
  tagsMap,
  totalCount,
  disabled = false,
}: ExportContactsButtonProps) {
  const t = useTranslations('Contacts.page');
  const [exporting, setExporting] = useState(false);

  async function handleExport() {
    if (exporting) return;
    setExporting(true);

    try {
      const supabase = createClient();
      const term = search.trim();
      let contactRows: ContactExportRow[];

      if (nameFilter !== 'all') {
        const rpcRows = await fetchAllPages<{
          contact: Contact;
          total_count: number;
        }>((from, to) =>
          supabase.rpc('filter_contacts_adapto', {
            p_name_kind: nameFilter,
            p_tag_ids: selectedTagIds.length > 0 ? selectedTagIds : null,
            p_search: contactSearchPattern(term),
            p_limit: to - from + 1,
            p_offset: from,
          }),
        );
        contactRows = rpcRows.map((r) => r.contact);
      } else if (selectedTagIds.length > 0) {
        const rpcRows = await fetchAllPages<{
          contact: Contact;
          total_count: number;
        }>((from, to) =>
          supabase.rpc('filter_contacts_by_tags', {
            p_tag_ids: selectedTagIds,
            p_search: contactSearchPattern(term),
            p_limit: to - from + 1,
            p_offset: from,
          }),
        );
        contactRows = rpcRows.map((r) => r.contact);
      } else {
        const searchFilter = contactSearchFilter(term, { includeEmail: true });
        contactRows = await fetchAllPages<ContactExportRow>((from, to) => {
          let query = supabase
            .from('contacts')
            .select('id, phone, name, email, company')
            .order('created_at', { ascending: false })
            .order('id')
            .range(from, to);

          if (searchFilter) query = query.or(searchFilter);
          return query;
        });
      }

      if (contactRows.length === 0) {
        toast.info(t('toastExportEmpty'));
        return;
      }

      const contactIds = contactRows.map((c) => c.id);
      const contactTags = await fetchAllInChunks<
        { contact_id: string; tag_id: string },
        string
      >(contactIds, (ids, from, to) =>
        supabase
          .from('contact_tags')
          .select('contact_id, tag_id')
          .in('contact_id', ids)
          .range(from, to),
      );

      const tagsByContact = new Map<string, string[]>();
      for (const ct of contactTags) {
        const tag = tagsMap[ct.tag_id];
        if (!tag?.name) continue;
        const list = tagsByContact.get(ct.contact_id) ?? [];
        list.push(tag.name);
        tagsByContact.set(ct.contact_id, list);
      }

      const exportable: ExportableContact[] = contactRows.map((c) => ({
        phone: c.phone,
        name: c.name,
        email: c.email,
        company: c.company,
        tags: (tagsByContact.get(c.id) ?? []).sort((a, b) =>
          a.localeCompare(b),
        ),
      }));

      const csv = buildContactsCsv(exportable);
      downloadCsvFile(buildExportFilename(), csv);
      toast.success(t('toastExported', { count: exportable.length }));
    } catch (err) {
      console.error('[contacts export] failed:', err);
      toast.error(t('toastExportFailed'));
    } finally {
      setExporting(false);
    }
  }

  return (
    <Button
      type="button"
      variant="outline"
      disabled={disabled || exporting || totalCount === 0}
      onClick={() => void handleExport()}
      className="border-border text-muted-foreground hover:bg-muted"
    >
      {exporting ? (
        <Loader2 className="size-4 animate-spin" />
      ) : (
        <Download className="size-4" />
      )}
      {exporting ? t('exportingBtn') : t('exportBtn')}
    </Button>
  );
}
