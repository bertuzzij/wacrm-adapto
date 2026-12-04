# `src/adapto/`

Código que **não** existe no upstream (`ArnasDon/wacrm`). Tudo aqui é seu.

## A regra

Um fork que sincroniza com o upstream sobrevive de uma coisa: manter o diff pequeno
e concentrado. Cada linha sua dentro de um arquivo do upstream é uma linha que o
próximo `merge` pode transformar em conflito.

Por isso, nesta ordem de preferência:

| Preferência | O que é | Conflito |
| --- | --- | --- |
| **1. Arquivo novo aqui** | funcionalidade inteira num diretório próprio | nenhum |
| **2. Ponto de extensão do upstream** | o upstream já prevê a troca (ex.: `isWahaMode()`) | nenhum |
| **3. Edição mínima no upstream** | um `import` e uma entrada de menu | baixo, mas real |

Se você se pegar reescrevendo um componente do upstream, pare: quase sempre dá
para envolver esse componente em vez de editá-lo.

## Onde o upstream é tocado (e só aqui)

Qualquer edição fora de `src/adapto/` deve estar listada nesta tabela. Se não
estiver, ou o código deveria estar aqui, ou a lista está desatualizada.

| Arquivo | Edição | Por quê |
| --- | --- | --- |
| `src/components/settings/settings-sections.ts` | `'waha'` e `'messaging-window'` na lista + entradas em `SECTION_META` + imports de ícone | registra as abas no rail |
| `src/app/(dashboard)/settings/page.tsx` | dois `import` + duas entradas no mapa `panel` | monta os painéis |
| `src/components/inbox/message-thread.tsx` | o `useMemo` da janela de 24h delega para `src/adapto/messaging-window/config.ts`, adiciona `handleSendMediaBatch`, botão "Reprocessar do WhatsApp" (`/api/adapto/conversations/[id]/resync`) e reenvio de mídia/mensagens persistidas com falha (`/api/adapto/messages/[id]/retry`) | janela opcional no WAHA, lote ordenado, recuperação de mensagens perdidas e reenvio completo |
| `src/components/inbox/message-composer.tsx` | `multiple` no input de imagem + delegação do preview multi-imagem para `src/adapto/inbox/multi-media/` + `<SpellcheckButton />` e `spellCheck={true}` | anexos múltiplos de imagem no estilo WhatsApp + corretor ortográfico/gramatical com IA |
| `src/components/inbox/message-actions.tsx` | delega o gatilho/menu de ações para `src/adapto/inbox/message-menu/` | botão de ação visível no mobile e menu acessível com rótulos em desktop/mobile |
| `src/components/inbox/conversation-list.tsx` | o chip "Janela fechando" some quando a janela está desligada | filtro que nunca enche parece defeito |
| `src/app/(dashboard)/dashboard-shell.tsx` | `<OneSignalIdentity />` + `<RealtimeBusProvider>` | amarrar o aparelho no OneSignal e consolidar todas as subscriptions Realtime em 1 canal por aba |
| `src/hooks/use-realtime.ts`, `src/hooks/use-total-unread.ts`, `src/hooks/use-browser-notifications.ts` | consome `useRealtimeBus()` quando montado sob o provider (mantendo fallback standalone) | reduz de 5 para 2 listeners `postgres_changes` por aba, cortando reavaliação repetida de RLS |
| `src/components/inbox/message-media.tsx` | estabiliza `src` inicial em `<audio>` / `<video>` montados | impede reinício da reprodução quando o espelhamento assíncrono troca `media_url` em background |
| `src/app/api/whatsapp/config/route.ts` | `invalidateWhatsappConfigCache()` em POST e DELETE | invalida o cache de 60s da config WhatsApp usada no caminho quente do webhook |
| `src/components/layout/sidebar.tsx` | item `/errors` (admin/owner) + badge `useOpenErrorCount` | expõe a Central de Erros no painel com alerta de falhas em aberto |
| `src/app/api/whatsapp/webhook/route.ts`, `src/lib/whatsapp/send-message.ts` | chama `ensureInboundDeal` em mensagens recebidas e `advanceDealOnAgentReply` em respostas do atendente | alimenta e avança o pipeline automaticamente sem duplicar cards |
| `src/app/(dashboard)/pipelines/page.tsx`, `src/components/pipelines/pipeline-settings.tsx`, `src/components/pipelines/deal-card.tsx`, `src/components/pipelines/deal-form.tsx`, `src/components/inbox/contact-sidebar.tsx` | configura entrada/avanço no modal do pipeline, cards ativos com Realtime + prévia/não lidas/Abrir chat (`/inbox?c=...`) e seletor rápido de etapa na Inbox | delega UI e lógica para `src/adapto/pipeline-intake/` |
| `Dockerfile` | `ARG`/`ENV` trocados de `NEXT_PUBLIC_VAPID_PUBLIC_KEY` para `NEXT_PUBLIC_ONESIGNAL_APP_ID` | `NEXT_PUBLIC_*` é inlinado em build time |
| `docker-compose.yml` | mesmo build arg, idem | idem |
| `.env.local.example` | bloco VAPID substituído pelo bloco OneSignal | documenta as variáveis novas sem valores reais |

