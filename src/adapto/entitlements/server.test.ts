import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  row: null as { plan: string; module_overrides: Record<string, boolean> } | null,
  error: null as { message: string } | null,
  queries: 0,
}));

vi.mock('@/lib/flows/admin-client', () => ({
  supabaseAdmin: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => {
            state.queries += 1;
            return { data: state.row, error: state.error };
          },
        }),
      }),
    }),
  }),
}));

const {
  accountHasModule,
  getAccountEntitlements,
  invalidateEntitlementsCache,
  ModuleDisabledError,
  requireModule,
} = await import('./server');

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://test.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-test-key';
  state.row = null;
  state.error = null;
  state.queries = 0;
  invalidateEntitlementsCache();
});

afterEach(() => {
  invalidateEntitlementsCache();
});

describe('entitlements/server', () => {
  it('resolves plan + overrides and caches subsequent reads until invalidated', async () => {
    state.row = { plan: 'basic', module_overrides: { pipelines: true } };

    const first = await getAccountEntitlements('acct-1');
    expect(first.plan).toBe('basic');
    expect(first.modules.pipelines).toBe(true);
    expect(first.modules.broadcasts).toBe(false);
    expect(state.queries).toBe(1);

    // Cached read does not hit DB again
    const second = await accountHasModule('acct-1', 'pipelines');
    expect(second).toBe(true);
    expect(state.queries).toBe(1);

    // After invalidation, picks up updated plan
    state.row = { plan: 'complete', module_overrides: {} };
    invalidateEntitlementsCache('acct-1');
    const third = await accountHasModule('acct-1', 'ai_agents');
    expect(third).toBe(true);
    expect(state.queries).toBe(2);
  });

  it('fails closed to basic when row is missing or query errors', async () => {
    state.row = null;
    expect(await accountHasModule('acct-missing', 'pipelines')).toBe(false);

    invalidateEntitlementsCache();
    state.error = { message: 'db timeout' };
    expect(await accountHasModule('acct-err', 'ai_agents')).toBe(false);
  });

  it('throws ModuleDisabledError (status 403) when module is blocked', async () => {
    state.row = { plan: 'intermediate', module_overrides: {} };

    await expect(requireModule('acct-2', 'pipelines')).resolves.toBeUndefined();
    await expect(requireModule('acct-2', 'ai_agents')).rejects.toBeInstanceOf(
      ModuleDisabledError
    );

    try {
      await requireModule('acct-2', 'ai_agents');
    } catch (err) {
      expect((err as { status: number }).status).toBe(403);
      expect((err as { code: string }).code).toBe('MODULE_DISABLED');
    }
  });
});
