import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Pool } from "pg";
import { identifierPattern, loadTableColumns, operatorMap } from "../db/utils.js";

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

export function registerQueryTools(server: McpServer, pool: Pool) {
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

      const allowedColumns = await loadTableColumns(pool, input.table);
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
}
