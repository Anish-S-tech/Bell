ALTER TABLE "swiggy_links" DROP CONSTRAINT "swiggy_links_client_key_swiggy_clients_key_fk";
--> statement-breakpoint
ALTER TABLE "swiggy_links" ADD CONSTRAINT "swiggy_links_client_key_swiggy_clients_key_fk" FOREIGN KEY ("client_key") REFERENCES "public"."swiggy_clients"("key") ON DELETE cascade ON UPDATE no action;