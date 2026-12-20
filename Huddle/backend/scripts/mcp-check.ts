/** Starts the Ledger MCP server over stdio, lists its tools and calls two of them. */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

async function main() {
  const transport = new StdioClientTransport({ command: process.execPath, args: ['node_modules/tsx/dist/cli.mjs', 'src/mcp/ledger-server.ts'], env: process.env as Record<string, string> });
  const client = new Client({ name: 'bell-mcp-check', version: '1.0.0' });
  await client.connect(transport);
  const { tools } = await client.listTools();
  console.log('Tools:', tools.map((t) => t.name).join(', '));
  const campuses = await client.callTool({ name: 'list_campuses', arguments: {} });
  console.log((campuses.content as any)[0].text.slice(0, 300));
  const onTime = await client.callTool({ name: 'kitchen_on_time', arguments: { campus: 'KIT-CHN' } });
  console.log((onTime.content as any)[0].text.slice(0, 700));
  await client.close();
}
main().catch((e) => { console.error(e); process.exit(1); });
