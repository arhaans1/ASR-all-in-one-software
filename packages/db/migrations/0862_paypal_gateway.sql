-- PayPal next to the other gateways (docs/PAYMENTS.md "PayPal"): one-time payments only, so the recurring check
-- (products_recurring_provider_check) and the subscriptions provider check stay as they are.
ALTER TABLE "payment_accounts" DROP CONSTRAINT "payment_accounts_provider_check";--> statement-breakpoint
ALTER TABLE "products" DROP CONSTRAINT "products_provider_check";--> statement-breakpoint
ALTER TABLE "payment_accounts" ADD CONSTRAINT "payment_accounts_provider_check" CHECK ("payment_accounts"."provider" in ('razorpay', 'stripe', 'payu', 'cashfree', 'instamojo', 'paypal'));--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_provider_check" CHECK ("products"."provider" in ('razorpay', 'stripe', 'payu', 'cashfree', 'instamojo', 'paypal'));