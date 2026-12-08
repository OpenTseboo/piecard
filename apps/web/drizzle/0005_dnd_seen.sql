ALTER TABLE "participant" ADD COLUMN "seen_message_id" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE "participant" SET "seen_message_id" = "last_read_message_id";
