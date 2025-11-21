import fs from "fs/promises";
import path from "path";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Pool } from "pg";

const PRODUCT_LIMIT = 300;
const DEFAULT_OUTPUT_FILE = "invoice-validation.json";

const productLookupInputSchema = z
  .object({
    nameContains: z.string().min(1).max(100).optional(),
    supplierId: z.union([z.string(), z.number()]).optional(),
  })
  .strict();

const invoiceValidateInputSchema = z
  .object({
    lines: z
      .array(
        z
          .object({
            productId: z.union([z.string(), z.number()]).transform((v) => `${v}`).optional(),
            productNameRead: z.string(),
            qtyRead: z.number().int(),
            totalRead: z.number().int(),
            currency: z.string().optional(),
          })
          .strict()
      )
      .nonempty(),
    outputPath: z.string().min(1).optional(),
  })
  .strict();

type ProductRow = {
  id: string;
  name: string;
  cost: number;
};

async function fetchProducts(pool: Pool, ids: string[]) {
  if (ids.length === 0) return new Map<string, ProductRow>();

  const res = await pool.query(
    `SELECT id, name, cost
     FROM "Products"
     WHERE id::text = ANY($1)`,
    [ids]
  );

  const map = new Map<string, ProductRow>();
  for (const row of res.rows) {
    const costNumber = Number(row.cost);
    if (!Number.isFinite(costNumber)) continue;
    map.set(String(row.id), {
      id: String(row.id),
      name: row.name,
      cost: costNumber,
    });
  }
  return map;
}

export function registerInvoiceTools(server: McpServer, pool: Pool) {
  server.registerTool(
    "product_lookup",
    {
      title: "Lookup products for invoice matching",
      description:
        "Returns lightweight product info (id, name, cost) for matching against invoice lines; can be filtered by supplier.",
      inputSchema: productLookupInputSchema,
      outputSchema: z.object({
        products: z.array(
          z.object({
            id: z.string(),
            name: z.string(),
            cost: z.number(),
          })
        ),
        limit: z.number(),
      }),
    },
    async (rawInput) => {
      const input = productLookupInputSchema.parse(rawInput);

      const params: Array<string> = [];
      let where = "";
      if (input.nameContains) {
        params.push(`%${input.nameContains}%`);
        where = `WHERE name ILIKE $${params.length}`;
      }
      if (input.supplierId) {
        params.push(String(input.supplierId));
        where += where ? ` AND "SupplierId"::text = $${params.length}` : `WHERE "SupplierId"::text = $${params.length}`;
      }

      const sql = `SELECT id, name, cost FROM "Products" ${where} ORDER BY name ASC LIMIT ${PRODUCT_LIMIT}`;
      const res = await pool.query(sql, params);

      const products: ProductRow[] = res.rows.map((row) => ({
        id: String(row.id),
        name: row.name,
        cost: Number(row.cost),
      }));

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ products, limit: PRODUCT_LIMIT }, null, 2),
          },
        ],
        structuredContent: { products, limit: PRODUCT_LIMIT },
      };
    }
  );

  server.registerTool(
    "invoice_validate",
    {
      title: "Validate invoice line totals",
      description:
        "Validates vision-extracted invoice lines against canonical product pricing, flags mismatches, and writes a JSON report.",
      inputSchema: invoiceValidateInputSchema,
      outputSchema: z.object({
        lines: z.array(
          z.object({
            productId: z.string().optional(),
            productNameRead: z.string(),
            qtyRead: z.number(),
            totalRead: z.number(),
            productFound: z.boolean(),
            productNameCanonical: z.string().optional(),
            cost: z.number().optional(),
            expectedTotal: z.number().optional(),
            delta: z.number().optional(),
            totalMatches: z.boolean(),
            notes: z.array(z.string()),
          })
        ),
        summary: z.object({
          totalLines: z.number(),
          matched: z.number(),
          mismatched: z.number(),
          missingProduct: z.number(),
          unresolvedCost: z.number(),
        }),
        outputPath: z.string(),
      }),
    },
    async (rawInput) => {
      const input = invoiceValidateInputSchema.parse(rawInput);

      const productIds = Array.from(
        new Set(
          input.lines
            .map((l) => l.productId?.trim())
            .filter((v): v is string => Boolean(v))
        )
      );

      const productMap = await fetchProducts(pool, productIds);

      const results = input.lines.map((line) => {
        const notes: string[] = [];
        const productId = line.productId?.trim();
        const qty = line.qtyRead;
        const total = line.totalRead;

        let productFound = false;
        let productNameCanonical: string | undefined;
        let cost: number | undefined;
        let expectedTotal: number | undefined;
        let delta: number | undefined;
        let totalMatches = false;

        if (!productId) {
          notes.push("product id missing");
        } else {
          const product = productMap.get(productId);
          if (!product) {
            notes.push("product id not found");
          } else {
            productFound = true;
            productNameCanonical = product.name;
            cost = product.cost;
            if (!Number.isFinite(cost)) {
              notes.push("product cost invalid");
            } else {
              expectedTotal = qty * cost;
              delta = total - expectedTotal;
              totalMatches = delta === 0;
              if (!totalMatches) {
                notes.push("total mismatch");
              }
            }
          }
        }

        return {
          productId,
          productNameRead: line.productNameRead,
          qtyRead: qty,
          totalRead: total,
          productFound,
          productNameCanonical,
          cost,
          expectedTotal,
          delta,
          totalMatches,
          notes,
        };
      });

      const summary = results.reduce(
        (acc, line) => {
          acc.totalLines += 1;
          if (line.productFound && line.totalMatches) acc.matched += 1;
          if (line.productFound && !line.totalMatches) acc.mismatched += 1;
          if (!line.productFound) acc.missingProduct += 1;
          if (line.productFound && typeof line.cost === "number" && !Number.isFinite(line.cost))
            acc.unresolvedCost += 1;
          return acc;
        },
        {
          totalLines: 0,
          matched: 0,
          mismatched: 0,
          missingProduct: 0,
          unresolvedCost: 0,
        }
      );

      const resolvedPath = path.resolve(process.cwd(), input.outputPath ?? DEFAULT_OUTPUT_FILE);
      await fs.mkdir(path.dirname(resolvedPath), { recursive: true });
      const payload = { lines: results, summary, outputPath: resolvedPath };
      await fs.writeFile(resolvedPath, JSON.stringify(payload, null, 2), "utf-8");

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
