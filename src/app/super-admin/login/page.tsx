'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ShieldCheck, AlertTriangle, ArrowLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';

export default function SuperAdminLoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    fetch('/api/adapto/super-admin/session', { cache: 'no-store' })
      .then((r) => r.json())
      .then((data: { configured?: boolean; authenticated?: boolean }) => {
        setConfigured(Boolean(data.configured));
        if (data.authenticated) {
          window.location.href = '/super-admin';
        }
      })
      .catch(() => setConfigured(false));
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await fetch('/api/adapto/super-admin/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? 'Credenciais inválidas.');
        setLoading(false);
        return;
      }
      window.location.href = '/super-admin';
    } catch {
      setError('Erro de conexão ao autenticar.');
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4 py-8">
      <Card className="w-full max-w-md border-border bg-card">
        <CardHeader className="items-center text-center">
          <div className="mb-2 flex size-12 items-center justify-center rounded-xl bg-amber-500/15 text-amber-400">
            <ShieldCheck className="size-6" />
          </div>
          <CardTitle className="text-xl text-foreground">Super Admin</CardTitle>
          <CardDescription className="text-muted-foreground">
            Gestão de planos, módulos e administradores da instituição
          </CardDescription>
        </CardHeader>
        <CardContent>
          {configured === false ? (
            <div className="space-y-4">
              <div className="flex items-start gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-300">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                <div>
                  <p className="font-medium">Super Admin não configurado</p>
                  <p className="mt-1 text-xs opacity-90">
                    Defina <code>SUPER_ADMIN_EMAIL</code> e{' '}
                    <code>SUPER_ADMIN_PASSWORD</code> (ou{' '}
                    <code>SUPER_ADMIN_PASSWORD_HASH</code>) nas variáveis de
                    ambiente desta instância e reinicie o servidor.
                  </p>
                </div>
              </div>
              <Link
                href="/login"
                className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
              >
                <ArrowLeft className="size-4" />
                Voltar para o login do CRM
              </Link>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="flex flex-col gap-4">
              {error ? (
                <div className="rounded-lg border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-400">
                  {error}
                </div>
              ) : null}

              <div className="flex flex-col gap-2">
                <Label htmlFor="sa-email" className="text-muted-foreground">
                  E-mail do Super Admin
                </Label>
                <Input
                  id="sa-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="superadmin@suaempresa.com"
                  required
                  className="border-border bg-muted text-foreground"
                />
              </div>

              <div className="flex flex-col gap-2">
                <Label htmlFor="sa-password" className="text-muted-foreground">
                  Senha
                </Label>
                <Input
                  id="sa-password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Digite sua senha"
                  required
                  className="border-border bg-muted text-foreground"
                />
              </div>

              <Button type="submit" disabled={loading} className="mt-2 h-10 w-full">
                {loading ? 'Entrando...' : 'Entrar no painel'}
              </Button>

              <div className="pt-2 text-center">
                <Link
                  href="/login"
                  className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
                >
                  <ArrowLeft className="size-3.5" />
                  Ir para o login do CRM
                </Link>
              </div>
            </form>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
