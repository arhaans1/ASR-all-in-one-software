ALTER TABLE "client_onboardings" DROP CONSTRAINT "client_onboardings_status_check";--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "target_sub_account_id" uuid;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "target_sub_account_id" uuid;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_target_sub_account_id_sub_accounts_id_fk" FOREIGN KEY ("target_sub_account_id") REFERENCES "public"."sub_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_target_sub_account_id_sub_accounts_id_fk" FOREIGN KEY ("target_sub_account_id") REFERENCES "public"."sub_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "orders_target_sub_account_idx" ON "orders" USING btree ("target_sub_account_id") WHERE "orders"."target_sub_account_id" is not null;--> statement-breakpoint
CREATE INDEX "subscriptions_target_sub_account_idx" ON "subscriptions" USING btree ("target_sub_account_id") WHERE "subscriptions"."target_sub_account_id" is not null;--> statement-breakpoint
ALTER TABLE "client_onboardings" ADD CONSTRAINT "client_onboardings_status_check" CHECK ("client_onboardings"."status" in ('created', 'duplicate', 'failed', 'attached'));