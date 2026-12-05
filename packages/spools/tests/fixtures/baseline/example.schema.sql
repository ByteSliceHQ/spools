CREATE TABLE IF NOT EXISTS "public"."companies" ("id" text NOT NULL PRIMARY KEY, "created_at" timestamptz(3) NOT NULL DEFAULT now(), "updated_at" timestamptz(3) NOT NULL, "created_by" text, "last_activity_at" timestamptz(3), "last_contacted_at" timestamptz(3), "next_task_due" date, "name" text NOT NULL, "domain" text, "industry" text, "employees" float8);
ALTER TABLE "public"."companies" ADD COLUMN IF NOT EXISTS "id" text;
ALTER TABLE "public"."companies" ADD COLUMN IF NOT EXISTS "created_at" timestamptz(3) DEFAULT now();
ALTER TABLE "public"."companies" ADD COLUMN IF NOT EXISTS "updated_at" timestamptz(3);
ALTER TABLE "public"."companies" ADD COLUMN IF NOT EXISTS "created_by" text;
ALTER TABLE "public"."companies" ADD COLUMN IF NOT EXISTS "last_activity_at" timestamptz(3);
ALTER TABLE "public"."companies" ADD COLUMN IF NOT EXISTS "last_contacted_at" timestamptz(3);
ALTER TABLE "public"."companies" ADD COLUMN IF NOT EXISTS "next_task_due" date;
ALTER TABLE "public"."companies" ADD COLUMN IF NOT EXISTS "name" text;
ALTER TABLE "public"."companies" ADD COLUMN IF NOT EXISTS "domain" text;
ALTER TABLE "public"."companies" ADD COLUMN IF NOT EXISTS "industry" text;
ALTER TABLE "public"."companies" ADD COLUMN IF NOT EXISTS "employees" float8;
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT a.attname AS name FROM pg_attribute a
    WHERE a.attrelid = '"public"."companies"'::regclass
      AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull AND NOT a.atthasdef
      AND a.attname <> ALL (ARRAY['id', 'created_at', 'updated_at', 'created_by', 'last_activity_at', 'last_contacted_at', 'next_task_due', 'name', 'domain', 'industry', 'employees']::text[])
  LOOP
    EXECUTE format('ALTER TABLE "public"."companies" ALTER COLUMN %I DROP NOT NULL', stale.name);
  END LOOP;
END $$;
ALTER TABLE "public"."companies" ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS "public"."contacts" ("id" text NOT NULL PRIMARY KEY, "created_at" timestamptz(3) NOT NULL DEFAULT now(), "updated_at" timestamptz(3) NOT NULL, "created_by" text, "last_activity_at" timestamptz(3), "last_contacted_at" timestamptz(3), "next_task_due" date, "name" text NOT NULL, "email" text, "phone" text, "company_id" text, "status" text DEFAULT 'lead', "source" text, "owner" text, "notes" text);
ALTER TABLE "public"."contacts" ADD COLUMN IF NOT EXISTS "id" text;
ALTER TABLE "public"."contacts" ADD COLUMN IF NOT EXISTS "created_at" timestamptz(3) DEFAULT now();
ALTER TABLE "public"."contacts" ADD COLUMN IF NOT EXISTS "updated_at" timestamptz(3);
ALTER TABLE "public"."contacts" ADD COLUMN IF NOT EXISTS "created_by" text;
ALTER TABLE "public"."contacts" ADD COLUMN IF NOT EXISTS "last_activity_at" timestamptz(3);
ALTER TABLE "public"."contacts" ADD COLUMN IF NOT EXISTS "last_contacted_at" timestamptz(3);
ALTER TABLE "public"."contacts" ADD COLUMN IF NOT EXISTS "next_task_due" date;
ALTER TABLE "public"."contacts" ADD COLUMN IF NOT EXISTS "name" text;
ALTER TABLE "public"."contacts" ADD COLUMN IF NOT EXISTS "email" text;
ALTER TABLE "public"."contacts" ADD COLUMN IF NOT EXISTS "phone" text;
ALTER TABLE "public"."contacts" ADD COLUMN IF NOT EXISTS "company_id" text;
ALTER TABLE "public"."contacts" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'lead';
ALTER TABLE "public"."contacts" ADD COLUMN IF NOT EXISTS "source" text;
ALTER TABLE "public"."contacts" ADD COLUMN IF NOT EXISTS "owner" text;
ALTER TABLE "public"."contacts" ADD COLUMN IF NOT EXISTS "notes" text;
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT a.attname AS name FROM pg_attribute a
    WHERE a.attrelid = '"public"."contacts"'::regclass
      AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull AND NOT a.atthasdef
      AND a.attname <> ALL (ARRAY['id', 'created_at', 'updated_at', 'created_by', 'last_activity_at', 'last_contacted_at', 'next_task_due', 'name', 'email', 'phone', 'company_id', 'status', 'source', 'owner', 'notes']::text[])
  LOOP
    EXECUTE format('ALTER TABLE "public"."contacts" ALTER COLUMN %I DROP NOT NULL', stale.name);
  END LOOP;
END $$;
ALTER TABLE "public"."contacts" ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS "public"."deals" ("id" text NOT NULL PRIMARY KEY, "created_at" timestamptz(3) NOT NULL DEFAULT now(), "updated_at" timestamptz(3) NOT NULL, "created_by" text, "last_activity_at" timestamptz(3), "last_contacted_at" timestamptz(3), "next_task_due" date, "title" text NOT NULL, "value" numeric(14,2), "stage" text DEFAULT 'discovery', "company_id" text, "contact_id" text, "close_date" date, "owner" text);
ALTER TABLE "public"."deals" ADD COLUMN IF NOT EXISTS "id" text;
ALTER TABLE "public"."deals" ADD COLUMN IF NOT EXISTS "created_at" timestamptz(3) DEFAULT now();
ALTER TABLE "public"."deals" ADD COLUMN IF NOT EXISTS "updated_at" timestamptz(3);
ALTER TABLE "public"."deals" ADD COLUMN IF NOT EXISTS "created_by" text;
ALTER TABLE "public"."deals" ADD COLUMN IF NOT EXISTS "last_activity_at" timestamptz(3);
ALTER TABLE "public"."deals" ADD COLUMN IF NOT EXISTS "last_contacted_at" timestamptz(3);
ALTER TABLE "public"."deals" ADD COLUMN IF NOT EXISTS "next_task_due" date;
ALTER TABLE "public"."deals" ADD COLUMN IF NOT EXISTS "title" text;
ALTER TABLE "public"."deals" ADD COLUMN IF NOT EXISTS "value" numeric(14,2);
ALTER TABLE "public"."deals" ADD COLUMN IF NOT EXISTS "stage" text DEFAULT 'discovery';
ALTER TABLE "public"."deals" ADD COLUMN IF NOT EXISTS "company_id" text;
ALTER TABLE "public"."deals" ADD COLUMN IF NOT EXISTS "contact_id" text;
ALTER TABLE "public"."deals" ADD COLUMN IF NOT EXISTS "close_date" date;
ALTER TABLE "public"."deals" ADD COLUMN IF NOT EXISTS "owner" text;
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT a.attname AS name FROM pg_attribute a
    WHERE a.attrelid = '"public"."deals"'::regclass
      AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull AND NOT a.atthasdef
      AND a.attname <> ALL (ARRAY['id', 'created_at', 'updated_at', 'created_by', 'last_activity_at', 'last_contacted_at', 'next_task_due', 'title', 'value', 'stage', 'company_id', 'contact_id', 'close_date', 'owner']::text[])
  LOOP
    EXECUTE format('ALTER TABLE "public"."deals" ALTER COLUMN %I DROP NOT NULL', stale.name);
  END LOOP;
