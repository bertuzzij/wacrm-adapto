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
| `src/components/inbox/message-composer.tsx` | `multiple` no input de imagem + delegação do preview multi-imagem para `src/adapto/inbox/multi-media/` + `<SpellcheckButton />` e `spellCheck={true}` + altura do campo calculada a partir do texto | anexos múltiplos, corretor ortográfico e espaço para revisar rascunhos longos na Inbox |
| `src/app/globals.css` | reutiliza as variáveis de modo dentro de `.copilot-dialog` e define os destaques do painel | inverte o modo de cor apenas no painel do Copilot |
| `src/components/inbox/message-actions.tsx` | delega o gatilho/menu de ações para `src/adapto/inbox/message-menu/` | botão de ação visível no mobile e menu acessível com rótulos em desktop/mobile |
| `src/components/inbox/conversation-list.tsx` | o chip "Janela fechando" some quando a janela está desligada | filtro que nunca enche parece defeito |
| `src/app/(dashboard)/dashboard-shell.tsx` | `<OneSignalIdentity />` + `<RealtimeBusProvider>` | amarrar o aparelho no OneSignal e consolidar todas as subscriptions Realtime em 1 canal por aba |
| `src/hooks/use-realtime.ts`, `src/hooks/use-total-unread.ts`, `src/hooks/use-browser-notifications.ts` | consome `useRealtimeBus()` quando montado sob o provider (mantendo fallback standalone) | reduz de 5 para 2 listeners `postgres_changes` por aba, cortando reavaliação repetida de RLS |
| `src/components/inbox/message-media.tsx` | estabiliza `src` inicial em `<audio>` / `<video>` montados | impede reinício da reprodução quando o espelhamento assíncrono troca `media_url` em background |
| `src/app/api/whatsapp/config/route.ts` | `invalidateWhatsappConfigCache()` em POST e DELETE | invalida o cache de 60s da config WhatsApp usada no caminho quente do webhook |
| `src/components/layout/sidebar.tsx` | item `/errors` (admin/owner) + badge `useOpenErrorCount` + filtro por `useEntitlements().hasModule` + link `/settings` | expõe Central de Erros e aplica liberações de módulos na navegação |
| `src/components/layout/header.tsx` | link do menu de usuário apontando para `/settings` | evita redirecionar agentes para aba exclusiva de admin |
| `src/components/settings/settings-sections.ts`, `settings-rail.tsx`, `settings-overview.tsx`, `src/app/(dashboard)/settings/page.tsx` | `notifications` em `account` + `canAccessSettingsSection` (grupo `workspace` restrito a admin/owner; `deals`/`templates`/`api` condicionados ao plano) | impede acesso de agentes/visualizadores a Espaço de trabalho e oculta abas de módulos bloqueados |
| `src/app/(dashboard)/dashboard-shell.tsx` | `<OneSignalIdentity />` + `<RealtimeBusProvider>` + `<EntitlementsProvider>` + `<ModuleRouteGuard>` | amarrar OneSignal, consolidar Realtime e bloquear URLs diretas de módulos desabilitados |
| `src/app/(dashboard)/dashboard/page.tsx`, `src/components/dashboard/*` | ocultação condicional de cards/KPIs/atalhos de Pipelines, Disparos, Automações, Fluxos, IA e Templates | mantém o Painel coerente com o plano contratado |
| `src/components/inbox/*`, `src/components/contacts/contact-detail-view.tsx` | ocultação condicional de Negócios (`pipelines`), Templates (`templates`) e recursos de IA (`ai_agents`) | remove botões/abas de módulos desabilitados na Inbox e em Contatos |
| `src/middleware.ts`, `src/app/(auth)/login/page.tsx`, `src/app/(auth)/signup/page.tsx` | bloqueio de `/signup` por padrão via `isPublicSignupAllowed*()` | instituições nascem somente pelo Super Admin (`/super-admin`) |
| `src/lib/auth/account.ts`, `src/lib/auth/api-context.ts`, `src/lib/webhooks/deliver.ts`, APIs modulares e `webhook/route.ts` | `requireModule` / `accountHasModule` + suporte a `ModuleDisabledError` (403) | defesa em profundidade server-side para APIs, API v1, crons e webhooks |
| `src/app/api/whatsapp/webhook/route.ts`, `src/lib/whatsapp/send-message.ts`, `src/lib/flows/meta-send.ts`, `src/lib/automations/meta-send.ts` | chama `ensureInboundDeal` em mensagens recebidas, `advanceDealOnBotReply` em respostas de IA/Flows/Automações e `advanceDealOnAgentReply` apenas quando agente humano autenticado responde no CRM | alimenta e avança o pipeline separando atendimento automático vs humano sem duplicar cards |
| `src/app/(dashboard)/pipelines/page.tsx`, `src/components/pipelines/pipeline-settings.tsx`, `src/components/pipelines/deal-card.tsx`, `src/components/pipelines/deal-form.tsx`, `src/components/inbox/contact-sidebar.tsx` | configura entrada/avanço no modal do pipeline, cards ativos com Realtime + prévia/não lidas/Abrir chat (`/inbox?c=...`) e seletor rápido de etapa na Inbox | delega UI e lógica para `src/adapto/pipeline-intake/` |
| `src/app/(dashboard)/contacts/page.tsx`, `src/components/contacts/import-modal.tsx` | adiciona `<ExportContactsButton />` no cabeçalho de Contatos e `<ImportTemplateButton />` no modal de importação | exportação CSV de contatos (respeitando filtros) e download de modelo CSV prontos em `src/adapto/contacts/` |
| `src/components/layout/sidebar.tsx`, `src/components/layout/header.tsx`, `src/middleware.ts` | registra rota core `/agenda` (`Sidebar.agenda` / `Header.agenda` + `protectedPaths`) | expõe e protege a Agenda unificada na navegação principal |
| `src/types/index.ts`, `src/app/(dashboard)/notifications/page.tsx` | amplia `NotificationType` (`agenda_reminder`, `scheduled_message_failed`), ícones e navegação para `/agenda` | exibe e direciona lembretes da Agenda e falhas de envio agendado |
| `src/app/api/whatsapp/webhook/route.ts` | chama `cancelScheduledMessagesOnInboundReply()` em mensagens recebidas (não backfill) | cancela automaticamente mensagens agendadas com `cancel_on_reply=true` quando o cliente responde antes |
| `src/components/inbox/message-composer.tsx`, `src/components/inbox/message-thread.tsx`, `src/components/inbox/contact-sidebar.tsx` | `<InboxScheduleButton />`, `<ConversationScheduledBanner />` e `<ContactAgendaPanel />` | agendar texto/mídia direto da Inbox, gerenciar pendências na conversa e ver/criar compromissos no painel do contato |
| `src/components/layout/sidebar.tsx`, `src/components/layout/header.tsx`, `src/middleware.ts` | registra rota core `/tasks` (`Sidebar.tasks` + badge `useOpenTaskCount` / `Header.tasks` + `protectedPaths`) | expõe e protege a aba de Tarefas na navegação principal |
| `src/types/index.ts`, `src/app/(dashboard)/notifications/page.tsx` | amplia `NotificationType` (`task_reminder`, `task_assigned`), ícone e navegação para `/tasks` | exibe e direciona lembretes e atribuições de tarefas |
| `src/components/inbox/contact-sidebar.tsx`, `src/components/inbox/message-actions.tsx`, `src/components/inbox/message-thread.tsx` | `<ContactTasksPanel />` na barra lateral + ação `Criar tarefa` no menu de mensagem com `<TaskDialog />` | criar/acompanhar tarefas direto do chat ou de uma mensagem específica (incluindo encaminhamento para outro lead) |
| `src/app/(dashboard)/inbox/page.tsx`, `src/components/inbox/contact-sidebar.tsx` | passa `conversation={activeConversation}` e monta `<ConversationSummaryPanel />` (condicionado a `ai_agents`) | resumo estruturado de conversa com IA na barra lateral do lead, salvo por conversa e compartilhado com a equipe |
| `src/app/(dashboard)/agents/page.tsx`, `src/app/api/whatsapp/webhook/route.ts`, `src/components/inbox/message-thread.tsx` | aba `orchestration` (`<AiOrchestrationWorkspace />` + `<OrchestratedPlayground />`), hook `dispatchInboundToAiOrchestrator()` antes do auto-reply legado e `<ConversationAiAgentBar />` na Inbox | orquestração multi-agente de IA, regras de roteamento (intenção/palavras-chave/tags), fallback em 4 níveis e troca de especialista |
| `src/middleware.ts`, `src/components/layout/sidebar.tsx`, `src/components/layout/header.tsx`, `src/components/settings/settings-sections.ts`, `src/app/(dashboard)/settings/page.tsx` | registra rota isolada `/instagram` + badge `useInstagramPendingCount` + aba `channels` em Configurações (`<ChannelsSettingsPanel />`) | canal Instagram (DMs e comentários humanos via Composio OAuth) totalmente isolado do fluxo e tabelas do WhatsApp |
| `src/lib/whatsapp/meta-api.ts`, `send-message.ts`, `broadcast-core.ts`, `src/lib/ai/auto-reply.ts`, `src/lib/automations/meta-send.ts`, `src/lib/flows/meta-send.ts`, `src/app/api/whatsapp/*`, `src/components/settings/whatsapp-config.tsx`, `src/middleware.ts` | resolve gateway ativo por conta (`WAHA`, `AstraCalls` ou `Meta`), adiciona rota pública `/api/whatsapp/astracalls-webhook`, seletor `<WhatsAppGatewaySettings />` e suporte a mídia `astra_*` | permite operar WAHA e AstraCalls lado a lado por conta, preservando histórico e isolamento entre contas |
| `Dockerfile` | `ARG`/`ENV` trocados de `NEXT_PUBLIC_VAPID_PUBLIC_KEY` para `NEXT_PUBLIC_ONESIGNAL_APP_ID` | `NEXT_PUBLIC_*` é inlinado em build time |
| `docker-compose.yml` | mesmo build arg, idem | idem |
| `.env.local.example` | bloco VAPID substituído pelo bloco OneSignal | documenta as variáveis novas sem valores reais |
| `src/components/inbox/contact-sidebar.tsx` | `<ContactSidebarTabs>` envolvendo o conteúdo existente + `useLeadFieldsCatalog` | abas "Contato" / "Dados do lead" na barra lateral; sem catálogo cadastrado, devolve o layout antigo |
| `src/components/contacts/contact-detail-view.tsx` | a aba "Campos personalizados" delega ao `<LeadFieldsPanel>`; o formulário de texto livre foi removido | um único controle por tipo nos dois lugares, em vez de texto livre aqui e lista/data na Inbox |
| `src/components/settings/custom-fields-settings.tsx` | o cartão renderiza `<LeadFieldsSettings>` | um só editor de catálogo (Contatos, Campos e tags e Dados do lead) |
| `src/components/settings/settings-sections.ts`, `src/app/(dashboard)/settings/page.tsx` | seção `lead-fields` + import + entrada no mapa `panel` | registra Configurações → Dados do lead (grupo `workspace`, admin/owner) |
| `src/app/(dashboard)/pipelines/page.tsx`, `src/components/inbox/contact-sidebar.tsx`, `src/components/contacts/contact-detail-view.tsx`, `src/lib/dashboard/queries.ts` | filtro `.is('archived_at', null)` em toda leitura de quadro | card arquivado pela limpeza diária some do Kanban e das listas — é isso que faz a coluna "Atendidos" amanhecer limpa |
| `src/components/pipelines/pipeline-settings.tsx` | `<CleanupSettings>` + `cleanupDraft` no `update` do pipeline | liga a limpeza diária por pipeline (etapa + horas) |
| `src/components/layout/sidebar.tsx`, `header.tsx`, `src/middleware.ts`, `src/adapto/entitlements/modules.ts` | rota `/reports` (nav + título + protectedPaths + prefixo de módulo `pipelines`) | expõe e protege a aba de Relatórios, herdando o gate do funil |
| `src/instrumentation.ts` | `startPipelineArchiveScheduler()` | inicia a varredura de arquivamento junto da Agenda |
| `src/types/index.ts` | `deals.archived_at` / `archived_from_stage_id` e `pipelines.auto_archive_*` | espelha as colunas da 097 |
| `supabase/ci/verify-schema.sql`, `src/lib/auth/redeem-invitation-migration.test.ts` | asserções da 097 + allowlist da tabela derivada | CI pega migração que aplica limpo e não faz nada |
| `src/app/(dashboard)/dashboard/page.tsx` | `<Tabs>` em volta do conteúdo existente + `<InsightsResults />` na aba Resultados | expõe a aba de indicadores estratégicos sem montar o funil em toda visita ao Painel |
| `src/components/inbox/message-composer.tsx` | `<FlowRunPicker />` no menu "+" (chave i18n `runFlow`), condicionado a `hasModule("flows")` | dispara um fluxo pronto (pacote de texto + áudio + vídeo) na conversa aberta, em vez de anexar arquivo por arquivo |
| `src/components/flows/flow-canvas.tsx`, `flow-builder.tsx` | o painel Gatilho + Nó de entrada e a seção "Mostrar avançado" saem de `flow-builder.tsx` para `<FlowTriggerPanel>`/`<FlowEntryPicker>` (`flow-level-panels.tsx`) e `<NodeAdvancedSection>` (`forms/advanced-section.tsx`); o canvas monta os dois (painel flutuante + dentro do side-sheet) e o side-sheet vira não-modal | paridade real entre Canvas e Lista: dá para trocar o gatilho e ver o erro do nó sem alternar de aba, e dá para clicar em outro nó com o painel aberto (antes o backdrop modal engolia o clique) |
| `src/components/ui/sheet.tsx` | prop aditiva `showOverlay` (default `true`) | um painel lado-a-lado que deve ficar aberto enquanto o usuário trabalha atrás dele não pode ter backdrop modal |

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
| `entitlements/` | motor de planos (`basic`/`intermediate`/`complete`) + overrides por módulo, guard de rotas, contexto React e cache server-side |
| `super-admin/` | autenticação isolada por cookie HMAC (`SUPER_ADMIN_*`), política de bloqueio de `/signup` e console `/super-admin` |
| `pipeline-intake/` | entrada automática de mensagens recebidas no pipeline (sem duplicar e ignorando grupos), avanço ao responder, Realtime no Kanban, cards ativos e seletor rápido de etapa na Inbox |
| `pipeline-products/` | catálogo de produtos da conta, itens vinculados ao negócio (`deal_products`) com recálculo automático de `deals.value` via trigger SQL, chips nos cards, botão Editar e faturamento em "Ganhos neste mês" |
| `agenda/` | agenda unificada (`/agenda`: compromissos + tarefas datadas + mensagens agendadas), envio programado de texto/mídia com recorrência e cancelamento ao responder, lembretes internos/Push e WhatsApp para clientes, disparador automático via `src/instrumentation.ts` + `/api/adapto/agenda/cron` |
| `tasks/` | módulo core de Tarefas (`/tasks`: lista priorizada Hoje/Programadas/Sem prazo/Concluídas + cards de categoria), encaminhamento de itens para outro lead, vínculo com chats/mensagens/mensagens agendadas/compromissos/negócios, checklist interno, lembretes internos/Push e painel na Inbox |
| `ai-orchestration/` | orquestração multi-agente de IA na aba **Roteamento & Agentes** (`/agents`): especialistas com prompt/modelo/KB filtrada próprios, regras priorizadas (intenção IA, palavras-chave, tags) para IA ou humano, política de fallback em 4 níveis (sem match, handoff, limite e erro com modelo reserva), Playground com trace e seletor na Inbox |
| `channels/` & `instagram/` | fundação multi-channel via Composio OAuth (`adapto_channel_connections`, `adapto_contact_identities`) e seção dedicada `/instagram` para DMs e comentários com atendimento humano, 100% isolada das tabelas e fluxos do WhatsApp |
| `whatsapp-gateways/` | seleção e operação de gateways de WhatsApp por conta (`WAHA` e `AstraCalls` lado a lado), cliente AstraCalls, verificação Standard Webhooks HMAC-SHA256, deduplicação durável, normalização de eventos e painel de seleção em Configurações → WhatsApp |
| `lead-fields/` | "Dados do lead": campos personalizados tipados (texto, número, moeda, data, lista, múltipla escolha, sim/não, telefone, e-mail, link) com seção, ordem e arquivamento; aba na barra lateral da Inbox, ficha do contato e editor em Configurações → Dados do lead |
| `pipeline-reports/` | Relatórios do pipeline (`/reports`): histórico de etapas por negócio (`adapto_deal_stage_events`, migration 097), volume e tempo por etapa, ranking por atendente, desfecho e lista exportável em CSV; a limpeza diária arquiva cards parados na etapa escolhida e eles continuam no relatório |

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
