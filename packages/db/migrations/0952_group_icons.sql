ALTER TABLE "communities" ADD COLUMN "icon_url" text;--> statement-breakpoint
ALTER TABLE "community_channels" ADD COLUMN "emoji" text;--> statement-breakpoint
ALTER TABLE "communities" ADD CONSTRAINT "communities_icon_url_check" CHECK ("communities"."icon_url" is null or ("communities"."icon_url" ~ '^https://[^[:space:]"<>]+$' and length("communities"."icon_url") <= 1000));--> statement-breakpoint
ALTER TABLE "community_channels" ADD CONSTRAINT "community_channels_emoji_check" CHECK ("community_channels"."emoji" is null or char_length("community_channels"."emoji") between 1 and 16);