END $$;
ALTER TABLE "public"."deals" ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS "public"."activities" ("id" text NOT NULL PRIMARY KEY, "created_at" timestamptz(3) NOT NULL DEFAULT now(), "object_key" text NOT NULL, "record_id" text NOT NULL, "kind" text NOT NULL, "summary" text NOT NULL, "body" text, "actor" text, "actor_id" text, "occurred_at" timestamptz(3), "outcome" text, "field" text, "external_id" text, "scope" text);
ALTER TABLE "public"."activities" ADD COLUMN IF NOT EXISTS "id" text;
ALTER TABLE "public"."activities" ADD COLUMN IF NOT EXISTS "created_at" timestamptz(3) DEFAULT now();
ALTER TABLE "public"."activities" ADD COLUMN IF NOT EXISTS "object_key" text;
ALTER TABLE "public"."activities" ADD COLUMN IF NOT EXISTS "record_id" text;
ALTER TABLE "public"."activities" ADD COLUMN IF NOT EXISTS "kind" text;
ALTER TABLE "public"."activities" ADD COLUMN IF NOT EXISTS "summary" text;
ALTER TABLE "public"."activities" ADD COLUMN IF NOT EXISTS "body" text;
ALTER TABLE "public"."activities" ADD COLUMN IF NOT EXISTS "actor" text;
ALTER TABLE "public"."activities" ADD COLUMN IF NOT EXISTS "actor_id" text;
ALTER TABLE "public"."activities" ADD COLUMN IF NOT EXISTS "occurred_at" timestamptz(3);
ALTER TABLE "public"."activities" ADD COLUMN IF NOT EXISTS "outcome" text;
ALTER TABLE "public"."activities" ADD COLUMN IF NOT EXISTS "field" text;
ALTER TABLE "public"."activities" ADD COLUMN IF NOT EXISTS "external_id" text;
ALTER TABLE "public"."activities" ADD COLUMN IF NOT EXISTS "scope" text;
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT a.attname AS name FROM pg_attribute a
    WHERE a.attrelid = '"public"."activities"'::regclass
      AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull AND NOT a.atthasdef
      AND a.attname <> ALL (ARRAY['id', 'created_at', 'object_key', 'record_id', 'kind', 'summary', 'body', 'actor', 'actor_id', 'occurred_at', 'outcome', 'field', 'external_id', 'scope']::text[])
  LOOP
    EXECUTE format('ALTER TABLE "public"."activities" ALTER COLUMN %I DROP NOT NULL', stale.name);
  END LOOP;
END $$;
ALTER TABLE "public"."activities" ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS "public"."tasks" ("id" text NOT NULL PRIMARY KEY, "created_at" timestamptz(3) NOT NULL DEFAULT now(), "updated_at" timestamptz(3) NOT NULL, "title" text NOT NULL, "due_date" date, "completed_at" timestamptz(3), "completed_by" text, "assignee_id" text, "object_key" text, "record_id" text, "created_by" text, "scope" text);
ALTER TABLE "public"."tasks" ADD COLUMN IF NOT EXISTS "id" text;
ALTER TABLE "public"."tasks" ADD COLUMN IF NOT EXISTS "created_at" timestamptz(3) DEFAULT now();
ALTER TABLE "public"."tasks" ADD COLUMN IF NOT EXISTS "updated_at" timestamptz(3);
ALTER TABLE "public"."tasks" ADD COLUMN IF NOT EXISTS "title" text;
ALTER TABLE "public"."tasks" ADD COLUMN IF NOT EXISTS "due_date" date;
ALTER TABLE "public"."tasks" ADD COLUMN IF NOT EXISTS "completed_at" timestamptz(3);
ALTER TABLE "public"."tasks" ADD COLUMN IF NOT EXISTS "completed_by" text;
ALTER TABLE "public"."tasks" ADD COLUMN IF NOT EXISTS "assignee_id" text;
ALTER TABLE "public"."tasks" ADD COLUMN IF NOT EXISTS "object_key" text;
ALTER TABLE "public"."tasks" ADD COLUMN IF NOT EXISTS "record_id" text;
ALTER TABLE "public"."tasks" ADD COLUMN IF NOT EXISTS "created_by" text;
ALTER TABLE "public"."tasks" ADD COLUMN IF NOT EXISTS "scope" text;
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT a.attname AS name FROM pg_attribute a
    WHERE a.attrelid = '"public"."tasks"'::regclass
      AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull AND NOT a.atthasdef
      AND a.attname <> ALL (ARRAY['id', 'created_at', 'updated_at', 'title', 'due_date', 'completed_at', 'completed_by', 'assignee_id', 'object_key', 'record_id', 'created_by', 'scope']::text[])
  LOOP
    EXECUTE format('ALTER TABLE "public"."tasks" ALTER COLUMN %I DROP NOT NULL', stale.name);
  END LOOP;
END $$;
ALTER TABLE "public"."tasks" ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS "public"."notes" ("id" text NOT NULL PRIMARY KEY, "created_at" timestamptz(3) NOT NULL DEFAULT now(), "updated_at" timestamptz(3) NOT NULL, "title" text NOT NULL, "body" text NOT NULL, "object_key" text, "record_id" text, "author_id" text, "author_name" text, "scope" text);
ALTER TABLE "public"."notes" ADD COLUMN IF NOT EXISTS "id" text;
ALTER TABLE "public"."notes" ADD COLUMN IF NOT EXISTS "created_at" timestamptz(3) DEFAULT now();
ALTER TABLE "public"."notes" ADD COLUMN IF NOT EXISTS "updated_at" timestamptz(3);
ALTER TABLE "public"."notes" ADD COLUMN IF NOT EXISTS "title" text;
ALTER TABLE "public"."notes" ADD COLUMN IF NOT EXISTS "body" text;
ALTER TABLE "public"."notes" ADD COLUMN IF NOT EXISTS "object_key" text;
ALTER TABLE "public"."notes" ADD COLUMN IF NOT EXISTS "record_id" text;
ALTER TABLE "public"."notes" ADD COLUMN IF NOT EXISTS "author_id" text;
ALTER TABLE "public"."notes" ADD COLUMN IF NOT EXISTS "author_name" text;
ALTER TABLE "public"."notes" ADD COLUMN IF NOT EXISTS "scope" text;
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT a.attname AS name FROM pg_attribute a
    WHERE a.attrelid = '"public"."notes"'::regclass
      AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull AND NOT a.atthasdef
      AND a.attname <> ALL (ARRAY['id', 'created_at', 'updated_at', 'title', 'body', 'object_key', 'record_id', 'author_id', 'author_name', 'scope']::text[])
  LOOP
    EXECUTE format('ALTER TABLE "public"."notes" ALTER COLUMN %I DROP NOT NULL', stale.name);
  END LOOP;
END $$;
ALTER TABLE "public"."notes" ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS "public"."saved_views" ("id" text NOT NULL PRIMARY KEY, "created_at" timestamptz(3) NOT NULL DEFAULT now(), "updated_at" timestamptz(3) NOT NULL, "object_key" text NOT NULL, "key" text, "label" text NOT NULL, "settings" text NOT NULL, "created_by" text);
ALTER TABLE "public"."saved_views" ADD COLUMN IF NOT EXISTS "id" text;
ALTER TABLE "public"."saved_views" ADD COLUMN IF NOT EXISTS "created_at" timestamptz(3) DEFAULT now();
ALTER TABLE "public"."saved_views" ADD COLUMN IF NOT EXISTS "updated_at" timestamptz(3);
ALTER TABLE "public"."saved_views" ADD COLUMN IF NOT EXISTS "object_key" text;
ALTER TABLE "public"."saved_views" ADD COLUMN IF NOT EXISTS "key" text;
ALTER TABLE "public"."saved_views" ADD COLUMN IF NOT EXISTS "label" text;
ALTER TABLE "public"."saved_views" ADD COLUMN IF NOT EXISTS "settings" text;
ALTER TABLE "public"."saved_views" ADD COLUMN IF NOT EXISTS "created_by" text;
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT a.attname AS name FROM pg_attribute a
    WHERE a.attrelid = '"public"."saved_views"'::regclass
      AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull AND NOT a.atthasdef
      AND a.attname <> ALL (ARRAY['id', 'created_at', 'updated_at', 'object_key', 'key', 'label', 'settings', 'created_by']::text[])
  LOOP
    EXECUTE format('ALTER TABLE "public"."saved_views" ALTER COLUMN %I DROP NOT NULL', stale.name);
  END LOOP;
