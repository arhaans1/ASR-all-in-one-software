-- Contact links (docs/CUSTOM-PAGES.md "The visitor's name on the next page"): after a form, the next page's address
-- carries a signed token naming the contact. The server checks the token, then reads the contact here (app_service
-- only): the next page shows the first name, and a booking form fills in the contact's details server side.
CREATE OR REPLACE FUNCTION app.contact_link_contact(p_contact_id uuid, p_sub_account_id uuid)
RETURNS TABLE (first_name text, last_name text, email text, phone text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.first_name, c.last_name, c.email, c.phone
  FROM public.contacts c
  WHERE c.id = p_contact_id AND c.sub_account_id = p_sub_account_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.contact_link_contact(uuid, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.contact_link_contact(uuid, uuid) TO app_service;
