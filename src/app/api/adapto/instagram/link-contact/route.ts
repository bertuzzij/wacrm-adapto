import { NextResponse, type NextRequest } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';

/**
 * Vincula um participante de DM ou autor de comentário do Instagram a um
 * contato existente do CRM (`contactId`) OU cria um novo contato no CRM
 * (`createNew: true`, com `phone: ''`) e registra em `adapto_contact_identities`.
 *
 * Não altera nenhuma conversa de WhatsApp.
 */
export async function POST(request: NextRequest) {
  try {
    const ctx = await requireRole('agent');
    const body = (await request.json()) as {
      externalUserId?: unknown;
      username?: unknown;
      displayName?: unknown;
      avatarUrl?: unknown;
      contactId?: unknown;
      createNew?: unknown;
      conversationId?: unknown;
      commentId?: unknown;
    };

    const externalUserId =
      typeof body.externalUserId === 'string' ? body.externalUserId.trim() : '';
    const username =
      typeof body.username === 'string'
        ? body.username.trim().replace(/^@+/, '')
        : null;
    const displayName =
      typeof body.displayName === 'string' ? body.displayName.trim() : null;
    const avatarUrl =
      typeof body.avatarUrl === 'string' ? body.avatarUrl.trim() : null;
    const requestedContactId =
      typeof body.contactId === 'string' ? body.contactId.trim() : null;
    const createNew = body.createNew === true;
    const conversationId =
      typeof body.conversationId === 'string' ? body.conversationId.trim() : null;
    const commentRowId =
      typeof body.commentId === 'string' ? body.commentId.trim() : null;

    if (!requestedContactId && !createNew) {
      return NextResponse.json(
        { error: 'Informe contactId ou createNew=true.' },
        { status: 400 },
      );
    }

    let resolvedContactId = requestedContactId;
    let contactSummary: Record<string, unknown> | null = null;

    if (createNew) {
      const contactName =
        displayName || (username ? `@${username}` : 'Contato Instagram');

      const { data: created, error: createErr } = await ctx.supabase
        .from('contacts')
        .insert({
          account_id: ctx.accountId,
          user_id: ctx.userId,
          phone: '',
          name: contactName,
          avatar_url: avatarUrl || null,
        })
        .select('id, name, phone, email, company, avatar_url')
        .single();

      if (createErr || !created) {
        console.error(
          '[instagram/link-contact] falha ao criar contato:',
          createErr?.message,
        );
        return NextResponse.json(
          { error: 'Não foi possível criar o contato no CRM.' },
          { status: 500 },
        );
      }
      resolvedContactId = created.id;
      contactSummary = created;
    } else if (resolvedContactId) {
      const { data: found, error: findErr } = await ctx.supabase
        .from('contacts')
        .select('id, name, phone, email, company, avatar_url')
        .eq('id', resolvedContactId)
        .eq('account_id', ctx.accountId)
        .maybeSingle();

      if (findErr || !found) {
        return NextResponse.json(
          { error: 'Contato não encontrado nesta conta.' },
          { status: 404 },
        );
      }
      contactSummary = found;
    }

    if (!resolvedContactId) {
      return NextResponse.json(
        { error: 'Contato inválido.' },
        { status: 400 },
      );
    }

    if (externalUserId && !externalUserId.startsWith('thread:')) {
      await ctx.supabase.from('adapto_contact_identities').upsert(
        {
          account_id: ctx.accountId,
          contact_id: resolvedContactId,
          channel: 'instagram',
          external_user_id: externalUserId,
          username,
          display_name: displayName,
          avatar_url: avatarUrl,
        },
        { onConflict: 'account_id,channel,external_user_id' },
      );

      // Atualiza automaticamente todas as conversas/comentários deste mesmo IGSID
      await Promise.all([
        ctx.supabase
          .from('adapto_instagram_conversations')
          .update({ contact_id: resolvedContactId })
          .eq('account_id', ctx.accountId)
          .eq('participant_ig_id', externalUserId),
        ctx.supabase
          .from('adapto_instagram_comments')
          .update({ contact_id: resolvedContactId })
          .eq('account_id', ctx.accountId)
          .eq('author_ig_id', externalUserId),
      ]);
    } else {
      if (conversationId) {
        await ctx.supabase
          .from('adapto_instagram_conversations')
          .update({ contact_id: resolvedContactId })
          .eq('id', conversationId)
          .eq('account_id', ctx.accountId);
      }
      if (commentRowId) {
        await ctx.supabase
          .from('adapto_instagram_comments')
          .update({ contact_id: resolvedContactId })
          .eq('id', commentRowId)
          .eq('account_id', ctx.accountId);
      }
    }

    return NextResponse.json({
      ok: true,
      contactId: resolvedContactId,
      contact: contactSummary,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