END $$;
ALTER TABLE "public"."saved_views" ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS "public"."favorites" ("id" text NOT NULL PRIMARY KEY, "created_at" timestamptz(3) NOT NULL DEFAULT now(), "user_id" text NOT NULL, "object_key" text NOT NULL, "record_id" text NOT NULL, "scope" text);
ALTER TABLE "public"."favorites" ADD COLUMN IF NOT EXISTS "id" text;
ALTER TABLE "public"."favorites" ADD COLUMN IF NOT EXISTS "created_at" timestamptz(3) DEFAULT now();
ALTER TABLE "public"."favorites" ADD COLUMN IF NOT EXISTS "user_id" text;
ALTER TABLE "public"."favorites" ADD COLUMN IF NOT EXISTS "object_key" text;
ALTER TABLE "public"."favorites" ADD COLUMN IF NOT EXISTS "record_id" text;
ALTER TABLE "public"."favorites" ADD COLUMN IF NOT EXISTS "scope" text;
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT a.attname AS name FROM pg_attribute a
    WHERE a.attrelid = '"public"."favorites"'::regclass
      AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull AND NOT a.atthasdef
      AND a.attname <> ALL (ARRAY['id', 'created_at', 'user_id', 'object_key', 'record_id', 'scope']::text[])
  LOOP
    EXECUTE format('ALTER TABLE "public"."favorites" ALTER COLUMN %I DROP NOT NULL', stale.name);
  END LOOP;
END $$;
ALTER TABLE "public"."favorites" ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS "public"."email_suppressions" ("email" text NOT NULL PRIMARY KEY, "reason" text NOT NULL, "created_at" timestamptz(3) NOT NULL DEFAULT now());
ALTER TABLE "public"."email_suppressions" ADD COLUMN IF NOT EXISTS "email" text;
ALTER TABLE "public"."email_suppressions" ADD COLUMN IF NOT EXISTS "reason" text;
ALTER TABLE "public"."email_suppressions" ADD COLUMN IF NOT EXISTS "created_at" timestamptz(3) DEFAULT now();
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT a.attname AS name FROM pg_attribute a
    WHERE a.attrelid = '"public"."email_suppressions"'::regclass
      AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull AND NOT a.atthasdef
      AND a.attname <> ALL (ARRAY['email', 'reason', 'created_at']::text[])
  LOOP
    EXECUTE format('ALTER TABLE "public"."email_suppressions" ALTER COLUMN %I DROP NOT NULL', stale.name);
  END LOOP;
END $$;
ALTER TABLE "public"."email_suppressions" ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS "public"."mailbox_sync" ("id" text NOT NULL PRIMARY KEY, "created_at" timestamptz(3) NOT NULL DEFAULT now(), "updated_at" timestamptz(3) NOT NULL, "user_id" text NOT NULL, "provider" text NOT NULL, "account_email" text NOT NULL, "last_synced_at" timestamptz(3), "last_error" text);
ALTER TABLE "public"."mailbox_sync" ADD COLUMN IF NOT EXISTS "id" text;
ALTER TABLE "public"."mailbox_sync" ADD COLUMN IF NOT EXISTS "created_at" timestamptz(3) DEFAULT now();
ALTER TABLE "public"."mailbox_sync" ADD COLUMN IF NOT EXISTS "updated_at" timestamptz(3);
ALTER TABLE "public"."mailbox_sync" ADD COLUMN IF NOT EXISTS "user_id" text;
ALTER TABLE "public"."mailbox_sync" ADD COLUMN IF NOT EXISTS "provider" text;
ALTER TABLE "public"."mailbox_sync" ADD COLUMN IF NOT EXISTS "account_email" text;
ALTER TABLE "public"."mailbox_sync" ADD COLUMN IF NOT EXISTS "last_synced_at" timestamptz(3);
ALTER TABLE "public"."mailbox_sync" ADD COLUMN IF NOT EXISTS "last_error" text;
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT a.attname AS name FROM pg_attribute a
    WHERE a.attrelid = '"public"."mailbox_sync"'::regclass
      AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull AND NOT a.atthasdef
      AND a.attname <> ALL (ARRAY['id', 'created_at', 'updated_at', 'user_id', 'provider', 'account_email', 'last_synced_at', 'last_error']::text[])
  LOOP
    EXECUTE format('ALTER TABLE "public"."mailbox_sync" ALTER COLUMN %I DROP NOT NULL', stale.name);
  END LOOP;
END $$;
ALTER TABLE "public"."mailbox_sync" ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS "public"."integrations" ("id" text NOT NULL PRIMARY KEY, "created_at" timestamptz(3) NOT NULL DEFAULT now(), "updated_at" timestamptz(3) NOT NULL, "user_id" text NOT NULL, "provider" text NOT NULL, "account" text NOT NULL, "credentials" text NOT NULL, "scopes" text NOT NULL, "status" text NOT NULL, "last_error" text, "shared" text NOT NULL DEFAULT '', "group_key" text NOT NULL DEFAULT '', "connected_by_name" text, "connected_at" timestamptz(3), "owner_key" text);
ALTER TABLE "public"."integrations" ADD COLUMN IF NOT EXISTS "id" text;
ALTER TABLE "public"."integrations" ADD COLUMN IF NOT EXISTS "created_at" timestamptz(3) DEFAULT now();
ALTER TABLE "public"."integrations" ADD COLUMN IF NOT EXISTS "updated_at" timestamptz(3);
ALTER TABLE "public"."integrations" ADD COLUMN IF NOT EXISTS "user_id" text;
ALTER TABLE "public"."integrations" ADD COLUMN IF NOT EXISTS "provider" text;
ALTER TABLE "public"."integrations" ADD COLUMN IF NOT EXISTS "account" text;
ALTER TABLE "public"."integrations" ADD COLUMN IF NOT EXISTS "credentials" text;
ALTER TABLE "public"."integrations" ADD COLUMN IF NOT EXISTS "scopes" text;
ALTER TABLE "public"."integrations" ADD COLUMN IF NOT EXISTS "status" text;
ALTER TABLE "public"."integrations" ADD COLUMN IF NOT EXISTS "last_error" text;
ALTER TABLE "public"."integrations" ADD COLUMN IF NOT EXISTS "shared" text DEFAULT '';
ALTER TABLE "public"."integrations" ADD COLUMN IF NOT EXISTS "group_key" text DEFAULT '';
ALTER TABLE "public"."integrations" ADD COLUMN IF NOT EXISTS "connected_by_name" text;
ALTER TABLE "public"."integrations" ADD COLUMN IF NOT EXISTS "connected_at" timestamptz(3);
ALTER TABLE "public"."integrations" ADD COLUMN IF NOT EXISTS "owner_key" text;
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT a.attname AS name FROM pg_attribute a
    WHERE a.attrelid = '"public"."integrations"'::regclass
      AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull AND NOT a.atthasdef
      AND a.attname <> ALL (ARRAY['id', 'created_at', 'updated_at', 'user_id', 'provider', 'account', 'credentials', 'scopes', 'status', 'last_error', 'shared', 'group_key', 'connected_by_name', 'connected_at', 'owner_key']::text[])
  LOOP
    EXECUTE format('ALTER TABLE "public"."integrations" ALTER COLUMN %I DROP NOT NULL', stale.name);
  END LOOP;
