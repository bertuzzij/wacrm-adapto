'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

type Gateway = 'waha' | 'astracalls';
type ActiveGateway = Gateway | 'meta';
interface Snapshot {
  active: ActiveGateway;
  canManage: boolean;
  switchedAt?: string | null;
  available: Record<Gateway, boolean>;
  astra: { prepared: boolean; ready: boolean; phone: string | null };
  phone: string | null;
}

export function WhatsAppGatewaySettings({ onActive }: { onActive: (gateway: ActiveGateway) => void }) {
  const [data, setData] = useState<Snapshot | null>(null);
  const [selected, setSelected] = useState<Gateway | ''>('');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const refresh = useCallback(async (signal?: AbortSignal) => {
    const response = await fetch('/api/whatsapp/gateway', { signal, cache: 'no-store' });
    if (!response.ok) throw new Error('Não foi possível consultar os gateways de WhatsApp.');
    const status = (await response.json()) as Snapshot;
    setData(status);
    onActive(status.active);
    if (status.astra.ready) setCode('');
  }, [onActive]);

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal).catch(() => {
      if (!controller.signal.aborted) setError('Não foi possível consultar os gateways de WhatsApp.');
    });
    return () => controller.abort();
  }, [refresh]);

  useEffect(() => {
    if (!code) return;
    const controller = new AbortController();
    const timer = setInterval(() => {
      void refresh(controller.signal).catch(() => {});
    }, 5000);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [code, refresh]);

  async function submit(action: 'pair' | 'activate', gateway: Gateway) {
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/whatsapp/gateway', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, gateway, phone: (data?.phone ?? phone).replace(/[^\d+]/g, '') }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Falha ao atualizar o gateway.');
      if (action === 'activate') onActive(gateway);
      if (typeof result.code === 'string') setCode(result.code);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Falha ao atualizar o gateway.');
    } finally {
      setBusy(false);
    }
  }

  if (!data && !error) return null;
  if (data && !data.available.astracalls && data.active !== 'astracalls') return null;

  const choice = selected || (data?.active === 'waha' ? 'waha' : 'astracalls');
  const activeLabel = data?.active === 'waha' ? 'WAHA' : data?.active === 'astracalls' ? 'AstraCalls' : 'Meta Cloud API';

  return (
    <Card className="mb-6">
      <CardHeader><CardTitle>Gateway do WhatsApp</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        {data && (
          <>
            <p className="text-sm text-muted-foreground">
              Gateway ativo <strong className="text-foreground">{activeLabel}</strong>
              {data.phone && data.active !== 'meta' ? ` · +${data.phone}` : ''}
              {data.switchedAt ? ` · atualizado em ${new Date(data.switchedAt).toLocaleString('pt-BR')}` : ''}
            </p>
            {data.active === 'astracalls' && !data.astra.ready && (
              <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">
                Sessão AstraCalls desconectada. A escolha do gateway permanece salva, mas envios e recebimentos exigem reconexão.
              </p>
            )}
            {data.canManage && (
              <div className="space-y-3">
                <Label htmlFor="whatsapp-gateway">Gateway da conta</Label>
                <select
                  id="whatsapp-gateway"
                  className="block h-9 w-full max-w-xs rounded-md border border-input bg-background px-3 text-sm"
                  value={choice}
                  onChange={(event) => {
                    setSelected(event.target.value === 'waha' ? 'waha' : 'astracalls');
                    setCode('');
                    setError('');
                  }}
                >
                  <option value="waha" disabled={!data.available.waha}>WAHA</option>
                  <option value="astracalls" disabled={!data.available.astracalls}>AstraCalls</option>
                </select>
                {choice === 'astracalls' && !data.astra.ready && data.available.astracalls && (
                  <div className="space-y-2">
                    <Label htmlFor="astracalls-number">Número com DDI e DDD</Label>
                    <Input id="astracalls-number" className="max-w-xs" type="tel" autoComplete="tel"
                      value={data.phone ?? phone} readOnly={Boolean(data.phone)} onChange={(event) => setPhone(event.target.value)} />
                    <Button variant="outline" disabled={busy || !(data.phone ?? phone)} onClick={() => void submit('pair', 'astracalls')}>
                      Gerar código de pareamento
                    </Button>
                    {code && (
                      <p className="text-sm" role="status">
                        No WhatsApp do celular, abra <strong>Aparelhos conectados → Conectar aparelho → Conectar com número de telefone</strong> e digite <strong className="font-mono">{code}</strong>.
                      </p>
                    )}
                  </div>
                )}
                {choice === 'astracalls' && <p className="text-sm text-muted-foreground">
                  {data.astra.ready ? `AstraCalls conectado · +${data.astra.phone}` : 'AstraCalls aguardando conexão'}
                </p>}
                <div className="flex flex-wrap gap-2">
                  <Button disabled={busy || data.active === choice || !data.available[choice] || (choice === 'astracalls' && !data.astra.ready)}
                    onClick={() => void submit('activate', choice)}>
                    Ativar {choice === 'waha' ? 'WAHA' : 'AstraCalls'}
                  </Button>
                  <Button variant="outline" disabled={busy} onClick={() => void refresh().catch((cause: Error) => setError(cause.message))}>
                    Atualizar estado
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </CardContent>
    </Card>
  );
}
