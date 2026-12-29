-- The Dashboard's "Newest contacts" reads an account's newest contacts with `order by created_at desc`, which sorts nulls first.
-- contacts_sub_account_created_idx is `desc nulls last`, so Postgres couldn't use its order and read and sorted every contact
-- of the account (about 17,000 in the biggest one). This one is read backwards for that. It's ascending rather than
-- descending because contacts of one import share a created_at: read backwards for an oldest-first export, a descending index
-- would list them in reverse.
CREATE INDEX IF NOT EXISTS "contacts_sub_account_created_asc_idx" ON "contacts" USING btree ("sub_account_id","created_at");