END $$;
ALTER TABLE "public"."integrations" ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS "public"."record_folders" ("id" text NOT NULL PRIMARY KEY, "created_at" timestamptz(3) NOT NULL DEFAULT now(), "updated_at" timestamptz(3) NOT NULL, "object_key" text NOT NULL, "record_id" text NOT NULL, "drive_id" text NOT NULL, "folder_id" text NOT NULL, "path" text NOT NULL, "scope" text);
ALTER TABLE "public"."record_folders" ADD COLUMN IF NOT EXISTS "id" text;
ALTER TABLE "public"."record_folders" ADD COLUMN IF NOT EXISTS "created_at" timestamptz(3) DEFAULT now();
ALTER TABLE "public"."record_folders" ADD COLUMN IF NOT EXISTS "updated_at" timestamptz(3);
ALTER TABLE "public"."record_folders" ADD COLUMN IF NOT EXISTS "object_key" text;
ALTER TABLE "public"."record_folders" ADD COLUMN IF NOT EXISTS "record_id" text;
ALTER TABLE "public"."record_folders" ADD COLUMN IF NOT EXISTS "drive_id" text;
ALTER TABLE "public"."record_folders" ADD COLUMN IF NOT EXISTS "folder_id" text;
ALTER TABLE "public"."record_folders" ADD COLUMN IF NOT EXISTS "path" text;
ALTER TABLE "public"."record_folders" ADD COLUMN IF NOT EXISTS "scope" text;
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT a.attname AS name FROM pg_attribute a
    WHERE a.attrelid = '"public"."record_folders"'::regclass
      AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull AND NOT a.atthasdef
      AND a.attname <> ALL (ARRAY['id', 'created_at', 'updated_at', 'object_key', 'record_id', 'drive_id', 'folder_id', 'path', 'scope']::text[])
  LOOP
    EXECUTE format('ALTER TABLE "public"."record_folders" ALTER COLUMN %I DROP NOT NULL', stale.name);
  END LOOP;
END $$;
ALTER TABLE "public"."record_folders" ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS "public"."file_uploads" ("id" text NOT NULL PRIMARY KEY, "created_at" timestamptz(3) NOT NULL DEFAULT now(), "updated_at" timestamptz(3) NOT NULL, "drive_id" text NOT NULL, "upload_id" text NOT NULL, "folder_id" text, "name" text NOT NULL, "size_bytes" float8 NOT NULL, "transport" text NOT NULL, "object_key" text, "record_id" text, "uploaded_by" text NOT NULL, "uploaded_by_name" text NOT NULL, "scope" text);
ALTER TABLE "public"."file_uploads" ADD COLUMN IF NOT EXISTS "id" text;
ALTER TABLE "public"."file_uploads" ADD COLUMN IF NOT EXISTS "created_at" timestamptz(3) DEFAULT now();
ALTER TABLE "public"."file_uploads" ADD COLUMN IF NOT EXISTS "updated_at" timestamptz(3);
ALTER TABLE "public"."file_uploads" ADD COLUMN IF NOT EXISTS "drive_id" text;
ALTER TABLE "public"."file_uploads" ADD COLUMN IF NOT EXISTS "upload_id" text;
ALTER TABLE "public"."file_uploads" ADD COLUMN IF NOT EXISTS "folder_id" text;
ALTER TABLE "public"."file_uploads" ADD COLUMN IF NOT EXISTS "name" text;
ALTER TABLE "public"."file_uploads" ADD COLUMN IF NOT EXISTS "size_bytes" float8;
ALTER TABLE "public"."file_uploads" ADD COLUMN IF NOT EXISTS "transport" text;
ALTER TABLE "public"."file_uploads" ADD COLUMN IF NOT EXISTS "object_key" text;
ALTER TABLE "public"."file_uploads" ADD COLUMN IF NOT EXISTS "record_id" text;
ALTER TABLE "public"."file_uploads" ADD COLUMN IF NOT EXISTS "uploaded_by" text;
ALTER TABLE "public"."file_uploads" ADD COLUMN IF NOT EXISTS "uploaded_by_name" text;
ALTER TABLE "public"."file_uploads" ADD COLUMN IF NOT EXISTS "scope" text;
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT a.attname AS name FROM pg_attribute a
    WHERE a.attrelid = '"public"."file_uploads"'::regclass
      AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull AND NOT a.atthasdef
      AND a.attname <> ALL (ARRAY['id', 'created_at', 'updated_at', 'drive_id', 'upload_id', 'folder_id', 'name', 'size_bytes', 'transport', 'object_key', 'record_id', 'uploaded_by', 'uploaded_by_name', 'scope']::text[])
  LOOP
    EXECUTE format('ALTER TABLE "public"."file_uploads" ALTER COLUMN %I DROP NOT NULL', stale.name);
  END LOOP;
END $$;
ALTER TABLE "public"."file_uploads" ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS "public"."sequence_runs" ("id" text NOT NULL PRIMARY KEY, "created_at" timestamptz(3) NOT NULL DEFAULT now(), "updated_at" timestamptz(3) NOT NULL, "campaign_key" text NOT NULL, "object_key" text NOT NULL, "record_id" text NOT NULL, "status" text NOT NULL, "next_step" text, "due_at" timestamptz(3), "attempts" int4 NOT NULL DEFAULT 0, "note" text, "enrolled_by" text, "scope" text);
ALTER TABLE "public"."sequence_runs" ADD COLUMN IF NOT EXISTS "id" text;
ALTER TABLE "public"."sequence_runs" ADD COLUMN IF NOT EXISTS "created_at" timestamptz(3) DEFAULT now();
ALTER TABLE "public"."sequence_runs" ADD COLUMN IF NOT EXISTS "updated_at" timestamptz(3);
ALTER TABLE "public"."sequence_runs" ADD COLUMN IF NOT EXISTS "campaign_key" text;
ALTER TABLE "public"."sequence_runs" ADD COLUMN IF NOT EXISTS "object_key" text;
ALTER TABLE "public"."sequence_runs" ADD COLUMN IF NOT EXISTS "record_id" text;
ALTER TABLE "public"."sequence_runs" ADD COLUMN IF NOT EXISTS "status" text;
ALTER TABLE "public"."sequence_runs" ADD COLUMN IF NOT EXISTS "next_step" text;
ALTER TABLE "public"."sequence_runs" ADD COLUMN IF NOT EXISTS "due_at" timestamptz(3);
ALTER TABLE "public"."sequence_runs" ADD COLUMN IF NOT EXISTS "attempts" int4 DEFAULT 0;
ALTER TABLE "public"."sequence_runs" ADD COLUMN IF NOT EXISTS "note" text;
ALTER TABLE "public"."sequence_runs" ADD COLUMN IF NOT EXISTS "enrolled_by" text;
ALTER TABLE "public"."sequence_runs" ADD COLUMN IF NOT EXISTS "scope" text;
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT a.attname AS name FROM pg_attribute a
    WHERE a.attrelid = '"public"."sequence_runs"'::regclass
      AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull AND NOT a.atthasdef
      AND a.attname <> ALL (ARRAY['id', 'created_at', 'updated_at', 'campaign_key', 'object_key', 'record_id', 'status', 'next_step', 'due_at', 'attempts', 'note', 'enrolled_by', 'scope']::text[])
  LOOP
    EXECUTE format('ALTER TABLE "public"."sequence_runs" ALTER COLUMN %I DROP NOT NULL', stale.name);
  END LOOP;
