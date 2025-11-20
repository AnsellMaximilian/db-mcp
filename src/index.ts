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

const transport = new StdioServerTransport();
await server.connect(transport);
