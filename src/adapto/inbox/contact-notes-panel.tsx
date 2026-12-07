'use client';

import { useCallback, useState } from 'react';
import { format } from 'date-fns';
import {
  Check,
  Loader2,
  Pencil,
  Plus,
  StickyNote,
  Trash2,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import { useCan } from '@/hooks/use-can';
import { Button } from '@/components/ui/button';
import type { Contact, ContactNote } from '@/types';

interface ContactNotesPanelProps {
  contact: Contact;
  notes: ContactNote[];
  onNotesChange: React.Dispatch<React.SetStateAction<ContactNote[]>>;
}

export function ContactNotesPanel({
  contact,
  notes,
  onNotesChange,
}: ContactNotesPanelProps) {
  const tSidebar = useTranslations('Inbox.sidebar');
  const { accountId } = useAuth();
  const canEdit = useCan('send-messages');

  const [newNote, setNewNote] = useState('');
  const [addingNote, setAddingNote] = useState(false);

  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const handleAddNote = useCallback(async () => {
    if (!canEdit || !newNote.trim() || !accountId) return;
    setAddingNote(true);

    try {
      const supabase = createClient();
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const user = session?.user;

      const { data, error } = await supabase
        .from('contact_notes')
        .insert({
          contact_id: contact.id,
          account_id: accountId,
          user_id: user?.id,
          note_text: newNote.trim(),
        })
        .select()
        .single();

      if (error || !data) {
        toast.error(tSidebar('noteActions.addFailed'));
        return;
      }

      onNotesChange((prev) => [data as ContactNote, ...prev]);
      setNewNote('');
    } finally {
      setAddingNote(false);
    }
  }, [canEdit, newNote, accountId, contact.id, onNotesChange, tSidebar]);

  const startEdit = useCallback((note: ContactNote) => {
    setConfirmDeleteId(null);
    setEditingNoteId(note.id);
    setEditingText(note.note_text);
  }, []);

  const cancelEdit = useCallback(() => {
    setEditingNoteId(null);
    setEditingText('');
  }, []);

  const handleSaveEdit = useCallback(
    async (noteId: string) => {
      const trimmed = editingText.trim();
      if (!canEdit || !trimmed || savingEdit) return;
      setSavingEdit(true);

      try {
        const supabase = createClient();
        const { error } = await supabase
          .from('contact_notes')
          .update({ note_text: trimmed })
          .eq('id', noteId);

        if (error) {
          toast.error(tSidebar('noteActions.updateFailed'));
          return;
        }

        onNotesChange((prev) =>
          prev.map((n) =>
            n.id === noteId ? { ...n, note_text: trimmed } : n,
          ),
        );
        setEditingNoteId(null);
        setEditingText('');
        toast.success(tSidebar('noteActions.updated'));
      } finally {
        setSavingEdit(false);
      }
    },
    [canEdit, editingText, savingEdit, onNotesChange, tSidebar],
  );

  const handleDeleteNote = useCallback(
    async (noteId: string) => {
      if (!canEdit || deletingId) return;
      setDeletingId(noteId);

      try {
        const supabase = createClient();
        const { error } = await supabase
          .from('contact_notes')
          .delete()
          .eq('id', noteId);

        if (error) {
          toast.error(tSidebar('noteActions.deleteFailed'));
          return;
        }

        onNotesChange((prev) => prev.filter((n) => n.id !== noteId));
        setConfirmDeleteId(null);
        if (editingNoteId === noteId) {
          setEditingNoteId(null);
          setEditingText('');
        }
        toast.success(tSidebar('noteActions.deleted'));
      } finally {
        setDeletingId(null);
      }
    },
    [canEdit, deletingId, editingNoteId, onNotesChange, tSidebar],
  );

  return (
    <div className="min-w-0">
      <div className="flex items-center gap-2 px-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
        <StickyNote className="h-3 w-3" />
        {tSidebar('notes')}
      </div>

      <div className="mt-2">
        {canEdit ? (
          <div className="flex gap-2">
            <textarea
              value={newNote}
              onChange={(e) => setNewNote(e.target.value)}
              placeholder={tSidebar('addNotePlaceholder')}
              rows={2}
              className="min-w-0 flex-1 resize-none rounded-lg border border-border bg-muted px-3 py-2 text-xs text-foreground placeholder-muted-foreground outline-none focus:border-primary/50"
            />
            <Button
              size="sm"
              className="h-auto shrink-0 bg-primary px-2 hover:bg-primary/90"
              onClick={() => void handleAddNote()}
              disabled={!newNote.trim() || addingNote}
            >
              {addingNote ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Plus className="h-3 w-3" />
              )}
            </Button>
          </div>
        ) : null}

        <div className="mt-2 space-y-2">
          {notes.map((note) => {
            const isEditing = editingNoteId === note.id;
            const isConfirmingDelete = confirmDeleteId === note.id;
            const isDeleting = deletingId === note.id;

            return (
              <div
                key={note.id}
                className="group min-w-0 rounded-lg bg-muted px-3 py-2"
              >
                {isEditing ? (
                  <div className="space-y-1.5">
                    <textarea
                      value={editingText}
                      onChange={(e) => setEditingText(e.target.value)}
                      rows={4}
                      autoFocus
                      className="w-full resize-y rounded-md border border-border bg-background px-2 py-1.5 text-xs text-foreground outline-none focus:border-primary/50"
                    />
                    <div className="flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={cancelEdit}
                        disabled={savingEdit}
                        className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-background hover:text-foreground disabled:opacity-50"
                      >
                        <X className="h-3 w-3" />
                        {tSidebar('noteActions.cancel')}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleSaveEdit(note.id)}
                        disabled={!editingText.trim() || savingEdit}
                        className="inline-flex items-center gap-1 rounded bg-primary px-2 py-1 text-[11px] font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
                      >
                        {savingEdit ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Check className="h-3 w-3" />
                        )}
                        {tSidebar('noteActions.save')}
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <p className="whitespace-pre-wrap break-words text-xs text-muted-foreground">
                      {note.note_text}
                    </p>
                    <div className="mt-1.5 flex items-center justify-between gap-2">
                      <p className="text-[10px] text-muted-foreground">
                        {format(new Date(note.created_at), 'MMM d, yyyy HH:mm')}
                      </p>

                      {canEdit ? (
                        isConfirmingDelete ? (
                          <div className="flex items-center gap-1 text-[10px]">
                            <span className="text-destructive">
                              {tSidebar('noteActions.confirmDelete')}
                            </span>
                            <button
                              type="button"
                              onClick={() => void handleDeleteNote(note.id)}
                              disabled={isDeleting}
                              className="rounded bg-destructive px-1.5 py-0.5 font-medium text-destructive-foreground hover:bg-destructive/90 disabled:opacity-50"
                            >
                              {isDeleting ? (
                                <Loader2 className="h-2.5 w-2.5 animate-spin" />
                              ) : (
                                tSidebar('noteActions.yes')
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              disabled={isDeleting}
                              className="rounded px-1.5 py-0.5 font-medium text-muted-foreground hover:bg-background hover:text-foreground"
                            >
                              {tSidebar('noteActions.no')}
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-0.5 opacity-80 transition-opacity group-hover:opacity-100">
                            <button
                              type="button"
                              onClick={() => startEdit(note)}
                              title={tSidebar('noteActions.edit')}
                              aria-label={tSidebar('noteActions.edit')}
                              className="rounded p-1 text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
                            >
                              <Pencil className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingNoteId(null);
                                setConfirmDeleteId(note.id);
                              }}
                              title={tSidebar('noteActions.delete')}
                              aria-label={tSidebar('noteActions.delete')}
                              className="rounded p-1 text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        )
                      ) : null}
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
