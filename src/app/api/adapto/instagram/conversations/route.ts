import { NextResponse, type NextRequest } from 'next/server';
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';

export async function GET(request: NextRequest) {
  try {
    const ctx = await getCurrentAccount();
    const status = request.nextUrl.searchParams.get('status');
    const search = request.nextUrl.searchParams.get('q')?.trim().toLowerCase();

    let query = ctx.supabase
      .from('adapto_instagram_conversations')
      .select(
        '*, contact:contacts(id, name, phone, email, company, avatar_url)',
      )
      .eq('account_id', ctx.accountId)
      .order('last_message_at', { ascending: false, nullsFirst: false })
      .order('updated_at', { ascending: false })
      .limit(100);

    if (status === 'open' || status === 'pending' || status === 'closed') {
      query = query.eq('status', status);
    }

    const { data, error } = await query;
    if (error) {
      console.error('[instagram/conversations] erro:', error.message);
      return NextResponse.json(
        { error: 'Não foi possível carregar conversas do Instagram.' },
        { status: 500 },
      );
    }

    let items = data ?? [];
    if (search) {
      items = items.filter((c) => {
        const hay = [
          c.participant_name,
          c.participant_username,
          c.last_message_text,
          c.contact?.name,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        return hay.includes(search);
      });
    }

    return NextResponse.json({ conversations: items });
  } catch (err) {
    return toErrorResponse(err);
  }
}
