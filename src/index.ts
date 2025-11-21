import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Pool } from "pg";
import { registerQueryTools } from "./tools/queryTools.js";
import { registerSchemaTools } from "./tools/schemaTools.js";
import { registerInvoiceTools } from "./tools/invoiceTools.js";

const pool = new Pool({
  connectionString: process.env.DB_URL,
});

const server = new McpServer({
  name: "RumahSehatDBInspector",
  version: "1.0.0",
});

registerSchemaTools(server, pool);
registerQueryTools(server, pool);
registerInvoiceTools(server, pool);

const transport = new StdioServerTransport();
await server.connect(transport);
