ALTER TABLE "kitchens" ADD COLUMN "lat" numeric(9, 6);--> statement-breakpoint
ALTER TABLE "kitchens" ADD COLUMN "lng" numeric(9, 6);--> statement-breakpoint
ALTER TABLE "vehicle_assignments" ADD COLUMN "rider_lat" numeric(9, 6);--> statement-breakpoint
ALTER TABLE "vehicle_assignments" ADD COLUMN "rider_lng" numeric(9, 6);--> statement-breakpoint
ALTER TABLE "vehicle_assignments" ADD COLUMN "rider_located_at" timestamp with time zone;