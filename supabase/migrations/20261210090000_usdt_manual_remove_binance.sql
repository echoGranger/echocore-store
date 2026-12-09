-- Manual USDT top-ups (admin approves) and Binance Pay removed.
--  * The owner sets a TRC20 and/or BEP20 address in Admin > APIs > USDT and switches it on.
--  * Customers send USDT, then submit the network + transaction hash (receipt image optional).
--    The request waits for an admin, like manual ShamCash: never auto-cancelled, Telegram alert with
--    an explorer link, one hash can be credited only once (existing approved-txn unique index).
--  * 1 USDT is credited as $1. The customer pays the network fee.
--  * Binance Pay is switched off and its keys are cleared. binance_pay_orders stays for history.

-- 1. Settings ------------------------------------------------------------------------------------
ALTER TABLE public.store_settings
  ADD COLUMN IF NOT EXISTS usdt_manual_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS usdt_trc20_address text,
  ADD COLUMN IF NOT EXISTS usdt_bep20_address text;

ALTER TABLE public.store_settings DROP CONSTRAINT IF EXISTS store_settings_usdt_trc20_format;
ALTER TABLE public.store_settings ADD CONSTRAINT store_settings_usdt_trc20_format
  CHECK (usdt_trc20_address IS NULL OR usdt_trc20_address ~ '^T[1-9A-HJ-NP-Za-km-z]{33}$');
ALTER TABLE public.store_settings DROP CONSTRAINT IF EXISTS store_settings_usdt_bep20_format;
ALTER TABLE public.store_settings ADD CONSTRAINT store_settings_usdt_bep20_format
  CHECK (usdt_bep20_address IS NULL OR usdt_bep20_address ~ '^0x[0-9a-fA-F]{40}$');

COMMENT ON COLUMN public.store_settings.usdt_manual_enabled IS 'Show manual USDT top-up on the recharge page (needs at least one address).';
COMMENT ON COLUMN public.store_settings.usdt_trc20_address IS 'Store USDT address on TRON (TRC20).';
COMMENT ON COLUMN public.store_settings.usdt_bep20_address IS 'Store USDT address on BNB Smart Chain (BEP20).';

ALTER TABLE public.recharge_requests
  ADD COLUMN IF NOT EXISTS payment_network text;
COMMENT ON COLUMN public.recharge_requests.payment_network IS 'USDT network the customer used (TRC20 / BEP20).';

-- 2. Binance off -----------------------------------------------------------------------------------
UPDATE public.store_settings
   SET binance_enabled = false,
       binance_api_enabled = false,
       binance_api_key = NULL,
       binance_api_secret = NULL,
       binance_cert_sn = NULL,
       binance_merchant_id = NULL,
       binance_webhook_secret = NULL
 WHERE id = 1;

DROP FUNCTION IF EXISTS public.complete_recharge_from_binance_pay_order(text);

-- 3. Public payment config ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.usdt_manual_ready()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT COALESCE((
    SELECT usdt_manual_enabled
      AND (usdt_trc20_address IS NOT NULL OR usdt_bep20_address IS NOT NULL)
    FROM store_settings WHERE id = 1
  ), false);
