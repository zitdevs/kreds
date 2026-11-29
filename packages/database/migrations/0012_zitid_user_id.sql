ALTER TABLE "users" ADD COLUMN "zitid_user_id" uuid;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_zitid_user_id_unique" UNIQUE("zitid_user_id");