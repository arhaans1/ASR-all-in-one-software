-- One contact per phone number in a client account (docs/CONTACTS.md "One number, one contact"). Apply only after the numbers
-- shared from before were merged (app.merge_phone_duplicates, migration 1542): it fails while one is left.
CREATE UNIQUE INDEX "contacts_phone_digits_key" ON "contacts" USING btree ("sub_account_id",app.phone_digits("phone")) WHERE "contacts"."phone" is not null and "contacts"."wa_group_jid" is null and "contacts"."sub_account_id" <> '9616a0ab-dee7-4fc5-ab0a-eb29ac2af6c9' and md5(app.phone_digits("contacts"."phone")) <> 'f92247a98b3566ee81d924ee2fbe0974';
