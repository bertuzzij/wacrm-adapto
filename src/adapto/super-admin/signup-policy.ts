// ============================================================
// Política de cadastro público (/signup).
//
// Padrão: DESABILITADO (false). Novas instituições nascem apenas
// pelo painel do Super Admin (/super-admin), e membros entram via
// cadastro interno feito pelo Admin/Owner da instituição.
//
// Para reabilitar temporariamente em ambiente de desenvolvimento,
// defina ALLOW_PUBLIC_SIGNUP=true e NEXT_PUBLIC_ALLOW_PUBLIC_SIGNUP=true.
// ============================================================

export function isPublicSignupAllowedServer(): boolean {
  return process.env.ALLOW_PUBLIC_SIGNUP?.trim().toLowerCase() === 'true';
}

export function isPublicSignupAllowedClient(): boolean {
  return (
    process.env.NEXT_PUBLIC_ALLOW_PUBLIC_SIGNUP?.trim().toLowerCase() === 'true'
  );
}
