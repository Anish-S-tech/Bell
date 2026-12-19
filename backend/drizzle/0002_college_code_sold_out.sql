ALTER TABLE "campuses" ADD COLUMN "join_code" text;--> statement-breakpoint
ALTER TABLE "run_menu_items" ADD COLUMN "sold_out" boolean DEFAULT false NOT NULL;