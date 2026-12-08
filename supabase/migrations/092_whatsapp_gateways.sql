CREATE TABLE public.whatsapp_gateways (
  account_id uuid PRIMARY KEY REFERENCES public.accounts(id) ON DELETE CASCADE,
  active_gateway text CHECK (active_gateway IN ('waha', 'astracalls')),
  astra_session_id text UNIQUE,
  provisioning_until timestamptz,
  switched_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  switched_at timestamptz,
  CHECK (active_gateway IS DISTINCT FROM 'astracalls' OR astra_session_id IS NOT NULL)
);

ALTER TABLE public.whatsapp_gateways ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.whatsapp_gateways FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.whatsapp_gateways TO service_role;

CREATE TABLE public.astracalls_webhook_deliveries (
  session_id text NOT NULL REFERENCES public.whatsapp_gateways(astra_session_id) ON DELETE CASCADE,
  delivery_id text NOT NULL,
  payload jsonb,
  received_at timestamptz NOT NULL DEFAULT now(),
  claimed_until timestamptz,
  processed_at timestamptz,
  PRIMARY KEY (session_id, delivery_id)
);

ALTER TABLE public.astracalls_webhook_deliveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.astracalls_webhook_deliveries FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.astracalls_webhook_deliveries TO service_role;

CREATE FUNCTION public.activate_whatsapp_gateway(
  p_account_id uuid,
  p_user_id uuid,
  p_gateway text,
  p_phone text,
  p_session_id text,
  p_encrypted_placeholder text
) RETURNS boolean
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_config_phone text;
BEGIN
  IF p_gateway IS NULL OR p_gateway NOT IN ('waha', 'astracalls') OR p_phone IS NULL OR p_phone !~ '^[0-9]{8,15}$' THEN
    RETURN false;
  END IF;

  INSERT INTO public.whatsapp_gateways (account_id) VALUES (p_account_id)
  ON CONFLICT (account_id) DO NOTHING;

  PERFORM 1 FROM public.whatsapp_gateways
    WHERE account_id = p_account_id
      AND (p_gateway = 'waha' OR astra_session_id = p_session_id)
    FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  INSERT INTO public.whatsapp_config (account_id, user_id, phone_number_id, access_token, status, connected_at)
  VALUES (p_account_id, p_user_id, p_phone, p_encrypted_placeholder, 'connected', now())
  ON CONFLICT (account_id) DO NOTHING;

  SELECT phone_number_id INTO v_config_phone
    FROM public.whatsapp_config WHERE account_id = p_account_id FOR UPDATE;
  IF v_config_phone IS DISTINCT FROM p_phone THEN
    RETURN false;
  END IF;

  UPDATE public.whatsapp_gateways
    SET active_gateway = p_gateway, switched_by = p_user_id, switched_at = now()
    WHERE account_id = p_account_id AND active_gateway IS DISTINCT FROM p_gateway;
  RETURN true;
END
$$;

REVOKE ALL ON FUNCTION public.activate_whatsapp_gateway(uuid, uuid, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.activate_whatsapp_gateway(uuid, uuid, text, text, text, text) TO service_role;
