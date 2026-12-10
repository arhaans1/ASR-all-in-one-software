-- PayU, Cashfree and Instamojo next to Razorpay and Stripe (docs/PAYMENTS.md "PayU, Cashfree and Instamojo"): a client
-- account can connect them and sell one-time products with them. Subscriptions and instalments stay Razorpay / Stripe
-- only, so subscriptions keep their check and a recurring product can't pick another gateway.
ALTER TABLE "payment_accounts" DROP CONSTRAINT "payment_accounts_provider_check";--> statement-breakpoint
ALTER TABLE "payment_accounts" ADD CONSTRAINT "payment_accounts_provider_check" CHECK ("payment_accounts"."provider" in ('razorpay', 'stripe', 'payu', 'cashfree', 'instamojo'));--> statement-breakpoint
ALTER TABLE "products" DROP CONSTRAINT "products_provider_check";--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_provider_check" CHECK ("products"."provider" in ('razorpay', 'stripe', 'payu', 'cashfree', 'instamojo'));--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_recurring_provider_check" CHECK ("products"."billing" = 'one_time' or "products"."provider" in ('razorpay', 'stripe'));