$function$;
REVOKE ALL ON FUNCTION public.usdt_manual_ready() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.usdt_manual_ready() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_payment_methods()
 RETURNS json
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT json_build_object(
    'shamcash', COALESCE((
      SELECT CASE
        WHEN COALESCE(sam_wallet_mode, 'manual') = 'api' THEN
          sam_api_enabled
          AND sam_shamcash_wallet_identifier IS NOT NULL
          AND length(trim(sam_shamcash_wallet_identifier)) > 0
          AND sam_webhook_secret IS NOT NULL
          AND length(trim(sam_webhook_secret)) > 0
        ELSE shamcash_enabled
      END
      FROM store_settings WHERE id = 1
    ), false),
    'syriatel', COALESCE((
      SELECT CASE
        WHEN COALESCE(sam_wallet_mode, 'manual') = 'api' THEN
          sam_api_enabled
          AND sam_syriatel_wallet_identifier IS NOT NULL
          AND length(trim(sam_syriatel_wallet_identifier)) > 0
          AND sam_webhook_secret IS NOT NULL
          AND length(trim(sam_webhook_secret)) > 0
        ELSE syriatel_enabled
      END
      FROM store_settings WHERE id = 1
    ), false),
    'mastercard', COALESCE((SELECT mastercard_enabled FROM store_settings WHERE id = 1), false),
    'shamcashMerchantName', COALESCE((SELECT shamcash_merchant_name FROM store_settings WHERE id = 1), 'ECHOCORE Store'),
    'shamcashQrImageUrl', (SELECT shamcash_qr_image_url FROM store_settings WHERE id = 1),
    'shamcashPayCode', (SELECT shamcash_pay_code FROM store_settings WHERE id = 1),
    'syriatelQrImageUrl', (SELECT syriatel_qr_image_url FROM store_settings WHERE id = 1),
    'syriatelPayCode', (SELECT syriatel_pay_code FROM store_settings WHERE id = 1),
    'shamcashManualReady', COALESCE((
      SELECT shamcash_enabled
        AND shamcash_qr_image_url IS NOT NULL
        AND length(trim(shamcash_qr_image_url)) > 0
        AND shamcash_pay_code IS NOT NULL
        AND length(trim(shamcash_pay_code)) > 0
      FROM store_settings WHERE id = 1
    ), false),
    'syriatelManualReady', COALESCE((
      SELECT syriatel_enabled
        AND syriatel_qr_image_url IS NOT NULL
        AND length(trim(syriatel_qr_image_url)) > 0
        AND syriatel_pay_code IS NOT NULL
        AND length(trim(syriatel_pay_code)) > 0
      FROM store_settings WHERE id = 1
    ), false),
    'shamcashManualFallback', COALESCE((
        SELECT shamcash_manual_fallback
          AND shamcash_pay_code IS NOT NULL
          AND length(trim(shamcash_pay_code)) > 0
        FROM store_settings WHERE id = 1
      ), false),
    'usdtManual', public.usdt_manual_ready(),
    'usdtAddresses', COALESCE((
      SELECT jsonb_strip_nulls(jsonb_build_object('TRC20', usdt_trc20_address, 'BEP20', usdt_bep20_address))
      FROM store_settings WHERE id = 1 AND usdt_manual_enabled
    ), '{}'::jsonb),
    'rechargeMin', 1,
    'rechargeMax', 500,
    'shamcashConfigured', COALESCE((
      SELECT shamcash_enabled
        AND shamcash_api_token IS NOT NULL
        AND length(trim(shamcash_api_token)) > 0
      FROM store_settings WHERE id = 1
    ), false),
    'walletMode', COALESCE((SELECT sam_wallet_mode FROM store_settings WHERE id = 1), 'manual'),
    'samShamcashApiReady', COALESCE((
      SELECT sam_api_enabled
        AND sam_wallet_mode = 'api'
        AND sam_shamcash_wallet_identifier IS NOT NULL
        AND length(trim(sam_shamcash_wallet_identifier)) > 0
        AND sam_webhook_secret IS NOT NULL
        AND length(trim(sam_webhook_secret)) > 0
      FROM store_settings WHERE id = 1
    ), false),
    'samSyriatelApiReady', COALESCE((
      SELECT sam_api_enabled
        AND sam_wallet_mode = 'api'
        AND sam_syriatel_wallet_identifier IS NOT NULL
        AND length(trim(sam_syriatel_wallet_identifier)) > 0
        AND sam_webhook_secret IS NOT NULL
        AND length(trim(sam_webhook_secret)) > 0
      FROM store_settings WHERE id = 1
    ), false),
    'samApiReady', COALESCE((
      SELECT sam_api_enabled
        AND sam_wallet_mode = 'api'
        AND sam_webhook_secret IS NOT NULL
        AND length(trim(sam_webhook_secret)) > 0
        AND (
          (sam_shamcash_wallet_identifier IS NOT NULL AND length(trim(sam_shamcash_wallet_identifier)) > 0)
          OR (sam_syriatel_wallet_identifier IS NOT NULL AND length(trim(sam_syriatel_wallet_identifier)) > 0)
        )
      FROM store_settings WHERE id = 1
    ), false),
    'samInvoiceCurrency', COALESCE((SELECT sam_invoice_currency FROM store_settings WHERE id = 1), 'USD'),
    'sypPerUsd', COALESCE((SELECT sam_syp_per_usd FROM store_settings WHERE id = 1), 135),
    'sypRateUpdatedAt', (SELECT sam_syp_rate_updated_at FROM store_settings WHERE id = 1),
    'g2bulkCatalogOnly', COALESCE((SELECT g2bulk_catalog_only FROM store_settings WHERE id = 1), true),
    'g2bulkCatalogMode', COALESCE((SELECT g2bulk_catalog_mode FROM store_settings WHERE id = 1), 'sync'),
    'g2bulkPullSelection', COALESCE((SELECT g2bulk_pull_selection FROM store_settings WHERE id = 1), '{}'::jsonb)
  );
