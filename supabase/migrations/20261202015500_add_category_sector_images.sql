ALTER TABLE public.categories
  ADD COLUMN IF NOT EXISTS image_url TEXT;

INSERT INTO storage.buckets (
  id,
  name,
  public,
  file_size_limit,
  allowed_mime_types
)
VALUES (
  'category-images',
  'category-images',
  true,
  1048576,
  ARRAY['image/webp']::TEXT[]
)
ON CONFLICT (id) DO NOTHING;

CREATE POLICY "Public read category images"
  ON storage.objects
  FOR SELECT
  TO anon, authenticated
  USING (bucket_id = 'category-images');

CREATE POLICY "Admins manage category images"
  ON storage.objects
  FOR ALL
  TO authenticated
  USING (
    bucket_id = 'category-images'
    AND public.has_role(auth.uid(), 'admin')
  )
  WITH CHECK (
    bucket_id = 'category-images'
    AND public.has_role(auth.uid(), 'admin')
  );

CREATE OR REPLACE FUNCTION public.prevent_category_delete_with_shops()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF OLD.parent_id IS NULL THEN
    IF EXISTS (
      SELECT 1
      FROM public.shops AS shop
      WHERE shop.sector_id = OLD.id
         OR shop.subsection_id = OLD.id
         OR shop.subsection_id IN (
           SELECT category.id
           FROM public.categories AS category
           WHERE category.parent_id = OLD.id
           UNION
           SELECT substring(category.id FROM char_length(OLD.id) + 2)
           FROM public.categories AS category
           WHERE category.parent_id = OLD.id
         )
    ) THEN
      RAISE EXCEPTION 'Cannot delete a category with linked shops.'
        USING ERRCODE = '23503';
    END IF;
  ELSE
    IF EXISTS (
      SELECT 1
      FROM public.shops AS shop
      WHERE shop.sector_id = OLD.id
         OR shop.subsection_id = OLD.id
         OR shop.subsection_id = substring(OLD.id FROM char_length(OLD.parent_id) + 2)
    ) THEN
      RAISE EXCEPTION 'Cannot delete a category with linked shops.'
        USING ERRCODE = '23503';
    END IF;
  END IF;

  RETURN OLD;
END;
$$;

CREATE TRIGGER categories_prevent_delete_with_shops
  BEFORE DELETE ON public.categories
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_category_delete_with_shops();
