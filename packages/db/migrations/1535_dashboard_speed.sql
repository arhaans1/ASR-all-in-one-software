-- The Dashboard's "Newest contacts" and "added today" read an account's newest contacts with `order by created_at desc`, which
-- sorts nulls first. contacts_sub_account_created_idx is `desc nulls last`, so Postgres couldn't use its order and read and
-- sorted every contact of the account (about 17,000 in the biggest one).
CREATE INDEX IF NOT EXISTS "contacts_sub_account_created_desc_idx" ON "contacts" USING btree ("sub_account_id","created_at" DESC);
