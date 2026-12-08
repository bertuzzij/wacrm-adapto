# `lead-fields` — Dados do lead

Campos personalizados **tipados** de contato, com seção e ordem, exibidos numa aba
da barra lateral da Inbox e na ficha do contato.

## Por que reaproveita `custom_fields`

O catálogo mora em `custom_fields` (tabela do upstream) e os valores em
`contact_custom_values`. Não é uma tabela paralela de propósito:

- a RLS já é exatamente a regra de negócio pedida — **admin escreve o catálogo,
  agente escreve os valores**;
- filtro de disparo (`fetchCustomFieldContactIds`), variáveis de template,
  ação de automação "Atualizar campo do contato" e exportação CSV continuam
  enxergando os campos novos sem alteração;
- dois catálogos de campo de contato viram bug de produto: o admin cadastra num
  e o agente não acha no outro.

A migration `096_lead_fields.sql` só acrescenta metadados (`section`,
`sort_order`, `is_required`, `is_active`, `show_in_inbox`, `placeholder`,
`help_text`, `applies_to`) e normaliza `field_type` nulo para `text`.

`field_type` **não** ganhou CHECK: é coluna do upstream e uma constraint fecharia
a porta para tipos que ele venha a usar. A validação vive em `rules.ts` e é
tolerante — tipo desconhecido cai em `text`.

## Arquivar, não excluir

Excluir um `custom_fields` apaga, em cascata, o valor de **todos** os contatos.
Por isso o caminho normal é `is_active = false`:

- some do painel do agente (`selectVisibleFields` filtra);
- os valores continuam guardados;
- "Restaurar" reativa.

A exclusão definitiva existe na tela de Configurações, apenas na lista de
arquivados, e **conta os valores** antes de agir.

## Arquivos

| Arquivo | Papel |
| --- | --- |
| `types.ts` | tipos do domínio (`LeadField`, escopos, grupos) |
| `rules.ts` | regras puras: ordenação, agrupamento, validação por tipo, plano de escrita, formatação |
| `rules.test.ts` | 36 testes das regras (sem I/O) |
| `use-lead-fields-catalog.ts` | conta campos ativos por conta, com cache; decide se a aba aparece |
| `components/lead-field-input.tsx` | **o** controle de um campo, por tipo — compartilhado entre Inbox e Contato |
| `components/lead-fields-panel.tsx` | carga, auto-save por campo, progresso, estados vazios |
| `components/sidebar-tabs.tsx` | casca de abas da barra lateral |
| `components/lead-fields-settings.tsx` | Configurações → Dados do lead (criar, reordenar, arquivar) |
| `components/lead-field-editor-dialog.tsx` | formulário de um campo |

## Auto-save

Cada campo grava no `blur` (ou na escolha, para lista/sim-não), via
`planSingleFieldWrite`. Não existe botão global "Salvar": numa ficha com 12
campos o agente esquece, e um save-tudo sobrescreve edição alheia em andamento.

O painel só mostra valores do contato **atual** (`stateIsForContact`): `load()`
roda num efeito, então sem essa checagem a troca de conversa exibiria por um
frame os dados do contato anterior — e um agente rápido poderia editar o campo
errado.

## Escopo `deal` (fase 2)

`applies_to` já aceita `'deal'` e o CHECK do banco está pronto. A ficha por
negócio usa o **mesmo** `LeadFieldsPanel` com `scope="deal"`; o que falta é a
tabela de valores por negócio e o seletor no editor.

## Ponto de extensão no upstream

Estes arquivos do upstream foram tocados (mínimo, e a regra do
`src/adapto/README.md` pede registro lá):

| Arquivo | Edição |
| --- | --- |
| `src/components/inbox/contact-sidebar.tsx` | 3 imports + `useLeadFieldsCatalog` + `<ContactSidebarTabs>` envolvendo o conteúdo existente |
| `src/components/contacts/contact-detail-view.tsx` | 1 import + a aba "Campos personalizados" delega ao `<LeadFieldsPanel>`; o formulário antigo de texto livre foi removido |
| `src/components/settings/custom-fields-settings.tsx` | o cartão passa a renderizar `<LeadFieldsSettings>` |
| `src/components/settings/settings-sections.ts` | seção `lead-fields` na lista + `SECTION_META` + ícone |
| `src/app/(dashboard)/settings/page.tsx` | 1 import + 1 entrada no mapa `panel` |
| `messages/{en,es,ko,pt}.json` | blocos aditivos `Inbox.sidebar.leadFields`, `Settings.leadFields`, `Settings.sections.lead-fields`, `Settings.tagsAndFields.openLeadFieldsEditor` |

A seção cai no grupo `workspace`, que `canAccessSettingsSection` já restringe a
admin/owner — agente e viewer não veem o editor.
