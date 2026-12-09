CREATE TABLE "phone_call" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"direction" text NOT NULL,
	"remote" text NOT NULL,
	"contact_id" uuid,
	"status" text NOT NULL,
	"channel" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"answered_at" timestamp with time zone,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "phone_call" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "phone_contact" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"company" text,
	"role" text,
	"email" text,
	"note" text,
	"tone" text,
	"ring_through" boolean DEFAULT false NOT NULL,
	"numbers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "phone_contact" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "sip_account" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"server" text NOT NULL,
	"username" text NOT NULL,
	"password" text NOT NULL,
	"display_name" text NOT NULL,
	"number" text NOT NULL,
	"transport" text DEFAULT 'tls' NOT NULL,
	"clir" boolean DEFAULT false NOT NULL,
	"allow_premium" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sip_account_userId_unique" UNIQUE("user_id")
);
--> statement-breakpoint
ALTER TABLE "sip_account" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "reminder" ALTER COLUMN "message_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "reminder" ADD COLUMN "phone_call_id" uuid;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "phone_seen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspace" ADD COLUMN "phone" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "phone_call" ADD CONSTRAINT "phone_call_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phone_call" ADD CONSTRAINT "phone_call_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phone_call" ADD CONSTRAINT "phone_call_contact_id_phone_contact_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."phone_contact"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phone_contact" ADD CONSTRAINT "phone_contact_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phone_contact" ADD CONSTRAINT "phone_contact_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sip_account" ADD CONSTRAINT "sip_account_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sip_account" ADD CONSTRAINT "sip_account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "phone_call_user_id_started_at_index" ON "phone_call" USING btree ("user_id","started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "phone_contact_user_id_index" ON "phone_contact" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "phone_contact_numbers" ON "phone_contact" USING gin ("numbers");--> statement-breakpoint
ALTER TABLE "reminder" ADD CONSTRAINT "reminder_phone_call_id_phone_call_id_fk" FOREIGN KEY ("phone_call_id") REFERENCES "public"."phone_call"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminder" ADD CONSTRAINT "reminder_userId_phoneCallId_unique" UNIQUE("user_id","phone_call_id");--> statement-breakpoint
ALTER TABLE "reminder" ADD CONSTRAINT "reminder_one_target" CHECK (num_nonnulls("reminder"."message_id", "reminder"."phone_call_id") = 1);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "phone_call" AS PERMISSIVE FOR ALL TO public USING (workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK (workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "phone_contact" AS PERMISSIVE FOR ALL TO public USING (workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK (workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "sip_account" AS PERMISSIVE FOR ALL TO public USING (workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK (workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid);