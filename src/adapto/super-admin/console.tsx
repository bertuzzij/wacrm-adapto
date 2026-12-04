'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import {
  Building2,
  Check,
  Copy,
  Crown,
  KeyRound,
  Loader2,
  LogOut,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Shield,
  ShieldCheck,
  UserCog,
  UserPlus,
  Users,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';
import {
  ACCOUNT_PLANS,
  compactModuleOverrides,
  MODULE_KEYS,
  MODULE_META,
  PLAN_DEFAULTS,
  PLAN_META,
  resolveModules,
  type AccountPlan,
  type ModuleKey,
  type ModuleOverrides,
  type ResolvedModules,
} from '@/adapto/entitlements/modules';

interface InstitutionMember {
  userId: string;
  fullName: string;
  email: string;
  role: string;
  createdAt: string;
}

interface InstitutionItem {
  id: string;
  name: string;
  ownerUserId: string;
  createdAt: string;
  updatedAt: string;
  plan: AccountPlan;
  overrides: ModuleOverrides;
  modules: ResolvedModules;
  notes: string | null;
  entitlementsUpdatedBy: string | null;
  entitlementsUpdatedAt: string | null;
  members: InstitutionMember[];
}

function generateTempPassword(): string {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const digits = '23456789';
  const pick = (pool: string, count: number) =>
    Array.from(
      { length: count },
      () => pool[Math.floor(Math.random() * pool.length)]
    ).join('');
  return `${pick(letters, 4)}${pick(digits, 4)}${pick(letters, 4)}`;
}

const ROLE_LABELS: Record<string, string> = {
  owner: 'Proprietário (Admin da Instituição)',
  admin: 'Administrador',
  agent: 'Agente',
  viewer: 'Visualizador',
};

