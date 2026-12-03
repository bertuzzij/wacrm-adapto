-- ============================================================
-- 074_revoke_anon_admin_rpcs.sql
--
-- Fecha o EXECUTE de `anon` nas RPCs administrativas do schema
-- de contas/membros. Achado da auditoria de 19-25/11/2026:
-- todas estas funcoes sao SECURITY DEFINER e tinham EXECUTE
-- para `anon` no ACL (prova: pg_proc.proacl / has_function_privilege,
-- snapshot em Shared/databases/wacrm-rpc-acl-antes-20261125.json).
--
-- POR QUE NAO QUEBRA O APP (mapeado no codigo em 25/11/2026):
--
--   admin_set_user_password / admin_create_member
--     Chamadas SOMENTE por SQL direto como role `postgres`
--     (src/app/api/admin/users/* via withServiceDb, apos sessao
--     owner + escopo + rate limit). Nunca via cliente anon.
--
--   set_member_role / remove_account_member /
--   transfer_account_ownership / redeem_invitation
--     Chamadas via supabase.rpc() com SESSAO do usuario
--     (role `authenticated`). O `EXECUTE` de authenticated
--     fica intacto.
--
--   peek_invitation fica DE FORA de proposito: a pagina
--   /join/<token> consulta o convite antes do login (route
--   comentarios em 019_invitation_rpcs.sql e peek/route.ts).
--   E leitura por hash de token com rate limit por IP.
--
-- ROLLBACK (reconceder exatamente o estado anterior):
--   GRANT EXECUTE ON FUNCTION public.admin_set_user_password(TEXT, TEXT) TO anon;
--   GRANT EXECUTE ON FUNCTION public.admin_create_member(TEXT, TEXT, TEXT, UUID, TEXT) TO anon;
--   GRANT EXECUTE ON FUNCTION public.transfer_account_ownership(UUID) TO anon;
--   GRANT EXECUTE ON FUNCTION public.set_member_role(UUID, account_role_enum) TO anon;
--   GRANT EXECUTE ON FUNCTION public.remove_account_member(UUID) TO anon;
--   GRANT EXECUTE ON FUNCTION public.redeem_invitation(TEXT) TO anon;
-- ============================================================

REVOKE EXECUTE ON FUNCTION public.admin_set_user_password(TEXT, TEXT) FROM anon;
REVOKE EXECUTE ON FUNCTION public.admin_create_member(TEXT, TEXT, TEXT, UUID, TEXT) FROM anon;
REVOKE EXECUTE ON FUNCTION public.transfer_account_ownership(UUID) FROM anon;
REVOKE EXECUTE ON FUNCTION public.set_member_role(UUID, account_role_enum) FROM anon;
REVOKE EXECUTE ON FUNCTION public.remove_account_member(UUID) FROM anon;
REVOKE EXECUTE ON FUNCTION public.redeem_invitation(TEXT) FROM anon;