Total: **~25 linhas**. Vale conferir com:

```bash
git diff --stat upstream/main...main -- . ':(exclude)src/adapto' ':(exclude)messages'
```

Os dicionários em `messages/*.json` também são arquivos do upstream, mas a edição
é aditiva: cada um ganha um bloco `Settings.waha` novo, sem tocar em chave
existente. Conflito ali só acontece se o upstream reescrever a árvore inteira.

O módulo `messaging-window` segue a mesma ideia: ganha `Settings.messagingWindow`
e a chave `Inbox.sessionTimer.noWindow`.

## Módulos

| Diretório | O que resolve |
| --- | --- |
| `contact-sync/` | nome e foto de contato importados do WhatsApp |
| `inbox/` | sino de não-lidas, status da conversa, resumos |
| `waha-connection/` | painel de conexão, QR, reconexão, métricas |
| `waha-lid/` | extração inline GOWS/Baileys + cache local `waha_lid_map` + retry/diagnóstico de conversão de LID |
| `system-errors/` | registro de falhas de integração/webhook (`adapto_system_errors`), reprocessamento e Central de Erros (`/errors`) |
| `waha-interactive/` | botões/lista nativos com fallback para enquete |
| `messaging-window/` | interruptor da janela de 24h da Meta |
| `onesignal/` | push com o app fechado: init do SDK, `login(external_id)`, estado da inscrição |
| `push/` | o card de notificações e o ENVIO no servidor (agora via API REST do OneSignal) |
| `pwa/` | instalação guiada, manifest, tela offline, `public/sw.js` |
| `notifications/` | painel de Configurações → Notificações, som, alerta na aba |
| `webhook-perf/` | deduplicação TTL de eventos WAHA, cache de `whatsapp_config`, rastreamento de prompt interativo, lookup combinado contato+conversa e telemetria `[waha-perf]` |
| `realtime/` | barramento único de Supabase Realtime por aba (`RealtimeBusProvider`) com filtro `account_id` e cache de nome de contato |
| `pipeline-intake/` | entrada automática de mensagens recebidas no pipeline (sem duplicar e ignorando grupos), avanço ao responder, Realtime no Kanban, cards ativos e seletor rápido de etapa na Inbox |

## Servidor e cliente

Regra prática: **segredo nunca chega ao navegador.**

- `WAHA_URL` / `WAHA_API_KEY` são lidos só em código de servidor
  (`src/adapto/**/server/**` e rotas de API). Em componente `'use client'`, nunca.
- O componente de UI fala com as rotas `/api/adapto/...`, e a rota fala com o WAHA.
  O navegador recebe apenas o que a tela precisa mostrar (status, telefone, QR em
  base64), nunca a credencial.
- O QR é a exceção que parece segredo e não é: é um token de pareamento de uso
  único e curto. Ainda assim, ele trafega só pela rota autenticada, nunca embutido
  em HTML renderizado no servidor nem em log.

## Testes

A lógica pura (traduzir status do WAHA em mensagem para o usuário, decidir o que
mostrar) fica separada do I/O justamente para ser testável sem rede:

```bash
npx vitest run src/adapto
```

Arquivos `*.test.ts` ao lado do módulo, no padrão do upstream.
