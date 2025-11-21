import type { Pool } from "pg";

export const identifierPattern = /^[A-Za-z_][A-Za-z0-9_]*$/;

export const operatorMap = {
  "=": "=",
  "!=": "!=",
  "<": "<",
  "<=": "<=",
  ">": ">",
  ">=": ">=",
  like: "LIKE",
  ilike: "ILIKE",
} as const;

export async function loadTableColumns(pool: Pool, table: string) {
  if (!identifierPattern.test(table)) return [];

  const res = await pool.query(
    `SELECT column_name
     FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = $1
     ORDER BY ordinal_position`,
    [table]
  );

  return res.rows
    .map((c) => c.column_name)
    .filter((name) => identifierPattern.test(name));
}