END $$;
ALTER TABLE "public"."sequence_runs" ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS "public"."team_roles" ("id" text NOT NULL PRIMARY KEY, "created_at" timestamptz(3) NOT NULL DEFAULT now(), "email" text NOT NULL, "role" text NOT NULL, "set_by" text);
ALTER TABLE "public"."team_roles" ADD COLUMN IF NOT EXISTS "id" text;
ALTER TABLE "public"."team_roles" ADD COLUMN IF NOT EXISTS "created_at" timestamptz(3) DEFAULT now();
ALTER TABLE "public"."team_roles" ADD COLUMN IF NOT EXISTS "email" text;
ALTER TABLE "public"."team_roles" ADD COLUMN IF NOT EXISTS "role" text;
ALTER TABLE "public"."team_roles" ADD COLUMN IF NOT EXISTS "set_by" text;
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT a.attname AS name FROM pg_attribute a
    WHERE a.attrelid = '"public"."team_roles"'::regclass
      AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull AND NOT a.atthasdef
      AND a.attname <> ALL (ARRAY['id', 'created_at', 'email', 'role', 'set_by']::text[])
  LOOP
    EXECUTE format('ALTER TABLE "public"."team_roles" ALTER COLUMN %I DROP NOT NULL', stale.name);
  END LOOP;
END $$;
ALTER TABLE "public"."team_roles" ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS "public"."marketing_sites" ("id" text NOT NULL PRIMARY KEY, "created_at" timestamptz(3) NOT NULL DEFAULT now(), "updated_at" timestamptz(3) NOT NULL, "website" text NOT NULL, "tags" text, "scanned_at" timestamptz(3), "scan_error" text, "summary" text, "audience" text, "voice" text, "offers" text, "profiled_at" timestamptz(3), "profile_requested_at" timestamptz(3));
ALTER TABLE "public"."marketing_sites" ADD COLUMN IF NOT EXISTS "id" text;
ALTER TABLE "public"."marketing_sites" ADD COLUMN IF NOT EXISTS "created_at" timestamptz(3) DEFAULT now();
ALTER TABLE "public"."marketing_sites" ADD COLUMN IF NOT EXISTS "updated_at" timestamptz(3);
ALTER TABLE "public"."marketing_sites" ADD COLUMN IF NOT EXISTS "website" text;
ALTER TABLE "public"."marketing_sites" ADD COLUMN IF NOT EXISTS "tags" text;
ALTER TABLE "public"."marketing_sites" ADD COLUMN IF NOT EXISTS "scanned_at" timestamptz(3);
ALTER TABLE "public"."marketing_sites" ADD COLUMN IF NOT EXISTS "scan_error" text;
ALTER TABLE "public"."marketing_sites" ADD COLUMN IF NOT EXISTS "summary" text;
ALTER TABLE "public"."marketing_sites" ADD COLUMN IF NOT EXISTS "audience" text;
ALTER TABLE "public"."marketing_sites" ADD COLUMN IF NOT EXISTS "voice" text;
ALTER TABLE "public"."marketing_sites" ADD COLUMN IF NOT EXISTS "offers" text;
ALTER TABLE "public"."marketing_sites" ADD COLUMN IF NOT EXISTS "profiled_at" timestamptz(3);
ALTER TABLE "public"."marketing_sites" ADD COLUMN IF NOT EXISTS "profile_requested_at" timestamptz(3);
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT a.attname AS name FROM pg_attribute a
    WHERE a.attrelid = '"public"."marketing_sites"'::regclass
      AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull AND NOT a.atthasdef
      AND a.attname <> ALL (ARRAY['id', 'created_at', 'updated_at', 'website', 'tags', 'scanned_at', 'scan_error', 'summary', 'audience', 'voice', 'offers', 'profiled_at', 'profile_requested_at']::text[])
  LOOP
    EXECUTE format('ALTER TABLE "public"."marketing_sites" ALTER COLUMN %I DROP NOT NULL', stale.name);
  END LOOP;
END $$;
ALTER TABLE "public"."marketing_sites" ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS "public"."marketing_posts" ("id" text NOT NULL PRIMARY KEY, "created_at" timestamptz(3) NOT NULL DEFAULT now(), "updated_at" timestamptz(3) NOT NULL, "channel" text NOT NULL, "body" text NOT NULL, "link" text, "status" text NOT NULL, "scheduled_at" timestamptz(3), "started_at" timestamptz(3), "published_at" timestamptz(3), "execution_id" text, "external_id" text, "external_url" text, "note" text, "created_by" text, "created_by_name" text, "approved_by" text);
ALTER TABLE "public"."marketing_posts" ADD COLUMN IF NOT EXISTS "id" text;
ALTER TABLE "public"."marketing_posts" ADD COLUMN IF NOT EXISTS "created_at" timestamptz(3) DEFAULT now();
ALTER TABLE "public"."marketing_posts" ADD COLUMN IF NOT EXISTS "updated_at" timestamptz(3);
ALTER TABLE "public"."marketing_posts" ADD COLUMN IF NOT EXISTS "channel" text;
ALTER TABLE "public"."marketing_posts" ADD COLUMN IF NOT EXISTS "body" text;
ALTER TABLE "public"."marketing_posts" ADD COLUMN IF NOT EXISTS "link" text;
ALTER TABLE "public"."marketing_posts" ADD COLUMN IF NOT EXISTS "status" text;
ALTER TABLE "public"."marketing_posts" ADD COLUMN IF NOT EXISTS "scheduled_at" timestamptz(3);
ALTER TABLE "public"."marketing_posts" ADD COLUMN IF NOT EXISTS "started_at" timestamptz(3);
ALTER TABLE "public"."marketing_posts" ADD COLUMN IF NOT EXISTS "published_at" timestamptz(3);
ALTER TABLE "public"."marketing_posts" ADD COLUMN IF NOT EXISTS "execution_id" text;
ALTER TABLE "public"."marketing_posts" ADD COLUMN IF NOT EXISTS "external_id" text;
ALTER TABLE "public"."marketing_posts" ADD COLUMN IF NOT EXISTS "external_url" text;
ALTER TABLE "public"."marketing_posts" ADD COLUMN IF NOT EXISTS "note" text;
ALTER TABLE "public"."marketing_posts" ADD COLUMN IF NOT EXISTS "created_by" text;
ALTER TABLE "public"."marketing_posts" ADD COLUMN IF NOT EXISTS "created_by_name" text;
ALTER TABLE "public"."marketing_posts" ADD COLUMN IF NOT EXISTS "approved_by" text;
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT a.attname AS name FROM pg_attribute a
    WHERE a.attrelid = '"public"."marketing_posts"'::regclass
      AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull AND NOT a.atthasdef
      AND a.attname <> ALL (ARRAY['id', 'created_at', 'updated_at', 'channel', 'body', 'link', 'status', 'scheduled_at', 'started_at', 'published_at', 'execution_id', 'external_id', 'external_url', 'note', 'created_by', 'created_by_name', 'approved_by']::text[])
  LOOP
    EXECUTE format('ALTER TABLE "public"."marketing_posts" ALTER COLUMN %I DROP NOT NULL', stale.name);
  END LOOP;
