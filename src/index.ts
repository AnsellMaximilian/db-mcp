import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import { Pool } from "pg";

const pool = new Pool({
  connectionString: process.env.DB_URL,
});

const server = new McpServer({
  name: "RumahSehatDBInspector",
  version: "1.0.0",
});

const identifierPattern = /^[A-Za-z_][A-Za-z0-9_]*$/;

const operatorMap = {
  "=": "=",
  "!=": "!=",
  "<": "<",
  "<=": "<=",
  ">": ">",
  ">=": ">=",
  like: "LIKE",
  ilike: "ILIKE",
} as const;

async function loadTableColumns(table: string) {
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

server.registerTool(
  "describe_schema",
  {
    title: "Describe Rumah Sehat Schema",
    description:
      "Returns all tables, columns, types, and foreign key relationships of the Rumah Sehat database schema.",
    inputSchema: z.object({}).strict(),
    outputSchema: z.object({
      tables: z.array(
        z.object({
          name: z.string(),
          columns: z.array(
            z.object({
              name: z.string(),
              type: z.string(),
              nullable: z.boolean(),
            })
          ),
          foreignKeys: z.array(
            z.object({
              column: z.string(),
              referencesTable: z.string(),
              referencesColumn: z.string(),
            })
          ),
        })
      ),
    }),
  },
  async () => {
    // 1. Get tables
    const tablesRes = await pool.query(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema='public'
       ORDER BY table_name`
    );

    const tables = [];

    for (const row of tablesRes.rows) {
      const tableName = row.table_name;

      // 2. Get columns
      const columnsRes = await pool.query(
        `SELECT column_name, data_type, is_nullable
         FROM information_schema.columns
         WHERE table_name = $1`,
        [tableName]
      );

      const columns = columnsRes.rows.map((c) => ({
        name: c.column_name,
        type: c.data_type,
        nullable: c.is_nullable === "YES",
      }));

      // 3. Get foreign keys
      const fkRes = await pool.query(
        `SELECT
            kcu.column_name,
            ccu.table_name AS foreign_table_name,
            ccu.column_name AS foreign_column_name
         FROM
            information_schema.table_constraints AS tc
         JOIN information_schema.key_column_usage AS kcu
           ON tc.constraint_name = kcu.constraint_name
         JOIN information_schema.constraint_column_usage AS ccu
           ON ccu.constraint_name = tc.constraint_name
         WHERE tc.constraint_type = 'FOREIGN KEY'
           AND tc.table_name = $1`,
        [tableName]
      );

      const foreignKeys = fkRes.rows.map((fk) => ({
        column: fk.column_name,
        referencesTable: fk.foreign_table_name,
        referencesColumn: fk.foreign_column_name,
      }));

      tables.push({
        name: tableName,
        columns,
        foreignKeys,
      });
    }

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({ tables }, null, 2),
        },
      ],
      structuredContent: { tables },
    };
  }
);

const genericSelectInputSchema = z
  .object({
    table: z.string(),
    columns: z.array(z.string()).optional(),
    filters: z
      .array(
        z.object({
          column: z.string(),
          op: z.enum([
            "=",
            "!=",
            "<",
            "<=",
            ">",
            ">=",
            "like",
            "ilike",
          ]),
          value: z.union([z.string(), z.number(), z.boolean(), z.null()]).optional(),
        })
      )
      .optional(),
    sorts: z
      .array(
        z.object({
          column: z.string(),
          direction: z.enum(["asc", "ASC", "desc", "DESC"]).optional(),
        })
      )
      .optional(),
    limit: z.number().int().positive().max(1000).optional(),
  })
  .strict();

server.registerTool(
  "generic_select",
  {
    title: "Generic SELECT with filters/sorts",
    description:
      "Runs a parametrized SELECT on an allowlisted table with optional column selection, filters, sorts, and a default 100 row limit (max 1000).",
    inputSchema: genericSelectInputSchema,
    outputSchema: z.object({
      rows: z.array(z.record(z.any())),
      limit: z.number(),
      rowCount: z.number(),
    }),
  },
  async (rawInput) => {
    const input = genericSelectInputSchema.parse(rawInput);
    const limit = Math.min(input.limit ?? 100, 1000);

    if (!identifierPattern.test(input.table)) {
      throw new Error("Invalid table name");
    }

    const allowedColumns = await loadTableColumns(input.table);
    if (allowedColumns.length === 0) {
      throw new Error(`Table not found or not allowed: ${input.table}`);
    }

    const selectedColumns =
      input.columns && input.columns.length > 0 ? input.columns : allowedColumns;

    for (const col of selectedColumns) {
      if (!identifierPattern.test(col) || !allowedColumns.includes(col)) {
        throw new Error(`Column not allowed on ${input.table}: ${col}`);
      }
    }

    const selectClause = selectedColumns.map((c) => `"${c}"`).join(", ");

    const params: Array<string | number | boolean | null> = [];

    const whereParts =
      input.filters?.map((filter) => {
        if (!identifierPattern.test(filter.column)) {
          throw new Error(`Invalid column name: ${filter.column}`);
        }
        if (!allowedColumns.includes(filter.column)) {
          throw new Error(`Column not allowed on ${input.table}: ${filter.column}`);
        }

        const op = operatorMap[filter.op];
        if (!op) {
          throw new Error(`Unsupported operator: ${filter.op}`);
        }

        if (filter.value === null || typeof filter.value === "undefined") {
          if (filter.op === "=") {
            return `"${filter.column}" IS NULL`;
          }
          if (filter.op === "!=") {
            return `"${filter.column}" IS NOT NULL`;
          }
          throw new Error("Null comparisons only allowed with = or !=");
        }

        params.push(filter.value);
        return `"${filter.column}" ${op} $${params.length}`;
      }) ?? [];

    const whereClause = whereParts.length ? ` WHERE ${whereParts.join(" AND ")}` : "";

    const orderParts =
      input.sorts?.map((sort) => {
        if (!identifierPattern.test(sort.column)) {
          throw new Error(`Invalid column name: ${sort.column}`);
        }
        if (!allowedColumns.includes(sort.column)) {
          throw new Error(`Column not allowed on ${input.table}: ${sort.column}`);
        }

        const dir = sort.direction?.toLowerCase() === "desc" ? "DESC" : "ASC";
        return `"${sort.column}" ${dir}`;
      }) ?? [];

    const orderClause = orderParts.length ? ` ORDER BY ${orderParts.join(", ")}` : "";

    const sql = `SELECT ${selectClause} FROM "${input.table}"${whereClause}${orderClause} LIMIT ${limit}`;

    const res = await pool.query(sql, params);

    const payload = {
      rows: res.rows,
      limit,
      rowCount: res.rowCount,
    };

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(payload, null, 2),
        },
      ],
      structuredContent: payload,
    };
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
