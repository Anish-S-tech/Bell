CREATE TABLE "swiggy_clients" (
	"key" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "swiggy_links" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"client_key" text NOT NULL,
	"access_token_enc" text NOT NULL,
	"refresh_token_enc" text,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "swiggy_links" ADD CONSTRAINT "swiggy_links_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "swiggy_links" ADD CONSTRAINT "swiggy_links_client_key_swiggy_clients_key_fk" FOREIGN KEY ("client_key") REFERENCES "public"."swiggy_clients"("key") ON DELETE no action ON UPDATE no action;