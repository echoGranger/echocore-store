-- Customer favourite products (2026-12-09).
-- The heart on a product page saves the product here, per account, so it
-- follows the customer to every device. Favourites are listed first on the
-- home catalogue and in the "Your favourites" row.
-- Each signed-in user reads, adds and removes only their own rows; at most 100.

CREATE TABLE IF NOT EXISTS public.user_favorites (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  game_id uuid NOT NULL REFERENCES public.games(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, game_id)
);

CREATE INDEX IF NOT EXISTS user_favorites_game_idx ON public.user_favorites (game_id);

ALTER TABLE public.user_favorites ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS user_favorites_select_own ON public.user_favorites;
CREATE POLICY user_favorites_select_own ON public.user_favorites
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS user_favorites_insert_own ON public.user_favorites;
CREATE POLICY user_favorites_insert_own ON public.user_favorites
  FOR INSERT TO authenticated
  WITH CHECK (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS user_favorites_delete_own ON public.user_favorites;
CREATE POLICY user_favorites_delete_own ON public.user_favorites
  FOR DELETE TO authenticated
  USING (user_id = (SELECT auth.uid()));

REVOKE ALL ON public.user_favorites FROM anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.user_favorites TO authenticated;

-- Cap per account so the table cannot be flooded.
CREATE OR REPLACE FUNCTION public.user_favorites_cap()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF (SELECT count(*) FROM public.user_favorites WHERE user_id = NEW.user_id) >= 100 THEN
    RAISE EXCEPTION 'favorites_limit' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.user_favorites_cap() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS user_favorites_cap ON public.user_favorites;
CREATE TRIGGER user_favorites_cap
  BEFORE INSERT ON public.user_favorites
  FOR EACH ROW EXECUTE FUNCTION public.user_favorites_cap();
