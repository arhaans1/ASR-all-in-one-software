-- Several portals per account (docs/MULTI-PORTAL.md): the one-per-account keys give way to the one-per-portal keys from 1413
-- (portal_settings_portal_key, communities_portal_general_key, domains_portal_idx). Code that used them moves to those in
-- 1418 and the same pull request.

ALTER TABLE "portal_settings" DROP CONSTRAINT "portal_settings_sub_account_key";--> statement-breakpoint
DROP INDEX "domains_one_portal_idx";--> statement-breakpoint
DROP INDEX "communities_general_key";