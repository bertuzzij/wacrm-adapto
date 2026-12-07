import { NextResponse, type NextRequest } from 'next/server';
import {
  getCurrentAccount,
  requireRole,
  toErrorResponse,
} from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { markInstagramDmSeen } from '@/adapto/channels/server/instagram-adapter';
import {
  adapterContextFromConnection,
  getInstagramConnection,
} from '@/adapto/channels/server/instagram-sync';

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await getCurrentAccount();
    const { id } = await context.params;

    const { data: conversation, error: convErr } = await ctx.supabase
      .from('adapto_instagram_conversations')
      .select(
        '*, contact:contacts(id, name, phone, email, company, avatar_url)',
      )
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .maybeSingle();

    if (convErr || !conversation) {
      return NextResponse.json(
        { error: 'Conversa não encontrada.' },
        { status: 404 },
      );
    }

    const { data: messages, error: msgErr } = await ctx.supabase
      .from('adapto_instagram_messages')
      .select('*')
      .eq('conversation_id', id)
      .eq('account_id', ctx.accountId)
      .order('sent_at', { ascending: true })
      .order('created_at', { ascending: true })
      .limit(200);

    if (msgErr) {
      console.error('[instagram/conversations/id] erro:', msgErr.message);
      return NextResponse.json(
        { error: 'Não foi possível carregar mensagens.' },
        { status: 500 },
      );
    }

    return NextResponse.json({
      conversation,
      messages: messages ?? [],
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await requireRole('agent');
    const { id } = await context.params;
    const body = (await request.json()) as {
      status?: unknown;
      assigned_agent_id?: unknown;
      markRead?: unknown;
    };

    const { data: existing, error: findErr } = await ctx.supabase
      .from('adapto_instagram_conversations')
      .select('*')
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .maybeSingle();

    if (findErr || !existing) {
      return NextResponse.json(
        { error: 'Conversa não encontrada.' },
        { status: 404 },
      );
    }

    const updates: Record<string, unknown> = {};
    if (
      body.status === 'open' ||
      body.status === 'pending' ||
      body.status === 'closed'
    ) {
      updates.status = body.status;
    }
    if (
      body.assigned_agent_id === null ||
      typeof body.assigned_agent_id === 'string'
    ) {
      updates.assigned_agent_id = body.assigned_agent_id;
    }
    if (body.markRead === true) {
      updates.unread_count = 0;
    }

    if (Object.keys(updates).length === 0) {
      return NextResponse.json({ conversation: existing });
    }

    const { data: updated, error: updateErr } = await ctx.supabase
      .from('adapto_instagram_conversations')
      .update(updates)
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .select(
        '*, contact:contacts(id, name, phone, email, company, avatar_url)',
      )
      .single();

    if (updateErr) {
      return NextResponse.json(
        { error: 'Não foi possível atualizar a conversa.' },
        { status: 500 },
      );
    }

    // Best-effort: marca como lida também no Instagram via Composio
    if (
      body.markRead === true &&
      existing.unread_count > 0 &&
      existing.participant_ig_id &&
      !String(existing.participant_ig_id).startsWith('thread:')
    ) {
      const admin = supabaseAdmin();
      const connection = await getInstagramConnection(admin, ctx.accountId);
      if (connection && connection.status === 'connected') {
        void markInstagramDmSeen(
          adapterContextFromConnection(connection),
          existing.participant_ig_id,
        ).catch(() => {
          /* best-effort */
        });
      }
    }

    return NextResponse.json({ conversation: updated });
  } catch (err) {
    return toErrorResponse(err);
  }
}
