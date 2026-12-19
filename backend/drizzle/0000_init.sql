CREATE TYPE "public"."batch_kitchen_status" AS ENUM('pending', 'sheet_sent', 'packed', 'late', 'picked_up', 'at_desk', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."block_kind" AS ENUM('hostel_men', 'hostel_women', 'academic', 'staff', 'gate', 'canteen');--> statement-breakpoint
CREATE TYPE "public"."calendar_kind" AS ENUM('exam', 'fest', 'holiday');--> statement-breakpoint
CREATE TYPE "public"."campus_mode" AS ENUM('A', 'B', 'C', 'D', 'E');--> statement-breakpoint
CREATE TYPE "public"."container_type" AS ENUM('hot_crate', 'cold_box');--> statement-breakpoint
CREATE TYPE "public"."credit_reason" AS ENUM('late_kitchen', 'probe_out_of_range', 'missing_bag', 'goodwill', 'redeemed');--> statement-breakpoint
CREATE TYPE "public"."handover_type" AS ENUM('N1_canteen_shelf', 'N2_drop_desk', 'N3_restaurant_counter', 'N4_inside_outlet');--> statement-breakpoint
CREATE TYPE "public"."item_category" AS ENUM('meal', 'snack', 'drink', 'dessert', 'grocery');--> statement-breakpoint
CREATE TYPE "public"."kitchen_type" AS ENUM('restaurant', 'canteen', 'inside_outlet', 'instamart');--> statement-breakpoint
CREATE TYPE "public"."lane" AS ENUM('L1', 'L2', 'L3');--> statement-breakpoint
CREATE TYPE "public"."last_bite_status" AS ENUM('listed', 'sold', 'expired');--> statement-breakpoint
CREATE TYPE "public"."notif_channel" AS ENUM('push', 'whatsapp', 'sms');--> statement-breakpoint
CREATE TYPE "public"."notif_kind" AS ENUM('run_open', 'ready', 'reminder', 'late_kitchen', 'credit', 'order_confirmed', 'run_sheet', 'general');--> statement-breakpoint
CREATE TYPE "public"."notif_status" AS ENUM('queued', 'sent', 'failed', 'suppressed');--> statement-breakpoint
CREATE TYPE "public"."order_status" AS ENUM('pending_payment', 'open', 'locked', 'packed', 'in_transit', 'at_handover', 'collected', 'last_bite', 'refunded', 'expired');--> statement-breakpoint
CREATE TYPE "public"."outbox_status" AS ENUM('pending', 'done', 'failed');--> statement-breakpoint
CREATE TYPE "public"."package_status" AS ENUM('created', 'packed', 'in_transit', 'at_handover', 'handed_over', 'last_bite');--> statement-breakpoint
CREATE TYPE "public"."payment_purpose" AS ENUM('order', 'last_bite');--> statement-breakpoint
CREATE TYPE "public"."payment_status" AS ENUM('created', 'captured', 'failed', 'refunded');--> statement-breakpoint
CREATE TYPE "public"."refund_status" AS ENUM('pending', 'processed', 'failed');--> statement-breakpoint
CREATE TYPE "public"."run_status" AS ENUM('scheduled', 'open', 'locked', 'dispatched', 'at_handover', 'closed', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."share_link_status" AS ENUM('open', 'locked', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."staff_role" AS ENUM('rider', 'kitchen_staff', 'attendant', 'campus_admin', 'college_admin', 'ops_admin');--> statement-breakpoint
CREATE TYPE "public"."temperature" AS ENUM('hot', 'cold', 'frozen', 'ambient');--> statement-breakpoint
CREATE TYPE "public"."travel_mode" AS ENUM('walk', 'bike');--> statement-breakpoint
CREATE TYPE "public"."user_type" AS ENUM('student', 'staff', 'visitor');--> statement-breakpoint
CREATE TYPE "public"."vehicle_type" AS ENUM('bike', 'auto');--> statement-breakpoint
CREATE TABLE "audit_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_user_id" uuid,
	"action" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text NOT NULL,
	"before" jsonb,
	"after" jsonb,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "batch_kitchens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"batch_id" uuid NOT NULL,
	"kitchen_id" uuid NOT NULL,
	"status" "batch_kitchen_status" DEFAULT 'pending' NOT NULL,
	"packed_at" timestamp with time zone,
	"picked_up_at" timestamp with time zone,
	"late_notice_at" timestamp with time zone,
	CONSTRAINT "bk_batch_kitchen_uq" UNIQUE("batch_id","kitchen_id"),
	CONSTRAINT "bk_id_batch_uq" UNIQUE("id","batch_id")
);
--> statement-breakpoint
CREATE TABLE "campus_blocks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"campus_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" "block_kind" NOT NULL,
	"curfew" time,
	CONSTRAINT "campus_blocks_campus_id_name_unique" UNIQUE("campus_id","name")
);
--> statement-breakpoint
CREATE TABLE "campus_calendar" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"campus_id" uuid NOT NULL,
	"kind" "calendar_kind" NOT NULL,
	"label" text NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	CONSTRAINT "calendar_range" CHECK ("campus_calendar"."end_date" >= "campus_calendar"."start_date")
);
--> statement-breakpoint
CREATE TABLE "campuses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"city" text NOT NULL,
	"mode" "campus_mode" NOT NULL,
	"language" text DEFAULT 'English' NOT NULL,
	"timezone" text DEFAULT 'Asia/Kolkata' NOT NULL,
	"l2_window_minutes" integer DEFAULT 10 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "campuses_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "container_loads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"container_id" uuid NOT NULL,
	"batch_kitchen_id" uuid NOT NULL,
	"vehicle_assignment_id" uuid,
	"temperature" "temperature" NOT NULL,
	"sealed_at" timestamp with time zone NOT NULL,
	"opened_at" timestamp with time zone,
	CONSTRAINT "load_temp" CHECK ("container_loads"."temperature" IN ('hot', 'cold', 'frozen'))
);
--> statement-breakpoint
CREATE TABLE "containers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"campus_id" uuid NOT NULL,
	"code" text NOT NULL,
	"type" "container_type" NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "containers_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "credit_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"order_id" uuid,
	"amount_paise" integer NOT NULL,
	"reason" "credit_reason" NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "delivery_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"handover_point_id" uuid NOT NULL,
	"arrived_at" timestamp with time zone,
	"ready_sent_at" timestamp with time zone,
	CONSTRAINT "batch_run_point_uq" UNIQUE("run_id","handover_point_id")
);
--> statement-breakpoint
CREATE TABLE "handover_points" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"campus_id" uuid NOT NULL,
	"block_id" uuid,
	"kitchen_id" uuid,
	"name" text NOT NULL,
	"type" "handover_type" NOT NULL,
	"lane" "lane" NOT NULL,
	"has_freezer" boolean DEFAULT false NOT NULL,
	"women_only" boolean DEFAULT false NOT NULL,
	"lat" numeric(9, 6),
	"lng" numeric(9, 6),
	"active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "handover_points_campus_id_name_unique" UNIQUE("campus_id","name")
);
--> statement-breakpoint
CREATE TABLE "kitchens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"campus_id" uuid NOT NULL,
	"name" text NOT NULL,
	"type" "kitchen_type" NOT NULL,
	"on_swiggy" boolean DEFAULT true NOT NULL,
	"whatsapp_phone" text,
	"ride_minutes" integer DEFAULT 0 NOT NULL,
	"max_batch" integer DEFAULT 40 NOT NULL,
	"opens_at" time,
	"closes_at" time,
	"whitelisted" boolean DEFAULT true NOT NULL,
	"commission_bp" integer DEFAULT 2000 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "ride_minutes_nonneg" CHECK ("kitchens"."ride_minutes" >= 0)
);
--> statement-breakpoint
CREATE TABLE "lane_switches" (
	"campus_id" uuid NOT NULL,
	"lane" "lane" NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"changed_by" uuid,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lane_switches_campus_id_lane_pk" PRIMARY KEY("campus_id","lane")
);
--> statement-breakpoint
CREATE TABLE "last_bite_listings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"handover_point_id" uuid NOT NULL,
	"price_paise" integer NOT NULL,
	"listed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" "last_bite_status" DEFAULT 'listed' NOT NULL,
	"buyer_user_id" uuid,
	"sold_at" timestamp with time zone,
	CONSTRAINT "last_bite_listings_order_id_unique" UNIQUE("order_id")
);
--> statement-breakpoint
CREATE TABLE "menu_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kitchen_id" uuid NOT NULL,
	"name" text NOT NULL,
	"category" "item_category" NOT NULL,
	"price_paise" integer NOT NULL,
	"temperature" "temperature" NOT NULL,
	"hold_minutes" integer DEFAULT 60 NOT NULL,
	"is_light" boolean DEFAULT false NOT NULL,
	"whitelisted" boolean DEFAULT true NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "menu_items_kitchen_id_name_unique" UNIQUE("kitchen_id","name"),
	CONSTRAINT "price_positive" CHECK ("menu_items"."price_paise" > 0)
);
--> statement-breakpoint
CREATE TABLE "mess_menu_days" (
	"campus_id" uuid NOT NULL,
	"menu_date" date NOT NULL,
	"meal" text NOT NULL,
	"dishes" text NOT NULL,
	"menu_factor" numeric(4, 2) DEFAULT '1.00' NOT NULL,
	CONSTRAINT "mess_menu_days_campus_id_menu_date_meal_pk" PRIMARY KEY("campus_id","menu_date","meal")
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid,
	"to_phone" text,
	"run_id" uuid,
	"order_id" uuid,
	"channel" "notif_channel" DEFAULT 'push' NOT NULL,
	"kind" "notif_kind" NOT NULL,
	"promotional" boolean DEFAULT false NOT NULL,
	"body" text NOT NULL,
	"status" "notif_status" DEFAULT 'queued' NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "order_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"menu_item_id" uuid NOT NULL,
	"kitchen_id" uuid NOT NULL,
	"name_snapshot" text NOT NULL,
	"unit_price_paise" integer NOT NULL,
	"quantity" integer NOT NULL,
	"temperature" "temperature" NOT NULL,
	CONSTRAINT "qty_positive" CHECK ("order_items"."quantity" > 0)
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"batch_kitchen_id" uuid NOT NULL,
	"kitchen_id" uuid NOT NULL,
	"share_link_id" uuid,
	"lane" "lane" NOT NULL,
	"status" "order_status" DEFAULT 'pending_payment' NOT NULL,
	"bag_code" text NOT NULL,
	"food_paise" integer NOT NULL,
	"fee_base_paise" integer NOT NULL,
	"fee_paise" integer NOT NULL,
	"credit_used_paise" integer DEFAULT 0 NOT NULL,
	"total_paise" integer NOT NULL,
	"on_demand_fee_paise" integer DEFAULT 0 NOT NULL,
	"is_host" boolean DEFAULT false NOT NULL,
	"fee_rule_snapshot" jsonb NOT NULL,
	"delegate_code_hash" text,
	"delegate_expires_at" timestamp with time zone,
	"delegate_attempts" integer DEFAULT 0 NOT NULL,
	"collected_by_user_id" uuid,
	"collected_at" timestamp with time zone,
	"leaving_at" timestamp with time zone,
	"travel_mode" "travel_mode",
	"expected_arrival_at" timestamp with time zone,
	"paid_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "orders_bag_code_unique" UNIQUE("bag_code"),
	CONSTRAINT "orders_amounts" CHECK ("orders"."food_paise" > 0 AND "orders"."fee_paise" >= 0 AND "orders"."total_paise" >= 0 AND "orders"."credit_used_paise" >= 0)
);
--> statement-breakpoint
CREATE TABLE "otp_codes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"phone" text NOT NULL,
	"code_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "outbox_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"aggregate_type" text NOT NULL,
	"aggregate_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" "outbox_status" DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "packages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"batch_kitchen_id" uuid NOT NULL,
	"temperature" "temperature" NOT NULL,
	"label" text NOT NULL,
	"container_load_id" uuid,
	"status" "package_status" DEFAULT 'created' NOT NULL,
	"packed_at" timestamp with time zone,
	CONSTRAINT "packages_label_unique" UNIQUE("label"),
	CONSTRAINT "package_order_bk_temp_uq" UNIQUE("order_id","batch_kitchen_id","temperature"),
	CONSTRAINT "package_temp" CHECK ("packages"."temperature" IN ('hot', 'cold', 'frozen', 'ambient'))
);
--> statement-breakpoint
CREATE TABLE "payment_webhook_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"event_id" text NOT NULL,
	"event_type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"processed_at" timestamp with time zone,
	"status" text DEFAULT 'received' NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_webhook_events_provider_event_id_unique" UNIQUE("provider","event_id")
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"purpose" "payment_purpose" DEFAULT 'order' NOT NULL,
	"order_id" uuid,
	"last_bite_id" uuid,
	"user_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"provider_order_id" text NOT NULL,
	"provider_payment_id" text,
	"amount_paise" integer NOT NULL,
	"status" "payment_status" DEFAULT 'created' NOT NULL,
	"payer_phone" text,
	"payer_vpa" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"captured_at" timestamp with time zone,
	CONSTRAINT "payments_provider_order_id_unique" UNIQUE("provider_order_id")
);
--> statement-breakpoint
CREATE TABLE "pricing_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"campus_id" uuid,
	"lane" "lane" NOT NULL,
	"percent_bp" integer NOT NULL,
	"min_fee_paise" integer NOT NULL,
	"max_fee_paise" integer NOT NULL,
	"host_free_min_members" integer DEFAULT 5 NOT NULL,
	"small_item_price_paise" integer DEFAULT 4000 NOT NULL,
	"small_item_min_basket_paise" integer DEFAULT 4000 NOT NULL,
	"on_demand_fee_paise" integer DEFAULT 2600 NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	CONSTRAINT "fee_bounds" CHECK ("pricing_rules"."min_fee_paise" <= "pricing_rules"."max_fee_paise")
);
--> statement-breakpoint
CREATE TABLE "probe_readings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"container_load_id" uuid NOT NULL,
	"temperature_c" numeric(4, 1) NOT NULL,
	"in_range" boolean NOT NULL,
	"recorded_by" uuid,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "refunds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"payment_id" uuid NOT NULL,
	"amount_paise" integer NOT NULL,
	"reason" text NOT NULL,
	"status" "refund_status" DEFAULT 'pending' NOT NULL,
	"provider_refund_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "run_menu_items" (
	"run_id" uuid NOT NULL,
	"menu_item_id" uuid NOT NULL,
	"featured" boolean DEFAULT false NOT NULL,
	"available" boolean DEFAULT true NOT NULL,
	CONSTRAINT "run_menu_items_run_id_menu_item_id_pk" PRIMARY KEY("run_id","menu_item_id")
);
--> statement-breakpoint
CREATE TABLE "run_schedules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"campus_id" uuid NOT NULL,
	"name" text NOT NULL,
	"lane" "lane" NOT NULL,
	"ready_time" time NOT NULL,
	"ready_day_offset" integer DEFAULT 0 NOT NULL,
	"lock_offset_min" integer NOT NULL,
	"window_min" integer NOT NULL,
	"open_offset_min" integer DEFAULT 195 NOT NULL,
	"days_of_week" integer[] NOT NULL,
	"exam_only" boolean DEFAULT false NOT NULL,
	"women_only" boolean DEFAULT false NOT NULL,
	"capacity" integer NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "run_schedules_campus_id_name_unique" UNIQUE("campus_id","name")
);
--> statement-breakpoint
CREATE TABLE "run_sheet_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_sheet_id" uuid NOT NULL,
	"menu_item_id" uuid NOT NULL,
	"name" text NOT NULL,
	"temperature" "temperature" NOT NULL,
	"total_quantity" integer NOT NULL,
	CONSTRAINT "run_sheet_lines_run_sheet_id_menu_item_id_unique" UNIQUE("run_sheet_id","menu_item_id")
);
--> statement-breakpoint
CREATE TABLE "run_sheets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"batch_kitchen_id" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"locked_at" timestamp with time zone NOT NULL,
	"sent_via" text NOT NULL,
	"sent_at" timestamp with time zone,
	"order_count" integer NOT NULL,
	"bag_codes" text[] NOT NULL,
	CONSTRAINT "run_sheets_batch_kitchen_id_unique" UNIQUE("batch_kitchen_id")
);
--> statement-breakpoint
CREATE TABLE "run_waitlist" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"notified_at" timestamp with time zone,
	CONSTRAINT "run_waitlist_run_id_user_id_unique" UNIQUE("run_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"campus_id" uuid NOT NULL,
	"schedule_id" uuid,
	"name" text NOT NULL,
	"lane" "lane" NOT NULL,
	"service_date" date NOT NULL,
	"opens_at" timestamp with time zone NOT NULL,
	"lock_at" timestamp with time zone NOT NULL,
	"pack_by" timestamp with time zone NOT NULL,
	"ready_at" timestamp with time zone NOT NULL,
	"window_end_at" timestamp with time zone NOT NULL,
	"last_bite_at" timestamp with time zone NOT NULL,
	"capacity" integer NOT NULL,
	"women_only" boolean DEFAULT false NOT NULL,
	"is_last_of_night" boolean DEFAULT false NOT NULL,
	"forecast_orders" integer,
	"status" "run_status" DEFAULT 'scheduled' NOT NULL,
	"trigger_sent_at" timestamp with time zone,
	"reminder_sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "runs_schedule_date_uq" UNIQUE("schedule_id","service_date"),
	CONSTRAINT "runs_timeline" CHECK ("runs"."opens_at" <= "runs"."lock_at" AND "runs"."lock_at" < "runs"."ready_at" AND "runs"."ready_at" < "runs"."window_end_at")
);
--> statement-breakpoint
CREATE TABLE "scan_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"type" text NOT NULL,
	"actor_user_id" uuid,
	"run_id" uuid,
	"order_id" uuid,
	"package_id" uuid,
	"batch_kitchen_id" uuid,
	"container_load_id" uuid,
	"handover_point_id" uuid,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"meta" jsonb
);
--> statement-breakpoint
CREATE TABLE "schedule_menu_items" (
	"schedule_id" uuid NOT NULL,
	"menu_item_id" uuid NOT NULL,
	CONSTRAINT "schedule_menu_items_schedule_id_menu_item_id_pk" PRIMARY KEY("schedule_id","menu_item_id")
);
--> statement-breakpoint
CREATE TABLE "share_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"run_id" uuid NOT NULL,
	"kitchen_id" uuid NOT NULL,
	"handover_point_id" uuid NOT NULL,
	"host_user_id" uuid NOT NULL,
	"status" "share_link_status" DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "share_links_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "staff_roles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"role" "staff_role" NOT NULL,
	"campus_id" uuid,
	"kitchen_id" uuid,
	"handover_point_id" uuid
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"phone" text NOT NULL,
	"name" text NOT NULL,
	"type" "user_type" DEFAULT 'student' NOT NULL,
	"campus_id" uuid,
	"default_handover_point_id" uuid,
	"push_token" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_phone_unique" UNIQUE("phone")
);
--> statement-breakpoint
CREATE TABLE "vehicle_assignments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"batch_kitchen_id" uuid NOT NULL,
	"rider_user_id" uuid,
	"vehicle_type" "vehicle_type" NOT NULL,
	"order_count" integer NOT NULL,
	"booked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"departed_at" timestamp with time zone,
	"arrived_at" timestamp with time zone,
	"left_desk_at" timestamp with time zone,
	CONSTRAINT "bike_capacity" CHECK ("vehicle_assignments"."vehicle_type" <> 'bike' OR "vehicle_assignments"."order_count" <= 8)
);
--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "batch_kitchens" ADD CONSTRAINT "batch_kitchens_batch_id_delivery_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."delivery_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "batch_kitchens" ADD CONSTRAINT "batch_kitchens_kitchen_id_kitchens_id_fk" FOREIGN KEY ("kitchen_id") REFERENCES "public"."kitchens"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campus_blocks" ADD CONSTRAINT "campus_blocks_campus_id_campuses_id_fk" FOREIGN KEY ("campus_id") REFERENCES "public"."campuses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campus_calendar" ADD CONSTRAINT "campus_calendar_campus_id_campuses_id_fk" FOREIGN KEY ("campus_id") REFERENCES "public"."campuses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "container_loads" ADD CONSTRAINT "container_loads_container_id_containers_id_fk" FOREIGN KEY ("container_id") REFERENCES "public"."containers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "container_loads" ADD CONSTRAINT "container_loads_batch_kitchen_id_batch_kitchens_id_fk" FOREIGN KEY ("batch_kitchen_id") REFERENCES "public"."batch_kitchens"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "container_loads" ADD CONSTRAINT "container_loads_vehicle_assignment_id_vehicle_assignments_id_fk" FOREIGN KEY ("vehicle_assignment_id") REFERENCES "public"."vehicle_assignments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "containers" ADD CONSTRAINT "containers_campus_id_campuses_id_fk" FOREIGN KEY ("campus_id") REFERENCES "public"."campuses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_entries" ADD CONSTRAINT "credit_entries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_entries" ADD CONSTRAINT "credit_entries_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_batches" ADD CONSTRAINT "delivery_batches_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_batches" ADD CONSTRAINT "delivery_batches_handover_point_id_handover_points_id_fk" FOREIGN KEY ("handover_point_id") REFERENCES "public"."handover_points"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "handover_points" ADD CONSTRAINT "handover_points_campus_id_campuses_id_fk" FOREIGN KEY ("campus_id") REFERENCES "public"."campuses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "handover_points" ADD CONSTRAINT "handover_points_block_id_campus_blocks_id_fk" FOREIGN KEY ("block_id") REFERENCES "public"."campus_blocks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "handover_points" ADD CONSTRAINT "handover_points_kitchen_id_kitchens_id_fk" FOREIGN KEY ("kitchen_id") REFERENCES "public"."kitchens"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kitchens" ADD CONSTRAINT "kitchens_campus_id_campuses_id_fk" FOREIGN KEY ("campus_id") REFERENCES "public"."campuses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lane_switches" ADD CONSTRAINT "lane_switches_campus_id_campuses_id_fk" FOREIGN KEY ("campus_id") REFERENCES "public"."campuses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "last_bite_listings" ADD CONSTRAINT "last_bite_listings_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "last_bite_listings" ADD CONSTRAINT "last_bite_listings_handover_point_id_handover_points_id_fk" FOREIGN KEY ("handover_point_id") REFERENCES "public"."handover_points"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "last_bite_listings" ADD CONSTRAINT "last_bite_listings_buyer_user_id_users_id_fk" FOREIGN KEY ("buyer_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_kitchen_id_kitchens_id_fk" FOREIGN KEY ("kitchen_id") REFERENCES "public"."kitchens"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mess_menu_days" ADD CONSTRAINT "mess_menu_days_campus_id_campuses_id_fk" FOREIGN KEY ("campus_id") REFERENCES "public"."campuses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_menu_item_id_menu_items_id_fk" FOREIGN KEY ("menu_item_id") REFERENCES "public"."menu_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_kitchen_id_kitchens_id_fk" FOREIGN KEY ("kitchen_id") REFERENCES "public"."kitchens"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_batch_id_delivery_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."delivery_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_kitchen_id_kitchens_id_fk" FOREIGN KEY ("kitchen_id") REFERENCES "public"."kitchens"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_share_link_id_share_links_id_fk" FOREIGN KEY ("share_link_id") REFERENCES "public"."share_links"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_collected_by_user_id_users_id_fk" FOREIGN KEY ("collected_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_bk_same_batch_fk" FOREIGN KEY ("batch_kitchen_id","batch_id") REFERENCES "public"."batch_kitchens"("id","batch_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "packages" ADD CONSTRAINT "packages_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "packages" ADD CONSTRAINT "packages_batch_kitchen_id_batch_kitchens_id_fk" FOREIGN KEY ("batch_kitchen_id") REFERENCES "public"."batch_kitchens"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "packages" ADD CONSTRAINT "packages_container_load_id_container_loads_id_fk" FOREIGN KEY ("container_load_id") REFERENCES "public"."container_loads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pricing_rules" ADD CONSTRAINT "pricing_rules_campus_id_campuses_id_fk" FOREIGN KEY ("campus_id") REFERENCES "public"."campuses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "probe_readings" ADD CONSTRAINT "probe_readings_container_load_id_container_loads_id_fk" FOREIGN KEY ("container_load_id") REFERENCES "public"."container_loads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "probe_readings" ADD CONSTRAINT "probe_readings_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_menu_items" ADD CONSTRAINT "run_menu_items_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_menu_items" ADD CONSTRAINT "run_menu_items_menu_item_id_menu_items_id_fk" FOREIGN KEY ("menu_item_id") REFERENCES "public"."menu_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_schedules" ADD CONSTRAINT "run_schedules_campus_id_campuses_id_fk" FOREIGN KEY ("campus_id") REFERENCES "public"."campuses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_sheet_lines" ADD CONSTRAINT "run_sheet_lines_run_sheet_id_run_sheets_id_fk" FOREIGN KEY ("run_sheet_id") REFERENCES "public"."run_sheets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_sheet_lines" ADD CONSTRAINT "run_sheet_lines_menu_item_id_menu_items_id_fk" FOREIGN KEY ("menu_item_id") REFERENCES "public"."menu_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_sheets" ADD CONSTRAINT "run_sheets_batch_kitchen_id_batch_kitchens_id_fk" FOREIGN KEY ("batch_kitchen_id") REFERENCES "public"."batch_kitchens"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_waitlist" ADD CONSTRAINT "run_waitlist_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_waitlist" ADD CONSTRAINT "run_waitlist_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_campus_id_campuses_id_fk" FOREIGN KEY ("campus_id") REFERENCES "public"."campuses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_schedule_id_run_schedules_id_fk" FOREIGN KEY ("schedule_id") REFERENCES "public"."run_schedules"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scan_events" ADD CONSTRAINT "scan_events_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scan_events" ADD CONSTRAINT "scan_events_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scan_events" ADD CONSTRAINT "scan_events_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scan_events" ADD CONSTRAINT "scan_events_package_id_packages_id_fk" FOREIGN KEY ("package_id") REFERENCES "public"."packages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scan_events" ADD CONSTRAINT "scan_events_batch_kitchen_id_batch_kitchens_id_fk" FOREIGN KEY ("batch_kitchen_id") REFERENCES "public"."batch_kitchens"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scan_events" ADD CONSTRAINT "scan_events_container_load_id_container_loads_id_fk" FOREIGN KEY ("container_load_id") REFERENCES "public"."container_loads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scan_events" ADD CONSTRAINT "scan_events_handover_point_id_handover_points_id_fk" FOREIGN KEY ("handover_point_id") REFERENCES "public"."handover_points"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_menu_items" ADD CONSTRAINT "schedule_menu_items_schedule_id_run_schedules_id_fk" FOREIGN KEY ("schedule_id") REFERENCES "public"."run_schedules"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_menu_items" ADD CONSTRAINT "schedule_menu_items_menu_item_id_menu_items_id_fk" FOREIGN KEY ("menu_item_id") REFERENCES "public"."menu_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "share_links" ADD CONSTRAINT "share_links_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "share_links" ADD CONSTRAINT "share_links_kitchen_id_kitchens_id_fk" FOREIGN KEY ("kitchen_id") REFERENCES "public"."kitchens"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "share_links" ADD CONSTRAINT "share_links_handover_point_id_handover_points_id_fk" FOREIGN KEY ("handover_point_id") REFERENCES "public"."handover_points"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "share_links" ADD CONSTRAINT "share_links_host_user_id_users_id_fk" FOREIGN KEY ("host_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_roles" ADD CONSTRAINT "staff_roles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_roles" ADD CONSTRAINT "staff_roles_campus_id_campuses_id_fk" FOREIGN KEY ("campus_id") REFERENCES "public"."campuses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_roles" ADD CONSTRAINT "staff_roles_kitchen_id_kitchens_id_fk" FOREIGN KEY ("kitchen_id") REFERENCES "public"."kitchens"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_roles" ADD CONSTRAINT "staff_roles_handover_point_id_handover_points_id_fk" FOREIGN KEY ("handover_point_id") REFERENCES "public"."handover_points"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_campus_id_campuses_id_fk" FOREIGN KEY ("campus_id") REFERENCES "public"."campuses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_default_handover_point_id_handover_points_id_fk" FOREIGN KEY ("default_handover_point_id") REFERENCES "public"."handover_points"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vehicle_assignments" ADD CONSTRAINT "vehicle_assignments_batch_kitchen_id_batch_kitchens_id_fk" FOREIGN KEY ("batch_kitchen_id") REFERENCES "public"."batch_kitchens"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vehicle_assignments" ADD CONSTRAINT "vehicle_assignments_rider_user_id_users_id_fk" FOREIGN KEY ("rider_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "container_one_open_load" ON "container_loads" USING btree ("container_id") WHERE "container_loads"."opened_at" IS NULL;--> statement-breakpoint
CREATE INDEX "credit_user_idx" ON "credit_entries" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "credit_once_per_order_reason" ON "credit_entries" USING btree ("order_id","reason") WHERE "credit_entries"."reason" <> 'redeemed' AND "credit_entries"."order_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "notif_user_idx" ON "notifications" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "notif_status_idx" ON "notifications" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "notif_one_promo_per_run" ON "notifications" USING btree ("user_id","run_id") WHERE "notifications"."promotional" = true;--> statement-breakpoint
CREATE INDEX "order_items_order_idx" ON "order_items" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "orders_user_idx" ON "orders" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "orders_run_idx" ON "orders" USING btree ("run_id","status");--> statement-breakpoint
CREATE INDEX "orders_bk_idx" ON "orders" USING btree ("batch_kitchen_id");--> statement-breakpoint
CREATE INDEX "otp_phone_idx" ON "otp_codes" USING btree ("phone");--> statement-breakpoint
CREATE INDEX "outbox_pending_idx" ON "outbox_events" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "packages_bk_idx" ON "packages" USING btree ("batch_kitchen_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payments_one_capture_per_order" ON "payments" USING btree ("order_id") WHERE "payments"."status" = 'captured' AND "payments"."order_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "payments_order_idx" ON "payments" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "runs_campus_ready_idx" ON "runs" USING btree ("campus_id","ready_at");--> statement-breakpoint
CREATE INDEX "scan_order_idx" ON "scan_events" USING btree ("order_id","occurred_at");--> statement-breakpoint
CREATE INDEX "scan_run_idx" ON "scan_events" USING btree ("run_id","type");--> statement-breakpoint
CREATE INDEX "staff_roles_user_idx" ON "staff_roles" USING btree ("user_id");