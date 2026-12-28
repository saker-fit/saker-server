-- Forward only: recipes by cooked weight, vitamins on recipe ingredients, and recipe links.
--
-- What this adds
--   recipes.cooked_weight_g            what the finished dish weighs, so a portion can be logged
--                                      in grams.
--   recipe_ingredients.nutrients       vitamins and minerals per one quantity_unit, in grams,
--                                      keyed like the food_logs columns ({"iron_g": 0.0021}).
--   private.recipe_shares              one link per recipe, made and ended by its owner.
--   public.create_recipe_share(bigint) the recipe's link token; makes one the first time.
--   public.revoke_recipe_share(bigint) ends the link. The next share gets a new token.
--   public.get_recipe_share(bigint)    the owner's current token, or null.
--   public.get_shared_recipe(text)     the recipe behind a token, as it is now.
--
-- Who sees a shared recipe
--   * anyone signed in who has the link, until its owner ends the link or deletes the recipe.
--   * never someone the owner blocked or who blocked the owner, and never the recipe of a
--     suspended or closing account.
--   * the word filter that posts use applies when a link is made and again on every read, so
--     editing the recipe afterwards does not get around it.
--
-- Additive: older app builds neither send nor need the new columns.
BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.recipes
  ADD COLUMN cooked_weight_g double precision
    CONSTRAINT recipes_cooked_weight_g_check
    CHECK (cooked_weight_g > 0 AND cooked_weight_g <= 100000);
ALTER TABLE public.recipe_ingredients
  ADD COLUMN nutrients jsonb
    CONSTRAINT recipe_ingredients_nutrients_check
    CHECK (jsonb_typeof(nutrients) = 'object' AND pg_column_size(nutrients) <= 8192);

COMMENT ON COLUMN public.recipes.cooked_weight_g IS
  'Weight of the finished dish in grams, without the pot. Null when it was not weighed.';
COMMENT ON COLUMN public.recipe_ingredients.nutrients IS
  'Vitamins, minerals and other optional nutrients per one quantity_unit, in grams, keyed like the food_logs columns.';