END $$;
ALTER TABLE "public"."marketing_posts" ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS "public"."marketing_ads" ("id" text NOT NULL PRIMARY KEY, "created_at" timestamptz(3) NOT NULL DEFAULT now(), "updated_at" timestamptz(3) NOT NULL, "account" text NOT NULL, "external_id" text NOT NULL, "name" text NOT NULL, "status" text NOT NULL, "currency" text, "spend" float8 NOT NULL DEFAULT 0, "impressions" int4 NOT NULL DEFAULT 0, "clicks" int4 NOT NULL DEFAULT 0, "conversions" float8 NOT NULL DEFAULT 0, "daily_budget" float8, "period_days" int4 NOT NULL DEFAULT 30, "synced_at" timestamptz(3) NOT NULL);
ALTER TABLE "public"."marketing_ads" ADD COLUMN IF NOT EXISTS "id" text;
ALTER TABLE "public"."marketing_ads" ADD COLUMN IF NOT EXISTS "created_at" timestamptz(3) DEFAULT now();
ALTER TABLE "public"."marketing_ads" ADD COLUMN IF NOT EXISTS "updated_at" timestamptz(3);
ALTER TABLE "public"."marketing_ads" ADD COLUMN IF NOT EXISTS "account" text;
ALTER TABLE "public"."marketing_ads" ADD COLUMN IF NOT EXISTS "external_id" text;
ALTER TABLE "public"."marketing_ads" ADD COLUMN IF NOT EXISTS "name" text;
ALTER TABLE "public"."marketing_ads" ADD COLUMN IF NOT EXISTS "status" text;
ALTER TABLE "public"."marketing_ads" ADD COLUMN IF NOT EXISTS "currency" text;
ALTER TABLE "public"."marketing_ads" ADD COLUMN IF NOT EXISTS "spend" float8 DEFAULT 0;
ALTER TABLE "public"."marketing_ads" ADD COLUMN IF NOT EXISTS "impressions" int4 DEFAULT 0;
ALTER TABLE "public"."marketing_ads" ADD COLUMN IF NOT EXISTS "clicks" int4 DEFAULT 0;
ALTER TABLE "public"."marketing_ads" ADD COLUMN IF NOT EXISTS "conversions" float8 DEFAULT 0;
ALTER TABLE "public"."marketing_ads" ADD COLUMN IF NOT EXISTS "daily_budget" float8;
ALTER TABLE "public"."marketing_ads" ADD COLUMN IF NOT EXISTS "period_days" int4 DEFAULT 30;
ALTER TABLE "public"."marketing_ads" ADD COLUMN IF NOT EXISTS "synced_at" timestamptz(3);
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT a.attname AS name FROM pg_attribute a
    WHERE a.attrelid = '"public"."marketing_ads"'::regclass
      AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull AND NOT a.atthasdef
      AND a.attname <> ALL (ARRAY['id', 'created_at', 'updated_at', 'account', 'external_id', 'name', 'status', 'currency', 'spend', 'impressions', 'clicks', 'conversions', 'daily_budget', 'period_days', 'synced_at']::text[])
  LOOP
    EXECUTE format('ALTER TABLE "public"."marketing_ads" ALTER COLUMN %I DROP NOT NULL', stale.name);
  END LOOP;
END $$;
ALTER TABLE "public"."marketing_ads" ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS "public"."idempotent_requests" ("id" text NOT NULL PRIMARY KEY, "created_at" timestamptz(3) NOT NULL DEFAULT now(), "updated_at" timestamptz(3) NOT NULL, "caller" text NOT NULL, "endpoint" text NOT NULL, "key" text NOT NULL, "fingerprint" text NOT NULL, "status" int4 NOT NULL DEFAULT 0, "answer" text, "answer_digest" text, "sealed" boolean NOT NULL DEFAULT false, "content_type" text, "claim" text, "expires_at" timestamptz(3) NOT NULL);
ALTER TABLE "public"."idempotent_requests" ADD COLUMN IF NOT EXISTS "id" text;
ALTER TABLE "public"."idempotent_requests" ADD COLUMN IF NOT EXISTS "created_at" timestamptz(3) DEFAULT now();
ALTER TABLE "public"."idempotent_requests" ADD COLUMN IF NOT EXISTS "updated_at" timestamptz(3);
ALTER TABLE "public"."idempotent_requests" ADD COLUMN IF NOT EXISTS "caller" text;
ALTER TABLE "public"."idempotent_requests" ADD COLUMN IF NOT EXISTS "endpoint" text;
ALTER TABLE "public"."idempotent_requests" ADD COLUMN IF NOT EXISTS "key" text;
ALTER TABLE "public"."idempotent_requests" ADD COLUMN IF NOT EXISTS "fingerprint" text;
ALTER TABLE "public"."idempotent_requests" ADD COLUMN IF NOT EXISTS "status" int4 DEFAULT 0;
ALTER TABLE "public"."idempotent_requests" ADD COLUMN IF NOT EXISTS "answer" text;
ALTER TABLE "public"."idempotent_requests" ADD COLUMN IF NOT EXISTS "answer_digest" text;
ALTER TABLE "public"."idempotent_requests" ADD COLUMN IF NOT EXISTS "sealed" boolean DEFAULT false;
ALTER TABLE "public"."idempotent_requests" ADD COLUMN IF NOT EXISTS "content_type" text;
ALTER TABLE "public"."idempotent_requests" ADD COLUMN IF NOT EXISTS "claim" text;
ALTER TABLE "public"."idempotent_requests" ADD COLUMN IF NOT EXISTS "expires_at" timestamptz(3);
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT a.attname AS name FROM pg_attribute a
    WHERE a.attrelid = '"public"."idempotent_requests"'::regclass
      AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull AND NOT a.atthasdef
      AND a.attname <> ALL (ARRAY['id', 'created_at', 'updated_at', 'caller', 'endpoint', 'key', 'fingerprint', 'status', 'answer', 'answer_digest', 'sealed', 'content_type', 'claim', 'expires_at']::text[])
  LOOP
    EXECUTE format('ALTER TABLE "public"."idempotent_requests" ALTER COLUMN %I DROP NOT NULL', stale.name);
  END LOOP;
END $$;
ALTER TABLE "public"."idempotent_requests" ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS "public"."api_keys" ("id" text NOT NULL PRIMARY KEY, "created_at" timestamptz(3) NOT NULL DEFAULT now(), "updated_at" timestamptz(3) NOT NULL, "name" text NOT NULL, "user_id" text NOT NULL, "digest" text NOT NULL, "read_only" boolean NOT NULL DEFAULT false, "expires_at" timestamptz(3), "revoked_at" timestamptz(3), "last_used_at" timestamptz(3));
ALTER TABLE "public"."api_keys" ADD COLUMN IF NOT EXISTS "id" text;
ALTER TABLE "public"."api_keys" ADD COLUMN IF NOT EXISTS "created_at" timestamptz(3) DEFAULT now();
ALTER TABLE "public"."api_keys" ADD COLUMN IF NOT EXISTS "updated_at" timestamptz(3);
ALTER TABLE "public"."api_keys" ADD COLUMN IF NOT EXISTS "name" text;
ALTER TABLE "public"."api_keys" ADD COLUMN IF NOT EXISTS "user_id" text;
ALTER TABLE "public"."api_keys" ADD COLUMN IF NOT EXISTS "digest" text;
ALTER TABLE "public"."api_keys" ADD COLUMN IF NOT EXISTS "read_only" boolean DEFAULT false;
ALTER TABLE "public"."api_keys" ADD COLUMN IF NOT EXISTS "expires_at" timestamptz(3);
ALTER TABLE "public"."api_keys" ADD COLUMN IF NOT EXISTS "revoked_at" timestamptz(3);
ALTER TABLE "public"."api_keys" ADD COLUMN IF NOT EXISTS "last_used_at" timestamptz(3);
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT a.attname AS name FROM pg_attribute a
    WHERE a.attrelid = '"public"."api_keys"'::regclass
      AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull AND NOT a.atthasdef
      AND a.attname <> ALL (ARRAY['id', 'created_at', 'updated_at', 'name', 'user_id', 'digest', 'read_only', 'expires_at', 'revoked_at', 'last_used_at']::text[])
  LOOP
    EXECUTE format('ALTER TABLE "public"."api_keys" ALTER COLUMN %I DROP NOT NULL', stale.name);
  END LOOP;