$function$;

-- 4. Create request: USDT allowed (always USD, $1 = 1 USDT) ----------------------------------------
CREATE OR REPLACE FUNCTION public.create_recharge_request(p_amount numeric, p_payment_method text DEFAULT 'ShamCash'::text, p_pay_currency text DEFAULT 'USD'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_user_id uuid := auth.uid();
  v_amount numeric(10,2);
  v_reference text;
  v_request_id uuid;
  v_method_ready boolean;
  v_active_count int;
  v_method text := COALESCE(nullif(trim(p_payment_method), ''), 'ShamCash');
  v_wallet_mode text;
  v_pay_currency text := upper(COALESCE(nullif(trim(p_pay_currency), ''), 'USD'));
  v_syp_rate numeric(12,2);
BEGIN
  PERFORM public.assert_store_open();

  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF public.is_admin() THEN
    RAISE EXCEPTION 'Admin accounts cannot recharge store balance from the storefront';
  END IF;

  BEGIN
    PERFORM public.assert_user_not_banned(v_user_id);
    PERFORM public.assert_user_verified_if_required(v_user_id);
  EXCEPTION
    WHEN undefined_function THEN
      NULL;
  END;

  IF v_method NOT IN ('ShamCash', 'SyriatelCash', 'ShamCashManual', 'USDT') THEN
    RAISE EXCEPTION 'Invalid payment method';
  END IF;

  IF v_method = 'USDT' THEN
    v_pay_currency := 'USD';
  END IF;

  IF v_pay_currency NOT IN ('USD', 'SYP') THEN
    RAISE EXCEPTION 'Invalid pay currency';
  END IF;

  v_amount := round(p_amount::numeric, 2);

  IF v_amount < 1 OR v_amount > 500 THEN
    RAISE EXCEPTION 'Amount must be between $1 and $500';
  END IF;

  SELECT COALESCE(sam_wallet_mode, 'manual'), COALESCE(sam_syp_per_usd, 135)
  INTO v_wallet_mode, v_syp_rate
  FROM store_settings
  WHERE id = 1;

  IF v_wallet_mode <> 'api' AND v_pay_currency = 'SYP' AND v_method <> 'ShamCashManual' THEN
    RAISE EXCEPTION 'SYP recharge is only available in Sam API mode';
  END IF;

  IF v_pay_currency = 'SYP' AND (v_syp_rate IS NULL OR v_syp_rate <= 0) THEN
    RAISE EXCEPTION 'SYP exchange rate is not configured';
  END IF;

  IF v_method = 'USDT' THEN
    IF NOT public.usdt_manual_ready() THEN
      RAISE EXCEPTION 'Manual USDT top-up is not enabled';
    END IF;
  ELSIF v_method = 'ShamCashManual' THEN
    SELECT COALESCE((
        SELECT shamcash_manual_fallback
          AND shamcash_pay_code IS NOT NULL
          AND length(trim(shamcash_pay_code)) > 0
        FROM store_settings WHERE id = 1
      ), false) INTO v_method_ready;
    IF NOT v_method_ready THEN
      RAISE EXCEPTION 'Manual ShamCash transfer is not enabled';
    END IF;
  ELSIF v_wallet_mode = 'api' THEN
    IF v_method = 'ShamCash' THEN
      SELECT COALESCE((
        SELECT sam_api_enabled
          AND sam_wallet_mode = 'api'
          AND sam_shamcash_wallet_identifier IS NOT NULL
          AND length(trim(sam_shamcash_wallet_identifier)) > 0
          AND sam_webhook_secret IS NOT NULL
          AND length(trim(sam_webhook_secret)) > 0
        FROM store_settings WHERE id = 1
      ), false) INTO v_method_ready;
      IF NOT v_method_ready THEN
        RAISE EXCEPTION 'Sam API ShamCash recharge is not configured yet';
      END IF;
    ELSE
      SELECT COALESCE((
        SELECT sam_api_enabled
          AND sam_wallet_mode = 'api'
          AND sam_syriatel_wallet_identifier IS NOT NULL
          AND length(trim(sam_syriatel_wallet_identifier)) > 0
          AND sam_webhook_secret IS NOT NULL
          AND length(trim(sam_webhook_secret)) > 0
        FROM store_settings WHERE id = 1
      ), false) INTO v_method_ready;
      IF NOT v_method_ready THEN
        RAISE EXCEPTION 'Sam API Syriatel Cash recharge is not configured yet';
      END IF;
    END IF;
  ELSE
    v_pay_currency := 'USD';
    IF v_method = 'ShamCash' THEN
      SELECT COALESCE((
        SELECT shamcash_enabled
          AND shamcash_qr_image_url IS NOT NULL
          AND length(trim(shamcash_qr_image_url)) > 0
          AND shamcash_pay_code IS NOT NULL
          AND length(trim(shamcash_pay_code)) > 0
        FROM store_settings WHERE id = 1
      ), false) INTO v_method_ready;
      IF NOT v_method_ready THEN
        RAISE EXCEPTION 'Manual ShamCash recharge is not configured yet';
      END IF;
    ELSE
      SELECT COALESCE((
        SELECT syriatel_enabled
          AND syriatel_qr_image_url IS NOT NULL
          AND length(trim(syriatel_qr_image_url)) > 0
          AND syriatel_pay_code IS NOT NULL
          AND length(trim(syriatel_pay_code)) > 0
        FROM store_settings WHERE id = 1
      ), false) INTO v_method_ready;
      IF NOT v_method_ready THEN
        RAISE EXCEPTION 'Manual Syriatel Cash recharge is not configured yet';
      END IF;
    END IF;
  END IF;

  SELECT count(*)::int INTO v_active_count
  FROM recharge_requests
  WHERE user_id = v_user_id
    AND status IN ('pending', 'payment_sent');

  IF v_active_count >= 1 THEN
    RAISE EXCEPTION 'You already have a pending recharge request';
  END IF;

  v_reference := 'ECHOCORE-' || upper(substr(replace(v_user_id::text, '-', ''), 1, 6))
    || '-' || to_char(now(), 'YYMMDD') || '-' || upper(substr(gen_random_uuid()::text, 1, 4));

  INSERT INTO recharge_requests (
    user_id, amount, reference, status, payment_method, pay_currency, syp_per_usd_snapshot
  )
  VALUES (
    v_user_id,
    v_amount,
    v_reference,
    'pending',
    v_method,
    v_pay_currency,
    CASE WHEN v_pay_currency = 'SYP' THEN round(v_syp_rate, 2) ELSE NULL END
  )
  RETURNING id INTO v_request_id;

  RETURN jsonb_build_object(
    'requestId', v_request_id,
    'reference', v_reference,
    'amount', v_amount,
    'status', 'pending',
    'paymentMethod', v_method,
    'payCurrency', v_pay_currency,
    'sypPerUsd', CASE WHEN v_pay_currency = 'SYP' THEN round(v_syp_rate, 2) ELSE NULL END
  );
END;
$function$;

-- 5. "I've sent it": USDT needs network + transaction hash ---------------------------------------
DROP FUNCTION IF EXISTS public.mark_recharge_payment_sent(uuid, text, text);

CREATE OR REPLACE FUNCTION public.mark_recharge_payment_sent(
  p_request_id uuid,
  p_txn_ref text DEFAULT NULL::text,
  p_proof_path text DEFAULT NULL::text,
  p_network text DEFAULT NULL::text
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_user_id uuid := auth.uid();
  v_row recharge_requests%ROWTYPE;
  v_user_name text;
  v_current_balance numeric;
  v_wallet_mode text;
  v_txn text := nullif(regexp_replace(COALESCE(p_txn_ref, ''), '\s+', '', 'g'), '');
  v_proof text := nullif(trim(COALESCE(p_proof_path, '')), '');
  v_network text := upper(nullif(trim(COALESCE(p_network, '')), ''));
  v_address text;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT COALESCE(sam_wallet_mode, 'manual')
  INTO v_wallet_mode
  FROM store_settings
  WHERE id = 1;

  SELECT * INTO v_row
  FROM recharge_requests
  WHERE id = p_request_id AND user_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Recharge request not found';
  END IF;

  IF v_wallet_mode = 'api' AND v_row.payment_method NOT IN ('ShamCashManual', 'USDT') THEN
    RAISE EXCEPTION 'Manual payment confirmation is not used in Sam API wallet mode';
  END IF;

  IF v_row.payment_method = 'USDT' THEN
    -- Network must be one the store has an address for; the hash must match that network's format.
    IF v_network IS NULL OR v_network NOT IN ('TRC20', 'BEP20') THEN
      RAISE EXCEPTION 'invalid_network';
    END IF;
    SELECT CASE v_network WHEN 'TRC20' THEN usdt_trc20_address ELSE usdt_bep20_address END
      INTO v_address FROM store_settings WHERE id = 1;
    IF v_address IS NULL THEN
      RAISE EXCEPTION 'invalid_network';
    END IF;
    IF v_txn IS NULL THEN
      RAISE EXCEPTION 'proof_required';
    END IF;
    v_txn := lower(v_txn);
    IF v_network = 'TRC20' THEN
      v_txn := regexp_replace(v_txn, '^0x', '');
      IF v_txn !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'invalid_txn_ref'; END IF;
    ELSE
      IF v_txn ~ '^[0-9a-f]{64}$' THEN v_txn := '0x' || v_txn; END IF;
      IF v_txn !~ '^0x[0-9a-f]{64}$' THEN RAISE EXCEPTION 'invalid_txn_ref'; END IF;
    END IF;
  ELSE
    v_network := NULL;
    -- Proof of payment: ShamCash transaction id (#digits) and/or a receipt image uploaded to our private bucket.
    IF v_txn IS NOT NULL AND v_txn !~ '^#[0-9]{3,20}$' THEN
      RAISE EXCEPTION 'invalid_txn_ref';
    END IF;
  END IF;

  IF v_proof IS NOT NULL THEN
    IF left(v_proof, length(v_user_id::text) + 1) <> v_user_id::text || '/' OR length(v_proof) > 200 THEN
      RAISE EXCEPTION 'invalid_proof_path';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'payment-proofs' AND o.name = v_proof) THEN
      RAISE EXCEPTION 'proof_not_found';
    END IF;
  END IF;
  IF v_row.payment_method = 'ShamCashManual'
     AND v_txn IS NULL AND v_proof IS NULL
     AND v_row.payment_txn_ref IS NULL AND v_row.payment_proof_path IS NULL THEN
    RAISE EXCEPTION 'proof_required';
  END IF;

  IF v_row.status NOT IN ('pending', 'payment_sent') THEN
    RAISE EXCEPTION 'This recharge request can no longer be updated';
  END IF;

  BEGIN
    UPDATE recharge_requests
      SET status = 'payment_sent',
          payment_txn_ref = COALESCE(v_txn, payment_txn_ref),
          payment_proof_path = COALESCE(v_proof, payment_proof_path),
          payment_network = COALESCE(v_network, payment_network),
          updated_at = now()
      WHERE id = p_request_id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'txn_ref_used';
  END;

  -- Audit trail of every manual claim (who, which transaction id, receipt or not).
  PERFORM public.try_append_site_log(
    'recharge', 'manual_payment_claim', 'info', v_user_id, v_user_id,
    jsonb_build_object('requestId', p_request_id, 'txnRef', COALESCE(v_txn, v_row.payment_txn_ref),
                       'network', v_network,
                       'hasReceipt', (COALESCE(v_proof, v_row.payment_proof_path) IS NOT NULL),
                       'paymentMethod', v_row.payment_method)
  );

  SELECT name, balance INTO v_user_name, v_current_balance
  FROM profiles WHERE id = v_row.user_id;

  PERFORM public.notify_user(
    v_row.user_id,
    'recharge_payment_sent',
    jsonb_build_object(
      'requestId', p_request_id,
      'amount', v_row.amount,
      'reference', v_row.reference,
      'currentBalance', v_current_balance
    ),
    '/recharge'
  );

  PERFORM public.notify_all_admins(
    'admin_recharge_payment_sent',
    jsonb_build_object(
      'requestId', p_request_id,
      'amount', v_row.amount,
      'reference', v_row.reference,
      'userName', COALESCE(v_user_name, 'Customer')
    ),
    '/dashboard'
  );

  PERFORM public.append_site_log(
    'recharge',
    'payment_sent',
    'warning',
    v_user_id,
    v_row.user_id,
    jsonb_build_object(
      'requestId', p_request_id,
      'amount', v_row.amount,
      'reference', v_row.reference,
      'paymentMethod', v_row.payment_method,
      'userName', COALESCE(v_user_name, 'Customer')
    )
  );

  RETURN jsonb_build_object(
    'requestId', p_request_id,
    'reference', v_row.reference,
    'amount', v_row.amount,
    'status', 'payment_sent',
    'paymentMethod', v_row.payment_method,
    'network', COALESCE(v_network, v_row.payment_network),
    'currentBalance', v_current_balance
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.mark_recharge_payment_sent(uuid, text, text, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.mark_recharge_payment_sent(uuid, text, text, text) TO authenticated;

-- 6. Waiting USDT requests are never auto-cancelled (the customer may already have sent it) --------
CREATE OR REPLACE FUNCTION public.expire_stale_pending_recharges(p_max_age_minutes integer DEFAULT 20)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_minutes int := GREATEST(10, LEAST(COALESCE(p_max_age_minutes, 20), 1440));
  v_cutoff timestamptz := now() - make_interval(mins => v_minutes);
  v_cancelled int := 0;
  v_ids uuid[] := ARRAY[]::uuid[];
  v_uid uuid := auth.uid();
  -- Non-admins may only clean up their OWN stale recharges (never other users').
  v_own_only boolean := v_uid IS NOT NULL AND NOT public.is_admin();
BEGIN

  -- 1) pending/payment_sent with expired Sam invoice
  WITH expired_inv AS (
    SELECT DISTINCT r.id
    FROM public.recharge_requests r
    JOIN public.sam_invoices si
      ON si.entity_type = 'recharge'
     AND si.entity_id = r.id
    WHERE r.status IN ('pending', 'payment_sent')
      AND (NOT v_own_only OR r.user_id = v_uid)
      AND (
        COALESCE(si.status, '') IN ('expired', 'failed', 'cancelled')
        OR (si.expires_at IS NOT NULL AND si.expires_at <= now())
      )
  ),
  upd AS (
    UPDATE public.recharge_requests r
    SET status = 'cancelled', updated_at = now()
    FROM expired_inv e
    WHERE r.id = e.id
      AND r.status IN ('pending', 'payment_sent')
    RETURNING r.id
  )
  SELECT coalesce(array_agg(id), ARRAY[]::uuid[]) INTO v_ids FROM upd;

  v_cancelled := coalesce(array_length(v_ids, 1), 0);

  -- 2) Abandoned pending without a paid path — older than cutoff (manual transfers excluded)
  WITH stale AS (
    UPDATE public.recharge_requests r
    SET status = 'cancelled', updated_at = now()
    WHERE r.status = 'pending'
      AND (NOT v_own_only OR r.user_id = v_uid)
      AND r.created_at < v_cutoff
      AND r.payment_method NOT IN ('ShamCashManual', 'USDT')
      AND r.id <> ALL (v_ids)
    RETURNING r.id
  )
  SELECT v_cancelled + coalesce((SELECT count(*)::int FROM stale), 0)
  INTO v_cancelled;

  -- Mark open Sam invoices as expired for cancelled recharges (best-effort)
  BEGIN
    UPDATE public.sam_invoices si
    SET status = 'expired'
    WHERE si.entity_type = 'recharge'
      AND si.entity_id IN (
        SELECT id FROM public.recharge_requests
        WHERE status = 'cancelled'
          AND (NOT v_own_only OR user_id = v_uid)
          AND updated_at > now() - interval '2 minutes'
      )
      AND COALESCE(si.status, '') NOT IN ('paid', 'completed', 'cancelled', 'expired');
  EXCEPTION
    WHEN undefined_table THEN NULL;
    WHEN OTHERS THEN NULL;
  END;

  RETURN jsonb_build_object(
    'cancelledPending', v_cancelled,
    'maxAgeMinutes', v_minutes,
    'cutoff', v_cutoff
  );
END;
$function$;

-- 7. Admin list shows the network --------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_admin_recharge_requests(p_status text DEFAULT 'all'::text, p_limit integer DEFAULT 25, p_offset integer DEFAULT 0)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_status text := lower(trim(COALESCE(p_status, 'all')));
  v_limit int := GREATEST(1, LEAST(COALESCE(p_limit, 25), 100));
  v_offset int := GREATEST(0, COALESCE(p_offset, 0));
  v_total bigint := 0;
  v_rows json;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  IF v_status = '' THEN
    v_status := 'all';
  END IF;

  SELECT count(*)::bigint INTO v_total
  FROM public.recharge_requests r
  WHERE (v_status = 'all' OR r.status = v_status);

  SELECT COALESCE(json_agg(row_to_json(q)), '[]'::json) INTO v_rows
  FROM (
    SELECT
      r.id,
      r.user_id,
      r.amount,
      r.reference,
      r.status,
      r.payment_method,
      r.payment_network,
      r.admin_note,
      r.created_at,
      r.updated_at,
      r.reviewed_at,
      r.reviewed_by,
      r.pay_currency,
      r.syp_per_usd_snapshot,
      r.payment_txn_ref,
      r.payment_proof_path,
      (
        r.payment_txn_ref IS NOT NULL AND EXISTS (
          SELECT 1 FROM public.recharge_requests o
          WHERE lower(o.payment_txn_ref) = lower(r.payment_txn_ref)
            AND o.id <> r.id
            AND o.status IN ('payment_sent', 'approved')
        )
      ) AS txn_ref_conflict,
      r.credited_amount,
      p.name AS user_name,
      p.username AS username,
      p.balance AS user_balance,
      u.email AS user_email,
      tx.balance_after,
      CASE
        WHEN tx.balance_after IS NOT NULL AND r.amount IS NOT NULL
          THEN (tx.balance_after - r.amount)
        ELSE NULL
      END AS balance_before,
      tx.created_at AS credited_at,
      inv.sam_invoice_id,
      inv.sam_invoice_status,
      inv.sam_invoice_expires_at
    FROM public.recharge_requests r
    LEFT JOIN public.profiles p ON p.id = r.user_id
    LEFT JOIN auth.users u ON u.id = r.user_id
    LEFT JOIN LATERAL (
      SELECT
        t.balance_after,
        t.created_at
      FROM public.transactions t
      WHERE t.user_id = r.user_id
        AND t.type IN ('recharge', 'adjustment')
        AND (
          (r.reference IS NOT NULL AND t.reference = r.reference)
          OR (
            r.status = 'approved'
            AND t.created_at BETWEEN r.created_at - interval '1 minute'
              AND COALESCE(r.reviewed_at, r.updated_at, r.created_at) + interval '10 minutes'
            AND t.amount > 0
          )
        )
      ORDER BY
        CASE WHEN r.reference IS NOT NULL AND t.reference = r.reference THEN 0 ELSE 1 END,
        t.created_at DESC
      LIMIT 1
    ) tx ON true
    LEFT JOIN LATERAL (
      SELECT
        si.sam_invoice_id,
        si.status AS sam_invoice_status,
        si.expires_at AS sam_invoice_expires_at
      FROM public.sam_invoices si
      WHERE si.entity_type = 'recharge'
        AND si.entity_id = r.id
      ORDER BY si.created_at DESC
      LIMIT 1
    ) inv ON true
    WHERE (v_status = 'all' OR r.status = v_status)
    ORDER BY r.created_at DESC
    LIMIT v_limit
    OFFSET v_offset
  ) q;

  RETURN json_build_object(
    'rows', v_rows,
    'total', v_total,
    'limit', v_limit,
    'offset', v_offset
  );
END;
$function$;

-- 8. Telegram alert: network + explorer link for USDT ------------------------------------------
CREATE OR REPLACE FUNCTION public.on_recharge_payment_sent_admin_alert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public AS $$
DECLARE
  v_user_name text;
  v_conflict boolean := false;
BEGIN
  SELECT COALESCE(nullif(trim(name), ''), nullif(trim(username), ''), 'Customer')
  INTO v_user_name
  FROM public.profiles WHERE id = NEW.user_id;

  IF NEW.payment_txn_ref IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1 FROM public.recharge_requests o
      WHERE lower(o.payment_txn_ref) = lower(NEW.payment_txn_ref)
        AND o.id <> NEW.id
        AND o.status IN ('payment_sent', 'approved')
    ) INTO v_conflict;
  END IF;

  PERFORM public.notify_admin_telegram(
    'rechargePending',
    jsonb_build_object(
      'requestId', NEW.id,
      'amount', NEW.amount,
      'paymentMethod', NEW.payment_method,
      'network', NEW.payment_network,
      'explorerUrl', CASE
        WHEN NEW.payment_method = 'USDT' AND NEW.payment_network = 'TRC20' AND NEW.payment_txn_ref IS NOT NULL
          THEN 'https://tronscan.org/#/transaction/' || NEW.payment_txn_ref
        WHEN NEW.payment_method = 'USDT' AND NEW.payment_network = 'BEP20' AND NEW.payment_txn_ref IS NOT NULL
          THEN 'https://bscscan.com/tx/' || NEW.payment_txn_ref
        ELSE NULL
      END,
      'reference', NEW.reference,
      'txnRef', NEW.payment_txn_ref,
      'txnConflict', v_conflict::text,
      'hasReceipt', (NEW.payment_proof_path IS NOT NULL)::text,
      'sypAmount', CASE
        WHEN upper(COALESCE(NEW.pay_currency, 'USD')) = 'SYP' AND NEW.syp_per_usd_snapshot IS NOT NULL
          THEN to_char(round(NEW.amount * NEW.syp_per_usd_snapshot), 'FM999,999,999,990')
        ELSE NULL
      END,
      'userName', COALESCE(v_user_name, 'Customer')
    )
  );
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$$;

-- The alert text's last line told admins to check ShamCash; for USDT it now points to the explorer.
DO $do$
DECLARE
  v_sig regprocedure := 'public.telegram_alert_message(text,jsonb)'::regprocedure;
  v_def text;
  v_new text;
  v_old_line text := $q$|| 'Check in ShamCash: the amount, the sender, and that the transfer note contains the reference above.'$q$;
  v_new_line text := $q$|| CASE WHEN p_metadata->>'paymentMethod' = 'USDT' THEN
           'Network: ' || public.telegram_escape(COALESCE(p_metadata->>'network', '?')) || E'\n'
        || COALESCE('Explorer: ' || public.telegram_escape(nullif(p_metadata->>'explorerUrl', '')) || E'\n', '')
        || 'Check on the explorer: the amount arrived in USDT, to our address, on this network.'
      ELSE 'Check in ShamCash: the amount, the sender, and that the transfer note contains the reference above.' END$q$;
BEGIN
  v_def := replace(pg_get_functiondef(v_sig), E'\r\n', E'\n');
  IF position('Check on the explorer' in v_def) > 0 THEN
    RETURN;
  END IF;
  v_new := replace(v_def, v_old_line, v_new_line);
  IF v_new = v_def THEN
    RAISE NOTICE 'telegram_alert_message: ShamCash line not found, USDT wording skipped';
    RETURN;
  END IF;
  EXECUTE v_new;
END
$do$;
