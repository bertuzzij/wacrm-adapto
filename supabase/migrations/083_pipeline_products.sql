-- ============================================================
-- Pipeline Products Catalog & Deal Line Items
--
-- Adds:
--   1. `products` — reusable account-level product catalog.
--   2. `deal_products` — line items linked to a deal with
--      snapshot name, quantity, and adjustable unit_price.
--   3. Automatic trigger recomputing `deals.value` whenever
--      line items are inserted, updated, or deleted.
--   4. RLS policies using `is_account_member` + Realtime.
--
-- Idempotent: safe to run multiple times.
-- ============================================================

-- 1. Account-level product catalog
CREATE TABLE IF NOT EXISTS products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  description TEXT,
  unit_price NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (unit_price >= 0),
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_products_account_active
  ON products (account_id, active, name);

ALTER TABLE products ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS products_select ON products;
CREATE POLICY products_select ON products
  FOR SELECT USING (is_account_member(account_id));

DROP POLICY IF EXISTS products_insert ON products;
CREATE POLICY products_insert ON products
  FOR INSERT WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS products_update ON products;
CREATE POLICY products_update ON products
  FOR UPDATE USING (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS products_delete ON products;
CREATE POLICY products_delete ON products
  FOR DELETE USING (is_account_member(account_id, 'agent'));

-- 2. Deal line items (products linked to a deal)
CREATE TABLE IF NOT EXISTS deal_products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  deal_id UUID NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
  product_id UUID REFERENCES products(id) ON DELETE SET NULL,
  product_name TEXT NOT NULL,
  quantity NUMERIC(10,2) NOT NULL DEFAULT 1 CHECK (quantity > 0),
  unit_price NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (unit_price >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_deal_products_deal_id
  ON deal_products (deal_id);

CREATE INDEX IF NOT EXISTS idx_deal_products_account_id
  ON deal_products (account_id);

ALTER TABLE deal_products ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS deal_products_select ON deal_products;
CREATE POLICY deal_products_select ON deal_products
  FOR SELECT USING (is_account_member(account_id));

DROP POLICY IF EXISTS deal_products_insert ON deal_products;
CREATE POLICY deal_products_insert ON deal_products
  FOR INSERT WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS deal_products_update ON deal_products;
CREATE POLICY deal_products_update ON deal_products
  FOR UPDATE USING (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS deal_products_delete ON deal_products;
CREATE POLICY deal_products_delete ON deal_products
  FOR DELETE USING (is_account_member(account_id, 'agent'));

-- 3. Trigger to keep `deals.value` always in sync with `deal_products`
CREATE OR REPLACE FUNCTION recompute_deal_value_from_products()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_deal_id UUID;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_deal_id := OLD.deal_id;
  ELSE
    v_deal_id := NEW.deal_id;
  END IF;

  UPDATE deals
  SET
    value = COALESCE(
      (SELECT ROUND(SUM(quantity * unit_price)::numeric, 2) FROM deal_products WHERE deal_id = v_deal_id),
      0
    ),
    updated_at = NOW()
  WHERE id = v_deal_id;

  IF TG_OP = 'UPDATE' AND OLD.deal_id IS DISTINCT FROM NEW.deal_id THEN
    UPDATE deals
    SET
      value = COALESCE(
        (SELECT ROUND(SUM(quantity * unit_price)::numeric, 2) FROM deal_products WHERE deal_id = OLD.deal_id),
        0
      ),
      updated_at = NOW()
    WHERE id = OLD.deal_id;
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_recompute_deal_value_on_products ON deal_products;
CREATE TRIGGER trg_recompute_deal_value_on_products
  AFTER INSERT OR UPDATE OR DELETE ON deal_products
  FOR EACH ROW
  EXECUTE FUNCTION recompute_deal_value_from_products();

-- 4. Publish `deal_products` to Supabase Realtime (idempotent)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'deal_products'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE deal_products;
  END IF;
END $$;
