CREATE TABLE "order_platform_sync" (
	"order_id" uuid PRIMARY KEY NOT NULL,
	"status" "order_status" NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "swiggy_user_id" text;--> statement-breakpoint
ALTER TABLE "order_platform_sync" ADD CONSTRAINT "order_platform_sync_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_swiggy_user_id_unique" UNIQUE("swiggy_user_id");