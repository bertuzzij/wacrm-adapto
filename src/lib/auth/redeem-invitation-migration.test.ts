import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const migrationsDir = join(process.cwd(), "supabase", "migrations");

const migrations = readdirSync(migrationsDir)
  .filter((name) => name.endsWith(".sql"))
  .sort()
  .map((name) => ({ name, sql: readFileSync(join(migrationsDir, name), "utf8") }));

const tablesWithoutDomainData = new Set([
  "profiles",
  "account_invitations",
  "member_presence",
  "pending_message_statuses",
  // Inscrições de Web Push são POR APARELHO, não dado de negócio. Entrar numa
  // conta compartilhada apaga a conta pessoal antiga (e o CASCADE leva as
  // inscrições junto), o que é o comportamento certo: o aparelho passa a
  // pertencer à conta nova e o usuário reativa o aviso lá. Bloquear a
  // migração por causa de uma inscrição de push seria hostil — o usuário
  // ficaria preso na conta antiga por causa de uma permissão de navegador.
  "push_subscriptions",
  // Tabelas operacionais/cache/log do adaptador WAHA (com ON DELETE CASCADE):
  // não representam dados de negócio do usuário e não devem bloquear a
  // migração de conta ao aceitar um convite.
  "waha_call_cooldowns",
  "waha_lid_map",
  "adapto_system_errors",
  // Plano/módulos da conta (com ON DELETE CASCADE): metadado de licença,
  // não dado de negócio do usuário.
  "adapto_account_entitlements",
  // Catálogo e itens de produtos do pipeline (ON DELETE CASCADE): `deal_products`
  // só existe vinculado a `deals` (que já é verificado em `redeem_invitation`),
  // e `products` é catálogo auxiliar sem impedir migração de conta pessoal.
  "products",
  "deal_products",
  // Agenda e mensagens agendadas do módulo Adapto (ON DELETE CASCADE):
  // `adapto_scheduled_messages` exige `contact_id` (já verificado via `contacts`),
  // e eventos de agenda de uma conta pessoal vazia não devem bloquear o aceite
  // de convite para uma conta compartilhada.
  "adapto_agenda_events",
  "adapto_scheduled_messages",
  "adapto_tasks",
  // Histórico de etapas do negócio (ON DELETE CASCADE): é dado DERIVADO de
  // `deals` (que já é verificado antes da exclusão), não uma entidade de
  // negócio independente. Um evento sem o negócio não tem significado.
  "adapto_deal_stage_events",
]);

function accountScopedTables(): Set<string> {
  const tables = new Set<string>();
  const accountForeignKey = /\baccount_id\s+uuid\b[^,;]*references\s+(?:public\.)?accounts\s*\(\s*id\s*\)/i;
  const tableName = /(?:create\s+table(?:\s+if\s+not\s+exists)?|alter\s+table)\s+(?:public\.)?(\w+)/i;
  for (const { sql } of migrations) {
    for (const statement of sql.split(";")) {
      if (!accountForeignKey.test(statement)) continue;
      const match = statement.match(tableName);
      if (match) tables.add(match[1].toLowerCase());
    }
  }
  return tables;
}

function latestFunctionBody(functionName: string): string {
  const header = new RegExp(`create\\s+or\\s+replace\\s+function\\s+public\\.${functionName}\\s*\\(`, "i");
  const latest = migrations.filter(({ sql }) => header.test(sql)).at(-1);
  if (!latest) throw new Error(`${functionName} is not defined in any migration`);
  const start = latest.sql.search(header);
  const bodyStart = latest.sql.indexOf("$$", start);
  const bodyEnd = latest.sql.indexOf("$$", bodyStart + 2);
  return latest.sql.slice(bodyStart + 2, bodyEnd);
}

describe("redeem_invitation migration", () => {
  const body = latestFunctionBody("redeem_invitation");

  it("finds the account-scoped tables it is meant to guard", () => {
    const tables = accountScopedTables();
    expect(tables).toContain("contacts");
    expect(tables).toContain("api_keys");
    expect(tables).toContain("quick_replies");
  });

  it("checks every account-scoped table for data before deleting the old account", () => {
    const missing = [...accountScopedTables()]
      .filter((table) => !tablesWithoutDomainData.has(table))
      .filter((table) => !new RegExp(`from\\s+${table}\\s+where\\s+account_id\\s*=\\s*v_old_account_id`, "i").test(body));
    expect(missing).toEqual([]);
  });

  it("refuses when the old account has other members", () => {
    expect(body).toMatch(/from\s+profiles\s+where\s+account_id\s*=\s*v_old_account_id\s+and\s+user_id\s*<>\s*v_caller_id/i);
  });
});

describe("member RPC migrations", () => {
  it.each(["set_member_role", "remove_account_member", "transfer_account_ownership"])(
    "%s locks the caller and target profiles in user_id order",
    (functionName) => {
      expect(latestFunctionBody(functionName)).toMatch(
        /from\s+profiles\s+where\s+user_id\s+in\s*\(\s*auth\.uid\(\),\s*p_\w+\s*\)\s+order\s+by\s+user_id\s+for\s+update/i,
      );
    },
  );
});
