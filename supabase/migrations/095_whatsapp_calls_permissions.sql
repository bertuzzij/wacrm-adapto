REVOKE ALL ON public.adapto_whatsapp_calls FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.adapto_whatsapp_calls TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.adapto_whatsapp_calls TO service_role;
