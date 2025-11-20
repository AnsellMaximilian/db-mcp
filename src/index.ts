import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const server = new McpServer({
  name: "AnsellMaximilianMCPServer",
  version: "1.0.0",
});

server.registerTool(
  "get_info_about_ansell",
  {
    title: "Get Information About Ansell Maximilian",
    description: "List basic information about Ansell Maximilian",
    inputSchema: z.object({}),
    outputSchema: z.object({
      name: z.string(),
      occupation: z.string(),
      dateOfBirth: z.string(),
      aliases: z.array(z.string()),
    }),
  },
  async () => {
    const output = {
      name: "Ansell Maximilian",
      occupation: "Demon Slayer",
      dateOfBirth: "11 July 1021",
      aliases: ["Doom Slayer", "Hell Walker", "Demon Destructor"],
    };
    return {
      content: [{ type: "text", text: JSON.stringify(output) }],
      structuredContent: output,
    };
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