export function SuperAdminConsole({
  superAdminEmail,
}: {
  superAdminEmail: string;
}) {
  const [institutions, setInstitutions] = useState<InstitutionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // Estado editável da instituição selecionada
  const [draftName, setDraftName] = useState('');
  const [draftPlan, setDraftPlan] = useState<AccountPlan>('basic');
  const [draftOverrides, setDraftOverrides] = useState<ModuleOverrides>({});
  const [draftNotes, setDraftNotes] = useState('');
  const [saving, setSaving] = useState(false);

  // Modais
  const [createInstOpen, setCreateInstOpen] = useState(false);
  const [addMemberOpen, setAddMemberOpen] = useState(false);
  const [resetTarget, setResetTarget] = useState<InstitutionMember | null>(null);

  const loadInstitutions = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/adapto/super-admin/institutions', {
        cache: 'no-store',
      });
      if (res.status === 401) {
        window.location.href = '/super-admin/login';
        return;
      }
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        toast.error(body.error ?? 'Erro ao carregar instituições.');
        return;
      }
      const data = (await res.json()) as { institutions: InstitutionItem[] };
      setInstitutions(data.institutions);
      setSelectedId((prev) => {
        if (prev && data.institutions.some((i) => i.id === prev)) return prev;
        return data.institutions[0]?.id ?? null;
      });
    } catch {
      toast.error('Erro de rede ao carregar instituições.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadInstitutions();
  }, [loadInstitutions]);

  const selected = useMemo(
    () => institutions.find((i) => i.id === selectedId) ?? null,
    [institutions, selectedId]
  );

  useEffect(() => {
    if (!selected) return;
    setDraftName(selected.name);
    setDraftPlan(selected.plan);
    setDraftOverrides(selected.overrides);
    setDraftNotes(selected.notes ?? '');
  }, [selected]);

  const resolvedDraft = useMemo(
    () => resolveModules(draftPlan, draftOverrides),
    [draftPlan, draftOverrides]
  );

  const hasOverrides = useMemo(
    () => Object.keys(compactModuleOverrides(draftPlan, draftOverrides)).length > 0,
    [draftPlan, draftOverrides]
  );

  const hasChanges = useMemo(() => {
    if (!selected) return false;
    const prevCompact = compactModuleOverrides(selected.plan, selected.overrides);
    const nextCompact = compactModuleOverrides(draftPlan, draftOverrides);
    return (
      draftName.trim() !== selected.name ||
      draftPlan !== selected.plan ||
      (draftNotes.trim() || null) !== (selected.notes ?? null) ||
      JSON.stringify(prevCompact) !== JSON.stringify(nextCompact)
    );
  }, [selected, draftName, draftPlan, draftOverrides, draftNotes]);

  const handleToggleModule = (key: ModuleKey, enabled: boolean) => {
    const planDefault = PLAN_DEFAULTS[draftPlan][key];
    setDraftOverrides((prev) => {
      const next = { ...prev };
      if (enabled === planDefault) {
        delete next[key];
      } else {
        next[key] = enabled;
      }
      return next;
    });
  };

  const handleSave = async () => {
    if (!selected) return;
    setSaving(true);
    try {
      const res = await fetch(
        `/api/adapto/super-admin/institutions/${selected.id}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: draftName.trim(),
            plan: draftPlan,
            overrides: compactModuleOverrides(draftPlan, draftOverrides),
            notes: draftNotes.trim() || null,
          }),
        }
      );
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        toast.error(data.error ?? 'Erro ao salvar liberações.');
        return;
      }
      toast.success('Plano e liberações atualizados com sucesso!');
      await loadInstitutions();
    } catch {
      toast.error('Erro de rede ao salvar liberações.');
    } finally {
      setSaving(false);
    }
  };

  const handleSignOut = async () => {
    await fetch('/api/adapto/super-admin/session', { method: 'DELETE' });
    window.location.href = '/super-admin/login';
  };

  return (
    <div className="min-h-screen bg-background">
      {/* Header */}
      <header className="sticky top-0 z-20 border-b border-border bg-card/90 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex size-9 items-center justify-center rounded-lg bg-amber-500/15 text-amber-400">
              <ShieldCheck className="size-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base font-semibold text-foreground">
                  Super Admin
                </h1>
                <Badge
                  variant="outline"
                  className="border-amber-500/40 bg-amber-500/10 text-[10px] text-amber-300"
                >
                  Gestão da Instância
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground">{superAdminEmail}</p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void loadInstitutions()}
              disabled={loading}
            >
              <RefreshCw className={cn('size-4', loading && 'animate-spin')} />
              <span className="hidden sm:inline">Atualizar</span>
            </Button>
            <Button size="sm" onClick={() => setCreateInstOpen(true)}>
              <Plus className="size-4" />
              Nova instituição + Admin
            </Button>
            <Link href="/login">
              <Button variant="ghost" size="sm">
                CRM
              </Button>
            </Link>
            <Button variant="ghost" size="sm" onClick={handleSignOut}>
              <LogOut className="size-4" />
              <span className="hidden sm:inline">Sair</span>
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-6 px-4 py-6 sm:px-6">
        {loading && institutions.length === 0 ? (
          <div className="flex min-h-[40vh] items-center justify-center">
            <Loader2 className="size-6 animate-spin text-primary" />
          </div>
        ) : institutions.length === 0 ? (
          <Card className="border-dashed">
            <CardHeader className="items-center text-center">
              <Building2 className="mb-2 size-10 text-muted-foreground" />
              <CardTitle>Nenhuma instituição cadastrada</CardTitle>
              <CardDescription>
                Crie a primeira instituição e o administrador inicial (Owner)
                para começar a usar esta instância.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex justify-center">
              <Button onClick={() => setCreateInstOpen(true)}>
                <Plus className="size-4" />
                Cadastrar instituição + Admin
              </Button>
            </CardContent>
          </Card>
        ) : (
          <div className="grid gap-6 lg:grid-cols-[260px_minmax(0,1fr)]">
            {/* Sidebar de Instituições */}
            <aside className="space-y-2">
              <div className="px-1 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                Instituições ({institutions.length})
              </div>
              <div className="flex flex-col gap-1.5">
                {institutions.map((inst) => {
                  const active = inst.id === selectedId;
                  return (
                    <button
                      key={inst.id}
                      type="button"
                      onClick={() => setSelectedId(inst.id)}
                      className={cn(
                        'flex flex-col gap-1 rounded-xl border p-3 text-left transition-colors',
                        active
                          ? 'border-primary bg-primary/10'
                          : 'border-border bg-card hover:bg-muted/60'
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-sm font-semibold text-foreground">
                          {inst.name}
                        </span>
                        <Badge variant="secondary" className="shrink-0 text-[10px]">
                          {PLAN_META[inst.plan].label}
                        </Badge>
                      </div>
                      <div className="flex items-center gap-2 text-xs text-muted-foreground">
                        <Users className="size-3" />
                        <span>
                          {inst.members.length}{' '}
                          {inst.members.length === 1 ? 'usuário' : 'usuários'}
                        </span>
                        {Object.keys(inst.overrides).length > 0 ? (
                          <span className="text-amber-400">· customizado</span>
                        ) : null}
                      </div>
                    </button>
                  );
                })}
              </div>
            </aside>

            {/* Painel da Instituição Selecionada */}
            {selected ? (
              <div className="space-y-6">
                {/* Identificação + Salvar */}
                <Card>
                  <CardHeader className="flex-row flex-wrap items-center justify-between gap-4">
                    <div className="min-w-0 flex-1 space-y-1">
                      <CardTitle className="flex items-center gap-2 text-lg">
                        <Building2 className="size-5 text-primary" />
                        {selected.name}
                      </CardTitle>
                      <CardDescription>
                        ID da conta: <code>{selected.id}</code>
                        {selected.entitlementsUpdatedBy
                          ? ` · última atualização por ${selected.entitlementsUpdatedBy}`
                          : ''}
                      </CardDescription>
                    </div>
                    <Button
                      onClick={handleSave}
                      disabled={saving || !hasChanges}
                    >
                      {saving ? (
                        <Loader2 className="size-4 animate-spin" />
                      ) : (
                        <Save className="size-4" />
                      )}
                      Salvar alterações
                    </Button>
                  </CardHeader>
                  <CardContent className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="inst-name">Nome da instituição</Label>
                      <Input
                        id="inst-name"
                        value={draftName}
                        onChange={(e) => setDraftName(e.target.value)}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="inst-notes">
                        Observações internas (contrato / cliente)
                      </Label>
                      <Textarea
                        id="inst-notes"
                        rows={1}
                        value={draftNotes}
                        onChange={(e) => setDraftNotes(e.target.value)}
                        placeholder="Visível apenas para o Super Admin..."
                      />
                    </div>
                  </CardContent>
                </Card>

                {/* Seletor de Pacote */}
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base">
                      Pacote contratado
                    </CardTitle>
                    <CardDescription>
                      Selecione o nível base da instituição. Módulos core
                      (Painel, Caixa de entrada, Notificações, Contatos e Erros)
                      estão sempre inclusos.
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="grid gap-3 md:grid-cols-3">
                    {ACCOUNT_PLANS.map((planId) => {
                      const meta = PLAN_META[planId];
                      const active = draftPlan === planId;
                      return (
                        <button
                          key={planId}
                          type="button"
                          onClick={() => {
                            setDraftPlan(planId);
                            setDraftOverrides({});
                          }}
                          className={cn(
                            'flex flex-col rounded-xl border p-4 text-left transition-all',
                            active
                              ? 'border-primary bg-primary/10 ring-1 ring-primary'
                              : 'border-border bg-card hover:bg-muted/50'
                          )}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-foreground">
                              {meta.label}
                            </span>
                            {active ? (
                              <span className="flex size-5 items-center justify-center rounded-full bg-primary text-primary-foreground">
                                <Check className="size-3.5" />
                              </span>
                            ) : null}
                          </div>
                          <p className="mt-1 text-xs text-muted-foreground">
                            {meta.description}
                          </p>
                          <ul className="mt-3 space-y-1 text-xs text-muted-foreground">
                            {meta.highlights.map((h) => (
                              <li key={h} className="flex items-center gap-1.5">
                                <Check className="size-3 text-primary" />
                                <span>{h}</span>
                              </li>
                            ))}
                          </ul>
                        </button>
                      );
                    })}
                  </CardContent>
                </Card>

                {/* Overrides Individuais por Módulo */}
                <Card>
                  <CardHeader className="flex-row flex-wrap items-center justify-between gap-3">
                    <div>
                      <CardTitle className="text-base">
                        Liberações individuais (Overrides)
                      </CardTitle>
                      <CardDescription>
                        Ajuste módulos avulsos acima ou abaixo do pacote{' '}
                        <strong>{PLAN_META[draftPlan].label}</strong>.
                      </CardDescription>
                    </div>
                    {hasOverrides ? (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setDraftOverrides({})}
                      >
                        <RotateCcw className="size-3.5" />
                        Restaurar padrão do plano
                      </Button>
                    ) : null}
                  </CardHeader>
                  <CardContent className="divide-y divide-border">
                    {MODULE_KEYS.map((key) => {
                      const meta = MODULE_META[key];
                      const enabled = resolvedDraft[key];
                      const defaultVal = PLAN_DEFAULTS[draftPlan][key];
                      const isOverridden = enabled !== defaultVal;

                      return (
                        <div
                          key={key}
                          className="flex items-center justify-between gap-4 py-3 first:pt-0 last:pb-0"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-medium text-foreground">
                                {meta.label}
                              </span>
                              <Badge variant="outline" className="text-[10px]">
                                Padrão: {PLAN_META[meta.minPlan].label}+
                              </Badge>
                              {isOverridden ? (
                                <Badge className="bg-amber-500/15 text-[10px] text-amber-300 hover:bg-amber-500/20">
                                  {enabled
                                    ? 'Liberado avulso'
                                    : 'Bloqueado avulso'}
                                </Badge>
                              ) : null}
                            </div>
                            <p className="text-xs text-muted-foreground">
                              {meta.description}
                            </p>
                          </div>
                          <Switch
                            checked={enabled}
                            onCheckedChange={(checked) =>
                              handleToggleModule(key, checked)
                            }
                            aria-label={meta.label}
                          />
                        </div>
                      );
                    })}
                  </CardContent>
                </Card>

                {/* Administradores e Membros da Instituição */}
                <Card>
                  <CardHeader className="flex-row flex-wrap items-center justify-between gap-3">
                    <div>
                      <CardTitle className="text-base">
                        Admin da instituição e membros
                      </CardTitle>
                      <CardDescription>
                        O Proprietário (Owner) segue com todas as regras internas
                        da aplicação para gerenciar sua equipe em Configurações.
                      </CardDescription>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setAddMemberOpen(true)}
                    >
                      <UserPlus className="size-4" />
                      Adicionar usuário
                    </Button>
                  </CardHeader>
                  <CardContent className="divide-y divide-border">
                    {selected.members.map((member) => {
                      const isOwner = member.role === 'owner';
                      const isAdmin = member.role === 'admin';
                      return (
                        <div
                          key={member.userId}
                          className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="truncate text-sm font-medium text-foreground">
                                {member.fullName || member.email}
                              </span>
                              <Badge
                                variant="outline"
                                className={cn(
                                  'gap-1 text-[10px]',
                                  isOwner &&
                                    'border-amber-500/40 bg-amber-500/10 text-amber-300',
                                  isAdmin &&
                                    'border-primary/40 bg-primary/10 text-primary'
                                )}
                              >
                                {isOwner ? (
                                  <Crown className="size-3" />
                                ) : isAdmin ? (
                                  <Shield className="size-3" />
                                ) : (
                                  <UserCog className="size-3" />
                                )}
                                {ROLE_LABELS[member.role] ?? member.role}
                              </Badge>
                            </div>
                            <p className="truncate text-xs text-muted-foreground">
                              {member.email}
                            </p>
                          </div>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setResetTarget(member)}
                          >
                            <KeyRound className="size-3.5" />
                            Redefinir senha
                          </Button>
                        </div>
                      );
                    })}
                  </CardContent>
                </Card>
              </div>
            ) : null}
          </div>
        )}
      </main>

      <CreateInstitutionDialog
        open={createInstOpen}
        onClose={() => setCreateInstOpen(false)}
        onCreated={async (accountId) => {
          setCreateInstOpen(false);
          await loadInstitutions();
          setSelectedId(accountId);
        }}
      />

      {selected ? (
        <>
          <AddMemberDialog
            open={addMemberOpen}
            accountId={selected.id}
            institutionName={selected.name}
            onClose={() => setAddMemberOpen(false)}
            onCreated={async () => {
              setAddMemberOpen(false);
              await loadInstitutions();
            }}
          />
          <ResetPasswordDialog
            member={resetTarget}
            accountId={selected.id}
            onClose={() => setResetTarget(null)}
          />
        </>
      ) : null}
    </div>
  );
}

function CreateInstitutionDialog({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (accountId: string) => void;
}) {
  const [institutionName, setInstitutionName] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [ownerPassword, setOwnerPassword] = useState(() =>
    generateTempPassword()
  );
  const [plan, setPlan] = useState<AccountPlan>('basic');
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    await navigator.clipboard.writeText(
      `Instituição: ${institutionName}\nE-mail: ${ownerEmail}\nSenha temporária: ${ownerPassword}`
    );
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await fetch('/api/adapto/super-admin/institutions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          institutionName,
          ownerName,
          ownerEmail,
          ownerPassword,
          plan,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        accountId?: string;
      };
      if (!res.ok || !data.accountId) {
        toast.error(data.error ?? 'Erro ao criar instituição.');
        return;
      }
      toast.success('Instituição e Admin (Owner) criados com sucesso!');
      setInstitutionName('');
      setOwnerName('');
      setOwnerEmail('');
      setOwnerPassword(generateTempPassword());
      setPlan('basic');
      onCreated(data.accountId);
    } catch {
      toast.error('Erro de rede ao criar instituição.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Nova instituição + Admin (Owner)</DialogTitle>
          <DialogDescription>
            Cria a conta da instituição com o plano inicial e o administrador
            principal pronto para login imediato.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="new-inst-name">Nome da instituição</Label>
            <Input
              id="new-inst-name"
              value={institutionName}
              onChange={(e) => setInstitutionName(e.target.value)}
              placeholder="Ex.: Clínica Saúde Total"
              required
            />
          </div>

          <div className="space-y-1.5">
            <Label>Plano inicial</Label>
            <Select
              value={plan}
              onValueChange={(v) => {
                if (v) setPlan(v as AccountPlan);
              }}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ACCOUNT_PLANS.map((p) => (
                  <SelectItem key={p} value={p}>
                    {PLAN_META[p].label} — {PLAN_META[p].description}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="new-owner-name">Nome do Admin (Owner)</Label>
              <Input
                id="new-owner-name"
                value={ownerName}
                onChange={(e) => setOwnerName(e.target.value)}
                placeholder="Nome completo"
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="new-owner-email">E-mail do Admin</Label>
              <Input
                id="new-owner-email"
                type="email"
                value={ownerEmail}
                onChange={(e) => setOwnerEmail(e.target.value)}
                placeholder="admin@instituicao.com"
                required
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="new-owner-pw">Senha temporária</Label>
            <div className="flex gap-2">
              <Input
                id="new-owner-pw"
                value={ownerPassword}
                onChange={(e) => setOwnerPassword(e.target.value)}
                required
                minLength={6}
                className="font-mono"
              />
              <Button
                type="button"
                variant="outline"
                onClick={() => setOwnerPassword(generateTempPassword())}
                title="Gerar nova senha"
              >
                <RefreshCw className="size-4" />
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={handleCopy}
                title="Copiar credenciais"
              >
                {copied ? (
                  <Check className="size-4 text-primary" />
                ) : (
                  <Copy className="size-4" />
                )}
              </Button>
            </div>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancelar
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? <Loader2 className="size-4 animate-spin" /> : null}
              Criar instituição
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function AddMemberDialog({
  open,
  accountId,
  institutionName,
  onClose,
  onCreated,
}: {
  open: boolean;
  accountId: string;
  institutionName: string;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'admin' | 'agent' | 'viewer'>('admin');
  const [password, setPassword] = useState(() => generateTempPassword());
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await fetch(
        `/api/adapto/super-admin/institutions/${accountId}/members`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fullName, email, role, password }),
        }
      );
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        toast.error(data.error ?? 'Erro ao adicionar usuário.');
        return;
      }
      toast.success('Usuário adicionado à instituição!');
      setFullName('');
      setEmail('');
      setRole('admin');
      setPassword(generateTempPassword());
      onCreated();
    } catch {
      toast.error('Erro de rede ao adicionar usuário.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Adicionar usuário em {institutionName}</DialogTitle>
          <DialogDescription>
            Cria um usuário já vinculado à instituição com senha temporária.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="add-member-name">Nome completo</Label>
            <Input
              id="add-member-name"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="add-member-email">E-mail</Label>
            <Input
              id="add-member-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label>Papel</Label>
            <Select
              value={role}
              onValueChange={(v) => {
                if (v) setRole(v as 'admin' | 'agent' | 'viewer');
              }}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="admin">Administrador</SelectItem>
                <SelectItem value="agent">Agente</SelectItem>
                <SelectItem value="viewer">Visualizador</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="add-member-pw">Senha temporária</Label>
            <div className="flex gap-2">
              <Input
                id="add-member-pw"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={6}
                className="font-mono"
              />
              <Button
                type="button"
                variant="outline"
                onClick={() => setPassword(generateTempPassword())}
              >
                <RefreshCw className="size-4" />
              </Button>
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancelar
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? <Loader2 className="size-4 animate-spin" /> : null}
              Adicionar
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ResetPasswordDialog({
  member,
  accountId,
  onClose,
}: {
  member: InstitutionMember | null;
  accountId: string;
  onClose: () => void;
}) {
  const [password, setPassword] = useState(() => generateTempPassword());
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (member) {
      setPassword(generateTempPassword());
      setCopied(false);
    }
  }, [member]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!member) return;
    setSaving(true);
    try {
      const res = await fetch(
        `/api/adapto/super-admin/institutions/${accountId}/reset-password`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ userId: member.userId, password }),
        }
      );
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        toast.error(data.error ?? 'Erro ao redefinir senha.');
        return;
      }
      toast.success(`Senha de ${member.email} redefinida!`);
      onClose();
    } catch {
      toast.error('Erro de rede ao redefinir senha.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={Boolean(member)} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Redefinir senha</DialogTitle>
          <DialogDescription>
            Definir nova senha temporária para{' '}
            <strong>{member?.email ?? ''}</strong>.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="reset-pw-input">Nova senha</Label>
            <div className="flex gap-2">
              <Input
                id="reset-pw-input"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={6}
                className="font-mono"
              />
              <Button
                type="button"
                variant="outline"
                onClick={() => setPassword(generateTempPassword())}
              >
                <RefreshCw className="size-4" />
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={async () => {
                  await navigator.clipboard.writeText(password);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                }}
              >
                {copied ? (
                  <Check className="size-4 text-primary" />
                ) : (
                  <Copy className="size-4" />
                )}
              </Button>
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancelar
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? <Loader2 className="size-4 animate-spin" /> : null}
              Salvar senha
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