END $$;
ALTER TABLE "public"."api_keys" ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS "public"."change_signals" ("id" text NOT NULL PRIMARY KEY, "key" text NOT NULL, "stamp" text NOT NULL, "updated_at" timestamptz(3) NOT NULL);
ALTER TABLE "public"."change_signals" ADD COLUMN IF NOT EXISTS "id" text;
ALTER TABLE "public"."change_signals" ADD COLUMN IF NOT EXISTS "key" text;
ALTER TABLE "public"."change_signals" ADD COLUMN IF NOT EXISTS "stamp" text;
ALTER TABLE "public"."change_signals" ADD COLUMN IF NOT EXISTS "updated_at" timestamptz(3);
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT a.attname AS name FROM pg_attribute a
    WHERE a.attrelid = '"public"."change_signals"'::regclass
      AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull AND NOT a.atthasdef
      AND a.attname <> ALL (ARRAY['id', 'key', 'stamp', 'updated_at']::text[])
  LOOP
    EXECUTE format('ALTER TABLE "public"."change_signals" ALTER COLUMN %I DROP NOT NULL', stale.name);
  END LOOP;
END $$;
ALTER TABLE "public"."change_signals" ENABLE ROW LEVEL SECURITY;
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT c.relname AS name FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE i.indrelid = '"public"."companies"'::regclass
      AND NOT i.indisprimary
      AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = i.indexrelid)
      AND c.relname <> ALL (ARRAY[]::text[])
  LOOP
    EXECUTE format('DROP INDEX "public".%I', stale.name);
  END LOOP;
END $$;
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT c.relname AS name FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE i.indrelid = '"public"."contacts"'::regclass
      AND NOT i.indisprimary
      AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = i.indexrelid)
      AND c.relname <> ALL (ARRAY['contacts_company_id_idx']::text[])
  LOOP
    EXECUTE format('DROP INDEX "public".%I', stale.name);
  END LOOP;
END $$;
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT c.relname AS name FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE i.indrelid = '"public"."deals"'::regclass
      AND NOT i.indisprimary
      AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = i.indexrelid)
      AND c.relname <> ALL (ARRAY['deals_company_id_idx', 'deals_contact_id_idx']::text[])
  LOOP
    EXECUTE format('DROP INDEX "public".%I', stale.name);
  END LOOP;
END $$;
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT c.relname AS name FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE i.indrelid = '"public"."activities"'::regclass
      AND NOT i.indisprimary
      AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = i.indexrelid)
      AND c.relname <> ALL (ARRAY['activities_object_key_record_id_external_id_key', 'activities_object_key_record_id_idx', 'activities_created_at_idx', 'activities_scope_idx', 'activities_search_gin']::text[])
  LOOP
    EXECUTE format('DROP INDEX "public".%I', stale.name);
  END LOOP;
END $$;
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT c.relname AS name FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE i.indrelid = '"public"."tasks"'::regclass
      AND NOT i.indisprimary
      AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = i.indexrelid)
      AND c.relname <> ALL (ARRAY['tasks_assignee_id_idx', 'tasks_object_key_record_id_idx', 'tasks_scope_idx']::text[])
  LOOP
    EXECUTE format('DROP INDEX "public".%I', stale.name);
  END LOOP;
END $$;
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT c.relname AS name FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE i.indrelid = '"public"."notes"'::regclass
      AND NOT i.indisprimary
      AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = i.indexrelid)
      AND c.relname <> ALL (ARRAY['notes_object_key_record_id_idx', 'notes_scope_idx', 'notes_search_gin']::text[])
  LOOP
    EXECUTE format('DROP INDEX "public".%I', stale.name);
  END LOOP;
END $$;
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT c.relname AS name FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE i.indrelid = '"public"."saved_views"'::regclass
      AND NOT i.indisprimary
      AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = i.indexrelid)
      AND c.relname <> ALL (ARRAY['saved_views_object_key_idx']::text[])
  LOOP
    EXECUTE format('DROP INDEX "public".%I', stale.name);
  END LOOP;
END $$;
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT c.relname AS name FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE i.indrelid = '"public"."favorites"'::regclass
      AND NOT i.indisprimary
      AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = i.indexrelid)
      AND c.relname <> ALL (ARRAY['favorites_user_id_idx', 'favorites_scope_idx']::text[])
  LOOP
    EXECUTE format('DROP INDEX "public".%I', stale.name);
  END LOOP;
END $$;
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT c.relname AS name FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE i.indrelid = '"public"."email_suppressions"'::regclass
      AND NOT i.indisprimary
      AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = i.indexrelid)
      AND c.relname <> ALL (ARRAY[]::text[])
  LOOP
    EXECUTE format('DROP INDEX "public".%I', stale.name);
  END LOOP;
END $$;
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT c.relname AS name FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE i.indrelid = '"public"."mailbox_sync"'::regclass
      AND NOT i.indisprimary
      AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = i.indexrelid)
      AND c.relname <> ALL (ARRAY['mailbox_sync_user_id_provider_account_email_key']::text[])
  LOOP
    EXECUTE format('DROP INDEX "public".%I', stale.name);
  END LOOP;
END $$;
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT c.relname AS name FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE i.indrelid = '"public"."integrations"'::regclass
      AND NOT i.indisprimary
      AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = i.indexrelid)
      AND c.relname <> ALL (ARRAY['integrations_user_id_provider_account_shared_group_key_key', 'integrations_owner_key_key']::text[])
  LOOP
    EXECUTE format('DROP INDEX "public".%I', stale.name);
  END LOOP;
END $$;
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT c.relname AS name FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE i.indrelid = '"public"."record_folders"'::regclass
      AND NOT i.indisprimary
      AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = i.indexrelid)
      AND c.relname <> ALL (ARRAY['record_folders_object_key_record_id_key', 'record_folders_folder_id_idx', 'record_folders_scope_idx']::text[])
  LOOP
    EXECUTE format('DROP INDEX "public".%I', stale.name);
  END LOOP;
END $$;
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT c.relname AS name FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE i.indrelid = '"public"."file_uploads"'::regclass
      AND NOT i.indisprimary
      AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = i.indexrelid)
      AND c.relname <> ALL (ARRAY[]::text[])
  LOOP
    EXECUTE format('DROP INDEX "public".%I', stale.name);
  END LOOP;
END $$;
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT c.relname AS name FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE i.indrelid = '"public"."sequence_runs"'::regclass
      AND NOT i.indisprimary
      AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = i.indexrelid)
      AND c.relname <> ALL (ARRAY['sequence_runs_campaign_key_object_key_record_id_key', 'sequence_runs_status_due_at_idx', 'sequence_runs_scope_idx']::text[])
  LOOP
    EXECUTE format('DROP INDEX "public".%I', stale.name);
  END LOOP;
END $$;
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT c.relname AS name FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE i.indrelid = '"public"."team_roles"'::regclass
      AND NOT i.indisprimary
      AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = i.indexrelid)
      AND c.relname <> ALL (ARRAY['team_roles_email_role_key']::text[])
  LOOP
    EXECUTE format('DROP INDEX "public".%I', stale.name);
  END LOOP;
END $$;
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT c.relname AS name FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE i.indrelid = '"public"."marketing_sites"'::regclass
      AND NOT i.indisprimary
      AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = i.indexrelid)
      AND c.relname <> ALL (ARRAY['marketing_sites_website_key']::text[])
  LOOP
    EXECUTE format('DROP INDEX "public".%I', stale.name);
  END LOOP;
END $$;
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT c.relname AS name FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE i.indrelid = '"public"."marketing_posts"'::regclass
      AND NOT i.indisprimary
      AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = i.indexrelid)
      AND c.relname <> ALL (ARRAY['marketing_posts_status_scheduled_at_idx', 'marketing_posts_created_at_idx']::text[])
  LOOP
    EXECUTE format('DROP INDEX "public".%I', stale.name);
  END LOOP;
