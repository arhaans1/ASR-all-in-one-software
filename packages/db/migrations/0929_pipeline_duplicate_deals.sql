-- "Allow duplicate deals" per pipeline (docs/CONTACTS.md "Duplicate deals"), off by default: one contact has at most one
-- open deal in the pipeline. Existing duplicates stay as they are.
ALTER TABLE "pipelines" ADD COLUMN "allow_duplicate_deals" boolean DEFAULT false NOT NULL;
