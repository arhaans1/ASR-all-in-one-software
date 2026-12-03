import type { Database } from "@asr/db";
import { sql } from "drizzle-orm";

/**
 * Tests about other behaviour submit example.com addresses (a domain that takes no mail) and
 * numbers like 98765 43210, which lead validation rightly rejects: switch it off on every form.
 */
export const leadChecksOff = (db: Database) => db.execute(sql`update public.forms set settings = settings || '{"validateLeads": false}'::jsonb`);
