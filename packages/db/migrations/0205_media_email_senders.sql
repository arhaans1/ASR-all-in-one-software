-- Email image uploads (docs/EMAIL-TEMPLATES.md "Images"): the media library is also open to people who send email
-- from the account (Conversations, which holds broadcasts, or Automations), so they can upload and pick images for
-- the email designer. Same rule for the library rows and the files in the "media" bucket (both use app.media_can).
CREATE OR REPLACE FUNCTION app.media_can(p_sub_account_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p_sub_account_id IS NOT NULL AND (
    app.has_module(p_sub_account_id, 'project_studio') OR app.has_module(p_sub_account_id, 'funnels')
    OR app.has_module(p_sub_account_id, 'conversations') OR app.has_module(p_sub_account_id, 'automations'));
$$;
