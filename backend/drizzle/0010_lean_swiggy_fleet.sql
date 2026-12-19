ALTER TYPE "public"."credit_reason" ADD VALUE IF NOT EXISTS 'food_age';--> statement-breakpoint
ALTER TABLE "packages" DROP CONSTRAINT IF EXISTS "packages_container_load_id_container_loads_id_fk";--> statement-breakpoint
ALTER TABLE "scan_events" DROP CONSTRAINT IF EXISTS "scan_events_container_load_id_container_loads_id_fk";--> statement-breakpoint
ALTER TABLE "packages" DROP COLUMN IF EXISTS "container_load_id";--> statement-breakpoint
ALTER TABLE "scan_events" DROP COLUMN IF EXISTS "container_load_id";--> statement-breakpoint
DROP TABLE IF EXISTS "probe_readings" CASCADE;--> statement-breakpoint
DROP TABLE IF EXISTS "container_loads" CASCADE;--> statement-breakpoint
DROP TABLE IF EXISTS "containers" CASCADE;--> statement-breakpoint
DROP TYPE IF EXISTS "public"."container_type";--> statement-breakpoint
ALTER TABLE "campuses" ADD COLUMN "require_student_rewards" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "student_rewards_verified" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "run_schedules" ADD COLUMN "slot_minutes" integer;--> statement-breakpoint
ALTER TABLE "run_schedules" ADD COLUMN "slot_cap" integer;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "slot_minutes" integer;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "slot_cap" integer;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "slot_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "vehicle_assignments" ADD COLUMN "bag_codes" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "vehicle_assignments" ADD COLUMN "dispatch_ref" text;--> statement-breakpoint
ALTER TABLE "vehicle_assignments" ADD COLUMN "dispatch_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "vehicle_assignments" ADD COLUMN "rider_name" text;--> statement-breakpoint
ALTER TABLE "vehicle_assignments" ADD COLUMN "delivered_photo_url" text;--> statement-breakpoint
CREATE UNIQUE INDEX "vehicle_dispatch_ref_uq" ON "vehicle_assignments" USING btree ("dispatch_ref") WHERE "vehicle_assignments"."dispatch_ref" IS NOT NULL;
