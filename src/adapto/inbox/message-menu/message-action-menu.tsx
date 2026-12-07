'use client';

import {
  ChevronDown,
  Copy,
  CornerUpLeft,
  Forward,
  ListChecks,
  Loader2,
  Pencil,
  Trash2,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  hasAnyMessageAction,
  type MessageActionCapabilities,
} from './rules';

// Os mesmos 6 emojis rápidos do WhatsApp.
const QUICK_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];

export interface MessageActionMenuProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  isAgent: boolean;
  capabilities: MessageActionCapabilities;
  deleting: boolean;
  onReact: (emoji: string) => void;
  onReply: () => void;
  onCopy: () => void;
  onForward: () => void;
  onCreateTask?: () => void;
  onEdit: () => void;
  onDelete: () => void;
}

/**
 * Botão + menu de ações de mensagem compatível com desktop e mobile.
 *
 * - Mobile: botão sempre visível com opacidade sutil e alvo de toque confortável
 *   (32x32 px), dispensando long-press que falha no iOS Safari.
 * - Desktop: aparece no hover/foco da bolha (ou enquanto o menu estiver aberto).
 * - Menu: barra de reações rápidas no topo + itens com ícone e rótulo legível.
 */
export function MessageActionMenu({
  open,
  onOpenChange,
  isAgent,
  capabilities,
  deleting,
  onReact,
  onReply,
  onCopy,
  onForward,
  onCreateTask,
  onEdit,
  onDelete,
}: MessageActionMenuProps) {
  const t = useTranslations('Inbox.actions');

  if (!hasAnyMessageAction(capabilities)) {
    return null;
  }

  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger
        type="button"
        aria-label={t('openMenu')}
        title={t('openMenu')}
        data-open={open ? 'true' : undefined}
        className={cn(
          'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-border/60 bg-popover/90 text-muted-foreground shadow-xs backdrop-blur-xs transition-opacity',
          'hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          // Mobile: sempre visível de forma discreta; Desktop (sm+): revela no hover/foco ou quando aberto.
          'opacity-75 active:opacity-100 sm:h-7 sm:w-7 sm:opacity-0 sm:group-hover/actions:opacity-100 sm:group-focus-within/actions:opacity-100',
          'data-[open=true]:opacity-100',
        )}
      >
        <ChevronDown className="h-4 w-4" />
      </DropdownMenuTrigger>

      <DropdownMenuContent
        align={isAgent ? 'end' : 'start'}
        sideOffset={6}
        className="w-56 border-border bg-popover p-1.5"
      >
        {capabilities.canReact && (
          <>
            <div
              className="flex items-center justify-between gap-0.5 px-1 py-1"
              role="group"
              aria-label={t('react')}
            >
              {QUICK_EMOJIS.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  onClick={() => {
                    onReact(emoji);
                    onOpenChange(false);
                  }}
                  aria-label={t('reactWith', { emoji })}
                  className="flex h-8 w-8 items-center justify-center rounded-full text-lg leading-none transition-transform hover:scale-125 hover:bg-muted active:scale-110"
                >
                  {emoji}
                </button>
              ))}
            </div>
            <DropdownMenuSeparator />
          </>
        )}

        {capabilities.canReply && (
          <DropdownMenuItem
            onClick={() => {
              onReply();
              onOpenChange(false);
            }}
            className="cursor-pointer py-2 sm:py-1.5"
          >
            <CornerUpLeft className="h-4 w-4" />
            <span>{t('reply')}</span>
          </DropdownMenuItem>
        )}

        {capabilities.canCopy && (
          <DropdownMenuItem
            onClick={() => {
              onCopy();
              onOpenChange(false);
            }}
            className="cursor-pointer py-2 sm:py-1.5"
          >
            <Copy className="h-4 w-4" />
            <span>{t('copyText')}</span>
          </DropdownMenuItem>
        )}

        {capabilities.canForward && (
          <DropdownMenuItem
            onClick={() => {
              onForward();
              onOpenChange(false);
            }}
            className="cursor-pointer py-2 sm:py-1.5"
          >
            <Forward className="h-4 w-4" />
            <span>{t('forward')}</span>
          </DropdownMenuItem>
        )}

        {capabilities.canCreateTask && onCreateTask && (
          <DropdownMenuItem
            onClick={() => {
              onCreateTask();
              onOpenChange(false);
            }}
            className="cursor-pointer py-2 sm:py-1.5"
          >
            <ListChecks className="h-4 w-4" />
            <span>{t('createTask')}</span>
          </DropdownMenuItem>
        )}

        {capabilities.canEdit && (
          <DropdownMenuItem
            onClick={() => {
              onEdit();
              onOpenChange(false);
            }}
            className="cursor-pointer py-2 sm:py-1.5"
          >
            <Pencil className="h-4 w-4" />
            <span>{t('edit')}</span>
          </DropdownMenuItem>
        )}

        {capabilities.canDelete && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              disabled={deleting}
              onClick={() => {
                onDelete();
              }}
              className="cursor-pointer py-2 sm:py-1.5"
            >
              {deleting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Trash2 className="h-4 w-4" />
              )}
              <span>{t('delete')}</span>
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
