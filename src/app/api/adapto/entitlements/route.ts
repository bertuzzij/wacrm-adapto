import { NextResponse } from 'next/server';
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import { getAccountEntitlements } from '@/adapto/entitlements/server';

export async function GET() {
  try {
    const ctx = await getCurrentAccount();
    const entitlements = await getAccountEntitlements(ctx.accountId);

    return NextResponse.json(
      {
        plan: entitlements.plan,
        overrides: entitlements.overrides,
        modules: entitlements.modules,
      },
      {
        headers: {
          'Cache-Control': 'no-store',
        },
      }
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
