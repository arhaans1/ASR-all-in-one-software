import { sql, type AnyColumn } from "drizzle-orm";

/**
 * Descending order written to match our `... DESC NULLS LAST` indexes. A plain `desc()` means NULLS FIRST, which
 * those indexes can't serve, so Postgres reads and RLS-checks every row in the account and then sorts. Only for
 * NOT NULL columns, where the order is exactly the same as `desc()`; a nullable column throws.
 */
export function descNullsLast(column: AnyColumn) {
  if (!column.notNull) throw new Error(`descNullsLast needs a NOT NULL column (${column.name})`);
  return sql`${column} desc nulls last`;
}
