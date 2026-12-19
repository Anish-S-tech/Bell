ALTER TABLE "campuses" ADD COLUMN "vending_items" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "menu_items" ADD COLUMN "mrp_paise" integer;