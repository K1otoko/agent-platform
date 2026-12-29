import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ApiError, isRecord } from '@agent-platform/shared';

export interface McpToolDescriptor {
  name: string;
  description?: string | undefined;
  inputSchema: Record<string, unknown>;
}

export interface McpToolResult {
  ok: boolean;
  data?: unknown;
  error?: { code: string; message: string };
}

export interface McpHttpClientOptions {
  url: string;
  headers?: Record<string, string>;
  clientName?: string;
  clientVersion?: string;
}

export class McpHttpClient {
  private client: Client | undefined;
  private connecting: Promise<Client> | undefined;

  constructor(private readonly options: McpHttpClientOptions) {}

  private async ensureClient(): Promise<Client> {
    if (this.client !== undefined) return this.client;
    if (this.connecting !== undefined) return this.connecting;
    this.connecting = (async () => {
      const transport = new StreamableHTTPClientTransport(new URL(this.options.url), {
        requestInit: {
          headers: this.options.headers ?? {},
        },
      });
      const client = new Client({
        name: this.options.clientName ?? 'agent-platform',
        version: this.options.clientVersion ?? '0.1.0',
      });
      try {
        await client.connect(transport);
      } catch (error) {
        throw new ApiError('MCP_UNAVAILABLE', `MCP connect failed: ${error instanceof Error ? error.message : 'unknown'}`);
      }
      this.client = client;
      this.connecting = undefined;
      return client;
    })();
    return this.connecting;
  }

  async listTools(): Promise<McpToolDescriptor[]> {
    const client = await this.ensureClient();
    try {
      const result = await client.listTools();
      return result.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: isRecord(tool.inputSchema) ? tool.inputSchema : { type: 'object', properties: {} },
      }));
    } catch (error) {
      throw new ApiError('MCP_UNAVAILABLE', `MCP listTools failed: ${error instanceof Error ? error.message : 'unknown'}`);
    }
  }

  async callTool(name: string, args: unknown): Promise<McpToolResult> {
    const client = await this.ensureClient();
    let result: Awaited<ReturnType<Client['callTool']>>;
    try {
      result = await client.callTool({
        name,
        arguments: isRecord(args) ? args : {},
      });
    } catch (error) {
      throw new ApiError('MCP_UNAVAILABLE', `MCP call ${name} failed: ${error instanceof Error ? error.message : 'unknown'}`);
    }
    const content = Array.isArray(result.content) ? result.content : [];
    const textPart = content.find(
      (part): part is { type: 'text'; text: string } =>
        typeof part === 'object' && part !== null && part.type === 'text' && typeof (part as { text?: unknown }).text === 'string',
    );
    if (textPart !== undefined) {
      try {
        const parsed: unknown = JSON.parse(textPart.text);
        if (isRecord(parsed) && typeof parsed.ok === 'boolean') return parsed as unknown as McpToolResult;
      } catch {
        // Fall through to wrap plain text.
      }
      return result.isError === true
        ? { ok: false, error: { code: 'TOOL_ERROR', message: textPart.text } }
        : { ok: true, data: textPart.text };
    }
    return result.isError === true
      ? { ok: false, error: { code: 'TOOL_ERROR', message: 'MCP tool returned an error' } }
      : { ok: true, data: result };
  }

  async close(): Promise<void> {
    if (this.client === undefined) return;
    try {
      await this.client.close();
    } catch {
      // A stateless server may reject the close request (DELETE); local cleanup still succeeds.
    }
    this.client = undefined;
  }
}
