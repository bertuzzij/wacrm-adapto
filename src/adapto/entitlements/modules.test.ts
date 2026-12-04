import { describe, expect, it } from 'vitest';
import {
  buildEntitlements,
  canAccessSettingsSection,
  compactModuleOverrides,
  MODULE_KEYS,
  PLAN_DEFAULTS,
  requiredModuleForPath,
  requiredModuleForSettingsSection,
  resolveModules,
  sanitizeModuleOverrides,
} from './modules';

describe('entitlements/modules — plan defaults', () => {
  it('basic disables all optional modules', () => {
    const resolved = resolveModules('basic');
    for (const key of MODULE_KEYS) {
      expect(resolved[key]).toBe(false);
    }
  });

  it('intermediate enables pipelines, broadcasts, and templates only', () => {
    const resolved = resolveModules('intermediate');
    expect(resolved).toEqual({
      pipelines: true,
      broadcasts: true,
      templates: true,
      automations: false,
      flows: false,
      ai_agents: false,
      api: false,
    });
  });

  it('complete enables every module', () => {
    const resolved = resolveModules('complete');
    for (const key of MODULE_KEYS) {
      expect(resolved[key]).toBe(true);
    }
  });
});

describe('entitlements/modules — overrides and sanitization', () => {
  it('allows enabling an individual module on top of basic', () => {
    const ent = buildEntitlements('basic', { pipelines: true });
    expect(ent.modules.pipelines).toBe(true);
    expect(ent.modules.broadcasts).toBe(false);
    expect(ent.modules.ai_agents).toBe(false);
  });

  it('allows disabling an individual module below complete', () => {
    const ent = buildEntitlements('complete', { flows: false, api: false });
    expect(ent.modules.flows).toBe(false);
    expect(ent.modules.api).toBe(false);
    expect(ent.modules.ai_agents).toBe(true);
  });

  it('strips unknown keys and non-boolean values when sanitizing', () => {
    expect(
      sanitizeModuleOverrides({
        pipelines: true,
        flows: 'yes',
        unknown: true,
        api: null,
        broadcasts: false,
      })
    ).toEqual({
      pipelines: true,
      broadcasts: false,
    });
    expect(sanitizeModuleOverrides(null)).toEqual({});
    expect(sanitizeModuleOverrides(['pipelines'])).toEqual({});
  });

  it('compacts redundant overrides matching the plan default', () => {
    expect(
      compactModuleOverrides('intermediate', {
        pipelines: true, // same as default
        broadcasts: false, // differs
        ai_agents: true, // differs
        flows: false, // same as default
      })
    ).toEqual({
      broadcasts: false,
      ai_agents: true,
    });
  });
});

describe('entitlements/modules — route and settings section gating', () => {
  it('maps modular routes and keeps core routes unrestricted', () => {
    expect(requiredModuleForPath('/dashboard')).toBeNull();
    expect(requiredModuleForPath('/inbox')).toBeNull();
    expect(requiredModuleForPath('/notifications')).toBeNull();
    expect(requiredModuleForPath('/contacts')).toBeNull();
    expect(requiredModuleForPath('/errors')).toBeNull();
    expect(requiredModuleForPath('/settings')).toBeNull();

    expect(requiredModuleForPath('/pipelines')).toBe('pipelines');
    expect(requiredModuleForPath('/broadcasts')).toBe('broadcasts');
    expect(requiredModuleForPath('/broadcasts/new')).toBe('broadcasts');
    expect(requiredModuleForPath('/automations/123/edit')).toBe('automations');
    expect(requiredModuleForPath('/flows/abc/runs')).toBe('flows');
    expect(requiredModuleForPath('/agents')).toBe('ai_agents');
  });

  it('maps modular settings sections accurately', () => {
    expect(requiredModuleForSettingsSection('deals')).toBe('pipelines');
    expect(requiredModuleForSettingsSection('templates')).toBe('templates');
    expect(requiredModuleForSettingsSection('api')).toBe('api');
    expect(requiredModuleForSettingsSection('whatsapp')).toBeNull();
    expect(requiredModuleForSettingsSection('profile')).toBeNull();
  });

  it('restricts workspace settings sections to admins while allowing account sections for agents', () => {
    const completeHas = (k: keyof typeof PLAN_DEFAULTS.complete) =>
      PLAN_DEFAULTS.complete[k];

    // Agent / viewer (canEditSettings = false)
    expect(
      canAccessSettingsSection('overview', {
        canEditSettings: false,
        hasModule: completeHas,
      })
    ).toBe(true);
    expect(
      canAccessSettingsSection('profile', {
        canEditSettings: false,
        hasModule: completeHas,
      })
    ).toBe(true);
    expect(
      canAccessSettingsSection('security', {
        canEditSettings: false,
        hasModule: completeHas,
      })
    ).toBe(true);
    expect(
      canAccessSettingsSection('appearance', {
        canEditSettings: false,
        hasModule: completeHas,
      })
    ).toBe(true);
    expect(
      canAccessSettingsSection('notifications', {
        canEditSettings: false,
        hasModule: completeHas,
      })
    ).toBe(true);

    // Workspace sections must be denied for agents even on complete plan
    for (const section of [
      'whatsapp',
      'waha',
      'templates',
      'quick-replies',
      'inbox',
      'messaging-window',
      'fields',
      'deals',
      'members',
      'api',
    ] as const) {
      expect(
        canAccessSettingsSection(section, {
          canEditSettings: false,
          hasModule: completeHas,
        })
      ).toBe(false);
    }

    // Admin on basic plan sees core workspace sections but NOT deals/templates/api
    const basicHas = (k: keyof typeof PLAN_DEFAULTS.basic) =>
      PLAN_DEFAULTS.basic[k];
    expect(
      canAccessSettingsSection('whatsapp', {
        canEditSettings: true,
        hasModule: basicHas,
      })
    ).toBe(true);
    expect(
      canAccessSettingsSection('members', {
        canEditSettings: true,
        hasModule: basicHas,
      })
    ).toBe(true);
    expect(
      canAccessSettingsSection('deals', {
        canEditSettings: true,
        hasModule: basicHas,
      })
    ).toBe(false);
    expect(
      canAccessSettingsSection('templates', {
        canEditSettings: true,
        hasModule: basicHas,
      })
    ).toBe(false);
    expect(
      canAccessSettingsSection('api', {
        canEditSettings: true,
        hasModule: basicHas,
      })
    ).toBe(false);

    // Admin on intermediate sees deals & templates, not api
    const interHas = (k: keyof typeof PLAN_DEFAULTS.intermediate) =>
      PLAN_DEFAULTS.intermediate[k];
    expect(
      canAccessSettingsSection('deals', {
        canEditSettings: true,
        hasModule: interHas,
      })
    ).toBe(true);
    expect(
      canAccessSettingsSection('templates', {
        canEditSettings: true,
        hasModule: interHas,
      })
    ).toBe(true);
    expect(
      canAccessSettingsSection('api', {
        canEditSettings: true,
        hasModule: interHas,
      })
    ).toBe(false);
  });
});