END $$;
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT c.relname AS name FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE i.indrelid = '"public"."marketing_ads"'::regclass
      AND NOT i.indisprimary
      AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = i.indexrelid)
      AND c.relname <> ALL (ARRAY['marketing_ads_account_external_id_key']::text[])
  LOOP
    EXECUTE format('DROP INDEX "public".%I', stale.name);
  END LOOP;
END $$;
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT c.relname AS name FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE i.indrelid = '"public"."idempotent_requests"'::regclass
      AND NOT i.indisprimary
      AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = i.indexrelid)
      AND c.relname <> ALL (ARRAY['idempotent_requests_caller_endpoint_key_key', 'idempotent_requests_caller_expires_at_idx']::text[])
  LOOP
    EXECUTE format('DROP INDEX "public".%I', stale.name);
  END LOOP;
END $$;
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT c.relname AS name FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE i.indrelid = '"public"."api_keys"'::regclass
      AND NOT i.indisprimary
      AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = i.indexrelid)
      AND c.relname <> ALL (ARRAY['api_keys_user_id_idx']::text[])
  LOOP
    EXECUTE format('DROP INDEX "public".%I', stale.name);
  END LOOP;
END $$;
DO $$ DECLARE stale record; BEGIN
  FOR stale IN
    SELECT c.relname AS name FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE i.indrelid = '"public"."change_signals"'::regclass
      AND NOT i.indisprimary
      AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = i.indexrelid)
      AND c.relname <> ALL (ARRAY['change_signals_key_key']::text[])
  LOOP
    EXECUTE format('DROP INDEX "public".%I', stale.name);
  END LOOP;
END $$;
CREATE INDEX IF NOT EXISTS "contacts_company_id_idx" ON "public"."contacts" ("company_id");
CREATE INDEX IF NOT EXISTS "deals_company_id_idx" ON "public"."deals" ("company_id");
CREATE INDEX IF NOT EXISTS "deals_contact_id_idx" ON "public"."deals" ("contact_id");
CREATE UNIQUE INDEX IF NOT EXISTS "activities_object_key_record_id_external_id_key" ON "public"."activities" ("object_key", "record_id", "external_id");
CREATE INDEX IF NOT EXISTS "activities_object_key_record_id_idx" ON "public"."activities" ("object_key", "record_id");
CREATE INDEX IF NOT EXISTS "activities_created_at_idx" ON "public"."activities" ("created_at");
CREATE INDEX IF NOT EXISTS "activities_scope_idx" ON "public"."activities" ("scope");
CREATE INDEX IF NOT EXISTS "activities_search_gin" ON "public"."activities" USING gin ((setweight(to_tsvector('english'::regconfig, coalesce("summary", ''::text)), 'A'::"char") || setweight(to_tsvector('english'::regconfig, coalesce("body", ''::text)), 'B'::"char")));
CREATE INDEX IF NOT EXISTS "tasks_assignee_id_idx" ON "public"."tasks" ("assignee_id");
CREATE INDEX IF NOT EXISTS "tasks_object_key_record_id_idx" ON "public"."tasks" ("object_key", "record_id");
CREATE INDEX IF NOT EXISTS "tasks_scope_idx" ON "public"."tasks" ("scope");
CREATE INDEX IF NOT EXISTS "notes_object_key_record_id_idx" ON "public"."notes" ("object_key", "record_id");
CREATE INDEX IF NOT EXISTS "notes_scope_idx" ON "public"."notes" ("scope");
CREATE INDEX IF NOT EXISTS "notes_search_gin" ON "public"."notes" USING gin ((setweight(to_tsvector('english'::regconfig, coalesce("title", ''::text)), 'A'::"char") || setweight(to_tsvector('english'::regconfig, coalesce("body", ''::text)), 'B'::"char")));
CREATE INDEX IF NOT EXISTS "saved_views_object_key_idx" ON "public"."saved_views" ("object_key");
CREATE INDEX IF NOT EXISTS "favorites_user_id_idx" ON "public"."favorites" ("user_id");
CREATE INDEX IF NOT EXISTS "favorites_scope_idx" ON "public"."favorites" ("scope");
CREATE UNIQUE INDEX IF NOT EXISTS "mailbox_sync_user_id_provider_account_email_key" ON "public"."mailbox_sync" ("user_id", "provider", "account_email");
CREATE UNIQUE INDEX IF NOT EXISTS "integrations_user_id_provider_account_shared_group_key_key" ON "public"."integrations" ("user_id", "provider", "account", "shared", "group_key");
CREATE UNIQUE INDEX IF NOT EXISTS "integrations_owner_key_key" ON "public"."integrations" ("owner_key");
CREATE UNIQUE INDEX IF NOT EXISTS "record_folders_object_key_record_id_key" ON "public"."record_folders" ("object_key", "record_id");
CREATE INDEX IF NOT EXISTS "record_folders_folder_id_idx" ON "public"."record_folders" ("folder_id");
CREATE INDEX IF NOT EXISTS "record_folders_scope_idx" ON "public"."record_folders" ("scope");
CREATE UNIQUE INDEX IF NOT EXISTS "sequence_runs_campaign_key_object_key_record_id_key" ON "public"."sequence_runs" ("campaign_key", "object_key", "record_id");
CREATE INDEX IF NOT EXISTS "sequence_runs_status_due_at_idx" ON "public"."sequence_runs" ("status", "due_at");
CREATE INDEX IF NOT EXISTS "sequence_runs_scope_idx" ON "public"."sequence_runs" ("scope");
CREATE UNIQUE INDEX IF NOT EXISTS "team_roles_email_role_key" ON "public"."team_roles" ("email", "role");
CREATE UNIQUE INDEX IF NOT EXISTS "marketing_sites_website_key" ON "public"."marketing_sites" ("website");
CREATE INDEX IF NOT EXISTS "marketing_posts_status_scheduled_at_idx" ON "public"."marketing_posts" ("status", "scheduled_at");
CREATE INDEX IF NOT EXISTS "marketing_posts_created_at_idx" ON "public"."marketing_posts" ("created_at");
CREATE UNIQUE INDEX IF NOT EXISTS "marketing_ads_account_external_id_key" ON "public"."marketing_ads" ("account", "external_id");
CREATE UNIQUE INDEX IF NOT EXISTS "idempotent_requests_caller_endpoint_key_key" ON "public"."idempotent_requests" ("caller", "endpoint", "key");
CREATE INDEX IF NOT EXISTS "idempotent_requests_caller_expires_at_idx" ON "public"."idempotent_requests" ("caller", "expires_at");
CREATE INDEX IF NOT EXISTS "api_keys_user_id_idx" ON "public"."api_keys" ("user_id");
CREATE UNIQUE INDEX IF NOT EXISTS "change_signals_key_key" ON "public"."change_signals" ("key");
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'contacts_company_id_fkey' AND conrelid = '"public"."contacts"'::regclass) THEN
    ALTER TABLE "public"."contacts" ADD CONSTRAINT "contacts_company_id_fkey" FOREIGN KEY ("company_id")
      REFERENCES "public"."companies" ("id") ON DELETE SET NULL;
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'deals_company_id_fkey' AND conrelid = '"public"."deals"'::regclass) THEN
    ALTER TABLE "public"."deals" ADD CONSTRAINT "deals_company_id_fkey" FOREIGN KEY ("company_id")
      REFERENCES "public"."companies" ("id") ON DELETE SET NULL;
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'deals_contact_id_fkey' AND conrelid = '"public"."deals"'::regclass) THEN
    ALTER TABLE "public"."deals" ADD CONSTRAINT "deals_contact_id_fkey" FOREIGN KEY ("contact_id")
      REFERENCES "public"."contacts" ("id") ON DELETE SET NULL;
  END IF;
END $$;
