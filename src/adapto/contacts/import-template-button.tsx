'use client';

// ============================================================
// Botão para baixar um modelo CSV pronto no modal de importação
// de contatos.
// ============================================================

import { Download } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import {
  buildImportTemplateCsv,
  downloadCsvFile,
} from '@/adapto/contacts/contacts-csv';

export function ImportTemplateButton() {
  const t = useTranslations('Contacts.importModal');

  function handleDownload() {
    downloadCsvFile(t('templateFilename'), buildImportTemplateCsv());
  }

  return (
    <div className="flex items-center">
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={handleDownload}
        className="border-border text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <Download className="size-3.5" />
        {t('downloadTemplateBtn')}
      </Button>
    </div>
  );
}
