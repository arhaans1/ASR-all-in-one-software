-- One contact per phone number in a client account (docs/CONTACTS.md "One number, one contact"). Apply only after the numbers
-- shared from before were merged (app.merge_phone_duplicates, migration 1544). Contacts that still share one at that moment
-- (kept apart on purpose) are left out of the index by their ids, and stay as they are: app.contact_identity already stops
-- anyone else from getting their number. A new database has none, so its index is the schema's.
DO $$
DECLARE v_shared uuid[];
BEGIN
  LOCK TABLE public.contacts IN SHARE MODE;
  SELECT array_agg(x.id) INTO v_shared FROM (
    SELECT c.id, count(*) OVER (PARTITION BY c.sub_account_id, app.phone_digits(c.phone)) AS n
    FROM public.contacts c WHERE c.phone IS NOT NULL AND c.wa_group_jid IS NULL AND app.phone_digits(c.phone) IS NOT NULL) x
  WHERE x.n > 1;
  EXECUTE 'CREATE UNIQUE INDEX "contacts_phone_digits_key" ON "contacts" USING btree ("sub_account_id",app.phone_digits("phone")) WHERE "contacts"."phone" is not null and "contacts"."wa_group_jid" is null'
    || CASE WHEN v_shared IS NULL THEN '' ELSE format(' and "contacts"."id" <> all (%L::uuid[])', v_shared) END;
  RAISE NOTICE 'contacts left out of contacts_phone_digits_key: %', coalesce(cardinality(v_shared), 0);
END $$;
