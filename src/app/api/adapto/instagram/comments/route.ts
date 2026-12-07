import { NextResponse, type NextRequest } from 'next/server';
import {
  getCurrentAccount,
  requireRole,
  toErrorResponse,
} from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import {
  ComposioExecutionError,
  ComposioNotConfiguredError,
} from '@/adapto/channels/server/composio';
import {
  deleteInstagramComment,
  replyInstagramComment,
} from '@/adapto/channels/server/instagram-adapter';
import {
  adapterContextFromConnection,
  getInstagramConnection,
} from '@/adapto/channels/server/instagram-sync';

export async function GET(request: NextRequest) {
  try {
    const ctx = await getCurrentAccount();
    const status = request.nextUrl.searchParams.get('status');

    let query = ctx.supabase
      .from('adapto_instagram_comments')
      .select(
        '*, contact:contacts(id, name, phone, email, company, avatar_url)',
      )
      .eq('account_id', ctx.accountId)
      .eq('is_from_business', false)
      .neq('status', 'deleted')
      .order('commented_at', { ascending: false })
      .limit(200);

    if (status === 'pending' || status === 'replied' || status === 'ignored') {
      query = query.eq('status', status);
    }

    const { data, error } = await query;
    if (error) {
      console.error('[instagram/comments] erro ao listar:', error.message);
      return NextResponse.json(
        { error: 'Não foi possível carregar comentários.' },
        { status: 500 },
      );
    }

    return NextResponse.json({ comments: data ?? [] });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const ctx = await requireRole('agent');
    const body = (await request.json()) as {
      id?: unknown;
      message?: unknown;
    };

    const rowId = typeof body.id === 'string' ? body.id.trim() : '';
    const message = typeof body.message === 'string' ? body.message.trim() : '';

    if (!rowId || !message) {
      return NextResponse.json(
        { error: 'Informe o comentário e o texto da resposta.' },
        { status: 400 },
      );
    }

    const { data: comment, error: findErr } = await ctx.supabase
      .from('adapto_instagram_comments')
      .select('*')
      .eq('id', rowId)
      .eq('account_id', ctx.accountId)
      .maybeSingle();

    if (findErr || !comment) {
      return NextResponse.json(
        { error: 'Comentário não encontrado.' },
        { status: 404 },
      );
    }

    const admin = supabaseAdmin();
    const connection = await getInstagramConnection(admin, ctx.accountId);
    if (!connection || connection.status !== 'connected') {
      return NextResponse.json(
        { error: 'Instagram não está conectado nesta conta.' },
        { status: 400 },
      );
    }

    const res = await replyInstagramComment(
      adapterContextFromConnection(connection),
      {
        commentId: comment.comment_id,
        message,
      },
    );

    const nowIso = new Date().toISOString();
    const { data: updated, error: updateErr } = await ctx.supabase
      .from('adapto_instagram_comments')
      .update({
        status: 'replied',
        reply_text: message,
        reply_comment_id: res.replyCommentId,
        replied_by: ctx.userId,
        replied_at: nowIso,
      })
      .eq('id', rowId)
      .eq('account_id', ctx.accountId)
      .select(
        '*, contact:contacts(id, name, phone, email, company, avatar_url)',
      )
      .single();

    if (updateErr) {
      return NextResponse.json(
        {
          error:
            'Resposta publicada no Instagram, mas falhou ao atualizar status local.',
        },
        { status: 500 },
      );
    }

    return NextResponse.json({ comment: updated });
  } catch (err) {
    if (
      err instanceof ComposioNotConfiguredError ||
      err instanceof ComposioExecutionError
    ) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return toErrorResponse(err);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const ctx = await requireRole('agent');
    const body = (await request.json()) as {
      id?: unknown;
      status?: unknown;
    };

    const rowId = typeof body.id === 'string' ? body.id.trim() : '';
    const status = body.status;
    if (
      !rowId ||
      (status !== 'pending' && status !== 'replied' && status !== 'ignored')
    ) {
      return NextResponse.json(
        { error: 'Parâmetros inválidos.' },
        { status: 400 },
      );
    }

    const { data: updated, error } = await ctx.supabase
      .from('adapto_instagram_comments')
      .update({ status })
      .eq('id', rowId)
      .eq('account_id', ctx.accountId)
      .select(
        '*, contact:contacts(id, name, phone, email, company, avatar_url)',
      )
      .single();

    if (error || !updated) {
      return NextResponse.json(
        { error: 'Não foi possível atualizar o comentário.' },
        { status: 500 },
      );
    }

    return NextResponse.json({ comment: updated });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const ctx = await requireRole('agent');
    const body = (await request.json()) as {
      id?: unknown;
      target?: unknown;
    };

    const rowId = typeof body.id === 'string' ? body.id.trim() : '';
    const target = body.target === 'reply' ? 'reply' : 'comment';

    if (!rowId) {
      return NextResponse.json(
        { error: 'ID do comentário é obrigatório.' },
        { status: 400 },
      );
    }

    const { data: comment, error: findErr } = await ctx.supabase
      .from('adapto_instagram_comments')
      .select('*')
      .eq('id', rowId)
      .eq('account_id', ctx.accountId)
      .maybeSingle();

    if (findErr || !comment) {
      return NextResponse.json(
        { error: 'Comentário não encontrado.' },
        { status: 404 },
      );
    }

    const admin = supabaseAdmin();
    const connection = await getInstagramConnection(admin, ctx.accountId);
    if (!connection || connection.status !== 'connected') {
      return NextResponse.json(
        { error: 'Instagram não está conectado nesta conta.' },
        { status: 400 },
      );
    }

    const adapterCtx = adapterContextFromConnection(connection);

    if (target === 'reply') {
      if (!comment.reply_comment_id) {
        return NextResponse.json(
          {
            error:
              'Esta resposta não possui ID registrado no Instagram para exclusão.',
          },
          { status: 400 },
        );
      }

      await deleteInstagramComment(adapterCtx, comment.reply_comment_id);

      const { data: updated, error: updateErr } = await ctx.supabase
        .from('adapto_instagram_comments')
        .update({
          status: 'pending',
          reply_text: null,
          reply_comment_id: null,
          replied_by: null,
          replied_at: null,
        })
        .eq('id', rowId)
        .eq('account_id', ctx.accountId)
        .select(
          '*, contact:contacts(id, name, phone, email, company, avatar_url)',
        )
        .single();

      if (updateErr || !updated) {
        return NextResponse.json(
          {
            error:
              'Resposta apagada no Instagram, mas falhou ao atualizar localmente.',
          },
          { status: 500 },
        );
      }

      return NextResponse.json({ ok: true, target: 'reply', comment: updated });
    }

    await deleteInstagramComment(adapterCtx, comment.comment_id);

    const { error: markErr } = await ctx.supabase
      .from('adapto_instagram_comments')
      .update({ status: 'deleted' })
      .eq('id', rowId)
      .eq('account_id', ctx.accountId);

    if (markErr) {
      return NextResponse.json(
        {
          error:
            'Comentário excluído no Instagram, mas falhou ao atualizar localmente.',
        },
        { status: 500 },
      );
    }

    return NextResponse.json({ ok: true, target: 'comment', deletedId: rowId });
  } catch (err) {
    if (
      err instanceof ComposioNotConfiguredError ||
      err instanceof ComposioExecutionError
    ) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return toErrorResponse(err);
  }
}