CREATE TABLE private.recipe_shares (
  token      text PRIMARY KEY CHECK (token ~ '^[0-9a-f]{32}$'),
  recipe_id  bigint NOT NULL UNIQUE REFERENCES public.recipes (id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX recipe_shares_user_id_idx ON private.recipe_shares (user_id);
ALTER TABLE private.recipe_shares ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.recipe_shares
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
COMMENT ON TABLE private.recipe_shares IS
  'Links to recipes. Whoever has the token and is signed in can read the recipe. Deleted with the recipe or the account.';

-- True when any text of the recipe that its link would show contains a blocked word.
CREATE FUNCTION private.recipe_has_banned_word(p_recipe_id bigint)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $function$
  SELECT COALESCE((
    SELECT public._has_banned_word(concat_ws(' ', r.name, r.description, r.instructions,
             (SELECT string_agg(concat_ws(' ', i.food_name, i.brand), ' ')
                FROM public.recipe_ingredients AS i WHERE i.recipe_id = r.id)))
      FROM public.recipes AS r WHERE r.id = p_recipe_id), false);
$function$;

CREATE FUNCTION public.create_recipe_share(p_recipe_id bigint)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_token text;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;
  -- The row lock makes two taps on Share agree on one token.
  PERFORM 1 FROM public.recipes AS r
   WHERE r.id = p_recipe_id AND r.user_id = v_caller FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Recipe not found' USING ERRCODE = '42501';
  END IF;
  IF private.saker_account_hidden_from_others(v_caller) THEN
    RAISE EXCEPTION 'Your social features are paused.' USING ERRCODE = '42501', HINT = 'recipe_share_suspended';
  END IF;
  IF private.recipe_has_banned_word(p_recipe_id) THEN
    RAISE EXCEPTION 'This recipe contains a word that is not allowed in shared content.'
      USING ERRCODE = '22023', HINT = 'recipe_share_word';
  END IF;

  SELECT s.token INTO v_token FROM private.recipe_shares AS s WHERE s.recipe_id = p_recipe_id;
  IF v_token IS NULL THEN
    INSERT INTO private.recipe_shares (token, recipe_id, user_id)
    VALUES (replace(gen_random_uuid()::text, '-', ''), p_recipe_id, v_caller)
    RETURNING token INTO v_token;
  END IF;
  RETURN v_token;
END;
$function$;

CREATE FUNCTION public.revoke_recipe_share(p_recipe_id bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;
  DELETE FROM private.recipe_shares AS s
   WHERE s.recipe_id = p_recipe_id AND s.user_id = auth.uid();
END;
$function$;

CREATE FUNCTION public.get_recipe_share(p_recipe_id bigint)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $function$
  SELECT s.token FROM private.recipe_shares AS s
   WHERE s.recipe_id = p_recipe_id AND s.user_id = auth.uid();
$function$;

-- Null for an unknown or ended link and for a recipe the caller may not see: the answer does
-- not say which.
CREATE FUNCTION public.get_shared_recipe(p_token text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_result jsonb;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;
  SELECT jsonb_build_object(
           'owner_id', r.user_id,
           'owner_username', p.username,
           'recipe', jsonb_build_object(
             'name', r.name,
             'description', r.description,
             'instructions', r.instructions,
             'prep_time_minutes', r.prep_time_minutes,
             'cook_time_minutes', r.cook_time_minutes,
             'servings', r.servings,
             'cooked_weight_g', r.cooked_weight_g,
             'ingredients', COALESCE((
               SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                        'food_name', i.food_name, 'brand', i.brand, 'barcode', i.barcode,
                        'calories', i.calories, 'protein_g', i.protein_g,
                        'carbs_g', i.carbs_g, 'fat_g', i.fat_g,
                        'serving_size_g', i.serving_size_g,
                        'quantity', i.quantity, 'quantity_unit', i.quantity_unit,
                        'nutriscore_grade', i.nutriscore_grade, 'nova_group', i.nova_group,
                        'nutrients', i.nutrients)) ORDER BY i.sort_order, i.id)
                 FROM public.recipe_ingredients AS i WHERE i.recipe_id = r.id), '[]'::jsonb)))
    INTO v_result
    FROM private.recipe_shares AS s
    JOIN public.recipes AS r ON r.id = s.recipe_id AND r.user_id = s.user_id
    LEFT JOIN public.user_profiles AS p ON p.id = r.user_id
   WHERE s.token = p_token
     AND (r.user_id = v_caller
          OR (NOT private.saker_account_hidden_from_others(r.user_id)
              AND NOT EXISTS (
                SELECT 1 FROM public.user_blocks AS b
                 WHERE (b.blocker_id = v_caller AND b.blocked_id = r.user_id)
                    OR (b.blocker_id = r.user_id AND b.blocked_id = v_caller))
              AND NOT private.recipe_has_banned_word(r.id)));
  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION private.recipe_has_banned_word(bigint) FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
REVOKE ALL ON FUNCTION public.create_recipe_share(bigint) FROM PUBLIC, anon, service_role, saker_semantic;
REVOKE ALL ON FUNCTION public.revoke_recipe_share(bigint) FROM PUBLIC, anon, service_role, saker_semantic;
REVOKE ALL ON FUNCTION public.get_recipe_share(bigint) FROM PUBLIC, anon, service_role, saker_semantic;
REVOKE ALL ON FUNCTION public.get_shared_recipe(text) FROM PUBLIC, anon, service_role, saker_semantic;
GRANT EXECUTE ON FUNCTION public.create_recipe_share(bigint) TO authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_recipe_share(bigint) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_recipe_share(bigint) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_shared_recipe(text) TO authenticated;

COMMENT ON FUNCTION public.create_recipe_share(bigint) IS
  'The link token of one of the caller''s recipes; makes one the first time.';
COMMENT ON FUNCTION public.revoke_recipe_share(bigint) IS
  'Ends the link to one of the caller''s recipes.';
COMMENT ON FUNCTION public.get_recipe_share(bigint) IS
  'The current link token of one of the caller''s recipes, or null.';
COMMENT ON FUNCTION public.get_shared_recipe(text) IS
  'The recipe behind a link, for signed-in people its owner has not blocked. Null when there is nothing to show.';

COMMIT;
