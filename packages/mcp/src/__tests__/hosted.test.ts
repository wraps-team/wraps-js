import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiRequest } from '../api-client.ts';
import {
  createApiToolServer,
  handleHostedMcpRequest,
  TEMPLATE_EDITOR_TOOLS,
} from '../api-tools.ts';
import type { MCPConfig } from '../config.ts';
import { toHostedText } from '../hosted-text.ts';
import { registerApiTools } from '../tools/api-tools.ts';
import type { WrapsApiTarget } from '../wraps-auth.ts';

const TOKEN = 'wk_live_HOSTED_SECRET_TOKEN';
const SENTINEL = 'SENTINEL-7f3a';
const BASE = 'https://api.wraps.test';

/** The stdio advice that must never reach a hosted caller. */
const STDIO_TERMS =
  /WRAPS_WRITE_ENABLED|WRAPS_API_KEY|WRAPS_API_URL|WRAPS_ORG_ID|WRAPS_AGENT_ID|MCP config|wraps auth login|wraps selfhost login|restart the MCP server/;

/** Agent tools that add capability: a connected key could approve its own send or loosen its own policy. */
const HOSTED_EXCLUDED_AGENT_TOOLS = ['approve_agent_approval', 'create_agent', 'set_agent_policy'];
/** Agent tools that only take capability away, served hosted. */
const HOSTED_AGENT_WRITE_TOOLS = ['kill_agent', 'reject_agent_approval'];
const AWS_TOOLS = [
  'send_email',
  'list_recent_sends',
  'get_email_event_log',
  'verify_domain_status',
  'list_suppressions',
  'get_setup_status',
  'estimate_cost',
  'check_send_status',
];

interface Call {
  method: string;
  url: string;
  authorization: string | null;
  body: string | undefined;
}

function stubFetch(
  respond: (call: Call) => Response | Promise<Response>
): typeof fetch & { calls: Call[]; __sentinel: string } {
  const calls: Call[] = [];
  const stub = (async (input: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const call: Call = {
      method: init?.method ?? 'GET',
      url: String(input),
      authorization: headers.get('authorization'),
      body: typeof init?.body === 'string' ? init.body : undefined,
    };
    calls.push(call);
    return respond(call);
  }) as typeof fetch & { calls: Call[]; __sentinel: string };
  stub.calls = calls;
  stub.__sentinel = SENTINEL;
  return stub;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const TEMPLATE = {
  id: 't_1',
  name: 'Welcome',
  description: null,
  subject: null,
  previewText: null,
  emailType: 'transactional',
  channel: 'email',
  status: 'DRAFT',
  slug: null,
  publishedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  sourceHash: null,
  variables: [],
  lastEditedFrom: null,
};

function target(fetchImpl?: typeof fetch): WrapsApiTarget {
  return {
    token: TOKEN,
    tokenType: 'api-key',
    apiBase: BASE,
    source: 'hosted',
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
  };
}

async function connect(server: McpServer): Promise<Client> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0.0.0' });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return client;
}

/** The names `registerApiTools` registers for stdio, read from the registrar itself. */
function stdioApiToolNames(): string[] {
  const server = new McpServer({ name: 'probe', version: '0.0.0' });
  const names: string[] = [];
  const original = server.registerTool.bind(server);
  (server as unknown as { registerTool: unknown }).registerTool = (
    name: string,
    ...rest: unknown[]
  ) => {
    names.push(name);
    return (original as (...args: unknown[]) => unknown)(name, ...rest);
  };
  const config = { api: target(), enforcedMode: false, writeEnabled: true } as unknown as MCPConfig;
  registerApiTools(server, config, { hosted: false });
  return names;
}

function mcpPost(body: unknown, headers?: Record<string, string>): Request {
  return new Request('https://mcp.test/mcp', {
    method: 'POST',
    headers: {
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

describe('apiRequest() with source hosted', () => {
  const cases: [string, () => Response | Promise<Response>][] = [
    ['401', () => json(401, { error: 'bad key', code: 'unauthorized' })],
    ['403', () => json(403, { error: 'nope', code: 'forbidden' })],
    ['500', () => json(500, { error: 'boom', code: 'internal', requestId: 'req_1' })],
    ['non-JSON 2xx', () => new Response('<html>', { status: 200 })],
    [
      'a fetch that throws',
      () => {
        throw new TypeError('fetch failed');
      },
    ],
  ];

  for (const [label, respond] of cases) {
    it(`names no env var, CLI command, config file or restart for ${label}`, async () => {
      const stub = stubFetch(respond);
      const result = await apiRequest(target(stub), { method: 'GET', path: '/v1/contacts' });
      expect(result.ok).toBe(false);
      const out = JSON.stringify(result);
      expect(out).not.toMatch(STDIO_TERMS);
      expect(out).not.toContain(TOKEN);
      expect(out).not.toContain(SENTINEL);
    });
  }

  it('answers 401 and 403 in the hosted wording', async () => {
    const r401 = await apiRequest(target(stubFetch(() => json(401, {}))), {
      method: 'GET',
      path: '/v1/x',
    });
    expect(r401.ok === false && r401.error.content[0]?.text).toBe(
      'The API key used to connect was rejected (revoked, expired or from another environment). Reconnect with a current key.'
    );
    const r403 = await apiRequest(
      target(stubFetch(() => json(403, { error: 'no scope', code: 'forbidden' }))),
      { method: 'GET', path: '/v1/x' }
    );
    expect(r403.ok === false && r403.error.content[0]?.text).toBe(
      "Permission denied (code: forbidden): no scope. The API key's scopes or the organization's plan does not allow this action. Ask an organization admin for a key with the scope this action needs, or check the plan."
    );
  });

  it('keeps the stdio wording for the other sources', async () => {
    const stub = stubFetch(() => json(401, {}));
    const env = await apiRequest(
      { ...target(stub), source: 'env' },
      { method: 'GET', path: '/v1/x' }
    );
    expect(env.ok === false && env.error.content[0]?.text).toContain('WRAPS_API_KEY');
    const session = await apiRequest(
      { ...target(stub), source: 'cli-session' },
      { method: 'GET', path: '/v1/x' }
    );
    expect(session.ok === false && session.error.content[0]?.text).toContain('wraps auth login');
  });

  it('calls the injected fetch with the Bearer token, and not the global fetch', async () => {
    const globalFetch = vi.fn();
    vi.stubGlobal('fetch', globalFetch);
    try {
      const stub = stubFetch(() => json(200, { ok: true }));
      const result = await apiRequest(target(stub), { method: 'GET', path: '/v1/ping' });
      expect(result.ok).toBe(true);
      expect(stub.calls[0]?.authorization).toBe(`Bearer ${TOKEN}`);
      expect(globalFetch).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('toHostedText()', () => {
  it('drops each stdio-only sentence and clause', () => {
    expect(toHostedText('Create a thing. Requires WRAPS_WRITE_ENABLED=true. Returns one.')).toBe(
      'Create a thing. Returns one.'
    );
    expect(toHostedText('Change it. Needs WRAPS_WRITE_ENABLED=true.')).toBe('Change it.');
    expect(
      toHostedText('Add it. Writes are gated: this needs WRAPS_WRITE_ENABLED=true. Done.')
    ).toBe('Add it. Done.');
    expect(toHostedText('Send it. Requires write mode (WRAPS_WRITE_ENABLED=true).')).toBe(
      'Send it.'
    );
    expect(toHostedText('Delete it. Requires confirm: true and WRAPS_WRITE_ENABLED=true.')).toBe(
      'Delete it. Requires confirm: true.'
    );
    expect(
      toHostedText('Delete it. Requires confirm: true, and needs WRAPS_WRITE_ENABLED=true.')
    ).toBe('Delete it. Requires confirm: true.');
    expect(
      toHostedText('Requires an organization owner or admin, and WRAPS_WRITE_ENABLED=true.')
    ).toBe('Requires an organization owner or admin.');
    expect(
      toHostedText(
        'Approve. Not registered when this server runs as an enforced agent (WRAPS_AGENT_ID set): a leashed agent cannot approve its own sends.'
      )
    ).toBe('Approve.');
  });

  it('removes pointers to tools the hosted server does not serve', () => {
    expect(
      toHostedText(
        'List approvals. Use status=PENDING to see sends waiting for approve_agent_approval or reject_agent_approval. Next.'
      )
    ).toBe(
      'List approvals. Use status=PENDING to see sends waiting for approval; reject one with reject_agent_approval, or approve it in the Wraps dashboard. Next.'
    );
    expect(
      toHostedText('List agents. Use the id from here with kill_agent and set_agent_policy. Next.')
    ).toBe('List agents. Use the id from here with kill_agent. Next.');
    expect(
      toHostedText(
        "Metrics. For one message's own events use get_email_event_log, and for individual sends use list_recent_sends. Next."
      )
    ).toBe(
      'Metrics. For the individual sends in the Wraps send log use list_email_logs, and for one send use get_email_log. Next.'
    );
    expect(
      toHostedText(
        'Remove it. Lookup: to check whether an address is suppressed, and why, call list_suppressions with `email` first; this tool does not look up or list. Next.'
      )
    ).toBe(
      'Remove it. To see which addresses are suppressed, call list_account_suppressions; this tool does not look up or list suppressions. Next.'
    );
  });

  it('words the agent write requirement for an API key only', () => {
    expect(
      toHostedText(
        'Kill it. Requires an API key with the agents:write scope, or a Wraps CLI login session as an organization owner or admin; otherwise the call fails with 403. Next.'
      )
    ).toBe(
      'Kill it. Requires an API key with the agents:write scope; otherwise the call fails with 403. Next.'
    );
  });

  it('kill_agent and reject_agent_approval tell a hosted caller the key scope, not a login session', async () => {
    const client = await connect(createApiToolServer(target(stubFetch(() => json(200, {})))));
    const { tools } = await client.listTools();
    for (const name of HOSTED_AGENT_WRITE_TOOLS) {
      const description = tools.find((t) => t.name === name)?.description ?? '';
      expect(description).toContain('Requires an API key with the agents:write scope');
      expect(description).not.toMatch(/session|owner or admin/);
    }
  });

  it('rewrites the stdio role and scope hint to the hosted wording', () => {
    expect(
      toHostedText(
        "Permission denied. Your role (for a wraps auth login session), your API key's scopes (for WRAPS_API_KEY) or your plan does not allow this action. Ask an organization admin to check your role or to create a key with the scope this action needs, or check your plan."
      )
    ).toBe(
      "Permission denied. The API key's scopes or the organization's plan does not allow this action. Ask an organization admin for a key with the scope this action needs, or check the plan."
    );
  });

  it('leaves text with nothing stdio-specific unchanged', () => {
    const text = 'List contacts. Use it before create_contact. Returns a page.';
    expect(toHostedText(text)).toBe(text);
  });

  it('leaves no stdio advice in any API tool description or input field description', async () => {
    const hosted = await connect(createApiToolServer(target(stubFetch(() => json(200, {})))));
    const { tools } = await hosted.listTools();
    expect(tools.length).toBeGreaterThan(0);
    const out = JSON.stringify(tools);
    expect(out).not.toMatch(STDIO_TERMS);
    // No excluded tool is named anywhere. A workflow step type "send_email" is not the tool.
    const named = [...HOSTED_EXCLUDED_AGENT_TOOLS, ...AWS_TOOLS].filter((name) =>
      new RegExp(`\\b${name}\\b`).test(out.replaceAll('a send_email or send_sms step', ''))
    );
    expect(named).toEqual([]);
  });

  it('points hosted remove_suppression at list_account_suppressions, and never at the stdio list_suppressions', async () => {
    const hosted = await connect(createApiToolServer(target(stubFetch(() => json(200, {})))));
    const { tools } = await hosted.listTools();
    const description = tools.find((t) => t.name === 'remove_suppression')?.description ?? '';
    expect(description).toContain('call list_account_suppressions');
    expect(description).toContain('this tool does not look up or list suppressions');
    expect(description).not.toMatch(/\blist_suppressions\b/);
  });

  it('names list_aws_accounts as the source of the awsAccountId in the suppression write tools', async () => {
    const hosted = await connect(createApiToolServer(target(stubFetch(() => json(200, {})))));
    const { tools } = await hosted.listTools();
    for (const name of ['add_suppression', 'remove_suppression']) {
      const schema = JSON.stringify(tools.find((t) => t.name === name)?.inputSchema);
      expect(schema, name).toContain('the id field of list_aws_accounts');
    }
  });
});

describe('createApiToolServer()', () => {
  it('lists exactly the API-backed tools minus the three capability-adding agent tools, plus the template editor tools', async () => {
    const client = await connect(createApiToolServer(target(stubFetch(() => json(200, {})))));
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    const expected = [
      ...stdioApiToolNames().filter((n) => !HOSTED_EXCLUDED_AGENT_TOOLS.includes(n)),
      ...TEMPLATE_EDITOR_TOOLS,
    ].sort();
    expect(expected.length).toBeGreaterThan(0);
    expect(names).toEqual(expected);
    for (const gone of [...HOSTED_EXCLUDED_AGENT_TOOLS, ...AWS_TOOLS]) {
      expect(names).not.toContain(gone);
    }
  });

  it('never serves approve_agent_approval, create_agent or set_agent_policy', async () => {
    // Named here, not derived: any key with agents:write could approve its own held send or
    // loosen its own policy, so adding one of these to hosted must fail a test.
    const client = await connect(createApiToolServer(target(stubFetch(() => json(200, {})))));
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).not.toContain('approve_agent_approval');
    expect(names).not.toContain('create_agent');
    expect(names).not.toContain('set_agent_policy');
    for (const name of HOSTED_AGENT_WRITE_TOOLS) {
      expect(names).toContain(name);
    }
    const call = await client.callTool({
      name: 'approve_agent_approval',
      arguments: { id: 'ap_1', confirm: true },
    });
    expect(call.isError).toBe(true);
  });

  it('kill_agent reaches fetch as POST /v1/agents/<id>/kill with the Bearer token and no write gate', async () => {
    const stub = stubFetch(() =>
      json(200, {
        agent: { id: 'ag_1', name: 'Support bot', status: 'KILLED' },
        syncStatus: 'synced',
      })
    );
    const client = await connect(createApiToolServer(target(stub)));
    const result = await client.callTool({
      name: 'kill_agent',
      arguments: { id: 'ag_1', confirm: true },
    });
    expect(result.isError).toBeFalsy();
    expect(stub.calls).toHaveLength(1);
    expect(stub.calls[0]?.method).toBe('POST');
    expect(new URL(stub.calls[0]?.url ?? '').pathname).toBe('/v1/agents/ag_1/kill');
    expect(stub.calls[0]?.authorization).toBe(`Bearer ${TOKEN}`);
    expect(result.structuredContent).toMatchObject({ id: 'ag_1', status: 'KILLED' });
  });

  it('reject_agent_approval reaches fetch as POST /v1/agents/approvals/<id>/reject with the Bearer token', async () => {
    const stub = stubFetch(() =>
      json(200, {
        id: 'ap_1',
        organizationId: 'org_1',
        agentId: 'ag_1',
        payload: { from: 'bot@example.com', to: 'user@example.com', subject: 'Hi' },
        reason: null,
        status: 'REJECTED',
        decidedBy: 'user_1',
        decidedAt: '2026-01-01T00:00:00.000Z',
        messageId: null,
        errorMessage: null,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      })
    );
    const client = await connect(createApiToolServer(target(stub)));
    const result = await client.callTool({
      name: 'reject_agent_approval',
      arguments: { id: 'ap_1', confirm: true },
    });
    expect(result.isError).toBeFalsy();
    expect(stub.calls).toHaveLength(1);
    expect(stub.calls[0]?.method).toBe('POST');
    expect(new URL(stub.calls[0]?.url ?? '').pathname).toBe('/v1/agents/approvals/ap_1/reject');
    expect(stub.calls[0]?.authorization).toBe(`Bearer ${TOKEN}`);
    expect(result.structuredContent).toMatchObject({ id: 'ap_1', status: 'REJECTED' });
  });

  it('reject_agent_approval passes a validating client when the API adds fields the output schema does not list', async () => {
    const stub = stubFetch(() =>
      json(200, {
        id: 'ap_1',
        organizationId: 'org_1',
        agentId: 'ag_1',
        payload: {
          from: 'bot@example.com',
          to: 'user@example.com',
          subject: 'Hi',
          cc: 'x@example.com',
        },
        reason: null,
        status: 'REJECTED',
        decidedBy: 'user_1',
        decidedAt: '2026-01-01T00:00:00.000Z',
        messageId: null,
        errorMessage: null,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        addedLater: 'a field a newer API returns',
      })
    );
    const client = await connect(createApiToolServer(target(stub)));
    // listTools caches each tool's output schema; callTool then validates structuredContent.
    await client.listTools();
    const result = await client.callTool({
      name: 'reject_agent_approval',
      arguments: { id: 'ap_1', confirm: true },
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ id: 'ap_1', status: 'REJECTED' });
    expect(result.structuredContent).not.toHaveProperty('addedLater');
    expect((result.structuredContent as { payload: object }).payload).not.toHaveProperty('cc');
  });

  it('kill_agent and reject_agent_approval on hosted still refuse without confirm: true, before any fetch', async () => {
    const stub = stubFetch(() => json(200, {}));
    const client = await connect(createApiToolServer(target(stub)));
    for (const name of HOSTED_AGENT_WRITE_TOOLS) {
      const result = await client.callTool({ name, arguments: { id: 'x_1' } });
      expect(result.isError).toBe(true);
    }
    expect(stub.calls).toHaveLength(0);
  });

  it('get_template reaches the stub fetch as GET /v1/templates/<id> with the Bearer token', async () => {
    const stub = stubFetch(() => json(200, { id: 't_1', name: 'Welcome' }));
    const client = await connect(createApiToolServer(target(stub)));
    await client.callTool({ name: 'get_template', arguments: { id: 't_1' } });
    expect(stub.calls).toHaveLength(1);
    expect(stub.calls[0]?.method).toBe('GET');
    expect(new URL(stub.calls[0]?.url ?? '').pathname).toBe('/v1/templates/t_1');
    expect(stub.calls[0]?.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it('serves the connected-account tools and reaches the API as GET with the Bearer token', async () => {
    const stub = stubFetch((call) =>
      new URL(call.url).pathname === '/v1/connections'
        ? json(200, { connections: [] })
        : json(200, {
            entries: [],
            hasMore: false,
            deniedAccountIds: [],
            unreachableAccountIds: [],
          })
    );
    const client = await connect(createApiToolServer(target(stub)));
    const names = (await client.listTools()).tools.map((t) => t.name);
    for (const name of [
      'list_aws_accounts',
      'list_domains',
      'get_domain',
      'list_account_suppressions',
    ]) {
      expect(names).toContain(name);
    }

    await client.callTool({ name: 'list_aws_accounts', arguments: {} });
    await client.callTool({ name: 'list_account_suppressions', arguments: { limit: 5 } });
    expect(
      stub.calls.map((c) => `${c.method} ${new URL(c.url).pathname}${new URL(c.url).search}`)
    ).toEqual(['GET /v1/connections', 'GET /v1/suppressions?limit=5']);
    expect(stub.calls.every((c) => c.authorization === `Bearer ${TOKEN}`)).toBe(true);
  });

  it('create_topic reaches fetch with no write gate', async () => {
    const stub = stubFetch(() => json(201, { id: 'tp_1', name: 'News', slug: 'news' }));
    const client = await connect(createApiToolServer(target(stub)));
    await client.callTool({ name: 'create_topic', arguments: { name: 'News' } });
    expect(stub.calls).toHaveLength(1);
    expect(stub.calls[0]?.method).toBe('POST');
    expect(new URL(stub.calls[0]?.url ?? '').pathname).toBe('/v1/topics');
  });

  it('takes the fetch option over the target fetch', async () => {
    const fromTarget = stubFetch(() => json(200, {}));
    const fromOption = stubFetch(() => json(200, { id: 't_1', name: 'x' }));
    const client = await connect(createApiToolServer(target(fromTarget), { fetch: fromOption }));
    await client.callTool({ name: 'get_template', arguments: { id: 't_1' } });
    expect(fromOption.calls).toHaveLength(1);
    expect(fromTarget.calls).toHaveLength(0);
  });

  it('never puts the token or the fetch sentinel in a tool error', async () => {
    const results: unknown[] = [];
    for (const respond of [
      () => json(401, { error: 'bad', code: 'unauthorized' }),
      () => json(403, { error: 'no', code: 'forbidden' }),
      () => json(500, { error: 'boom' }),
      () => new Response('<html>', { status: 200 }),
      () => {
        throw new TypeError('fetch failed');
      },
    ]) {
      const client = await connect(createApiToolServer(target(stubFetch(respond))));
      results.push(await client.callTool({ name: 'get_template', arguments: { id: 't_1' } }));
      results.push(await client.callTool({ name: 'create_topic', arguments: { name: 'N' } }));
      results.push(
        await client.callTool({ name: 'delete_topic', arguments: { id: 't_1', confirm: true } })
      );
    }
    const out = JSON.stringify(results);
    expect(out).toContain('isError');
    expect(out).not.toContain(TOKEN);
    expect(out).not.toContain(SENTINEL);
    expect(out).not.toMatch(STDIO_TERMS);
  });
});

describe('handleHostedMcpRequest()', () => {
  const stub = () => stubFetch(() => json(200, TEMPLATE));

  it('answers a bare tools/list with 200 and tools, with no initialize first', async () => {
    const res = await handleHostedMcpRequest(
      mcpPost({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      target(stub())
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { result: { tools: { name: string }[] } };
    expect(body.result.tools.length).toBeGreaterThan(0);
  });

  it('answers initialize with the server info', async () => {
    const res = await handleHostedMcpRequest(
      mcpPost({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'test', version: '0.0.0' },
        },
      }),
      target(stub())
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { result: { serverInfo: { name: string } } };
    expect(body.result.serverInfo.name).toBe('@wraps.dev/mcp-hosted');
  });

  it('answers a notification-only POST with 202', async () => {
    const res = await handleHostedMcpRequest(
      mcpPost({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      target(stub())
    );
    expect(res.status).toBe(202);
  });

  it('answers 406 when Accept lacks text/event-stream', async () => {
    const res = await handleHostedMcpRequest(
      mcpPost({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { accept: 'application/json' }),
      target(stub())
    );
    expect(res.status).toBe(406);
  });

  it('runs a tools/call with the body passed as parsedBody after the request was consumed', async () => {
    const fetchStub = stub();
    const payload = {
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'get_template', arguments: { id: 't_1' } },
    };
    const request = mcpPost(payload);
    await request.text(); // the framework already read the body
    const res = await handleHostedMcpRequest(request, target(fetchStub), { parsedBody: payload });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { id: number; result: { isError?: boolean } };
    expect(body.id).toBe(7);
    expect(body.result.isError).toBeFalsy();
    expect(new URL(fetchStub.calls[0]?.url ?? '').pathname).toBe('/v1/templates/t_1');
  });

  it('shares nothing between requests', async () => {
    const a = stub();
    const b = stub();
    const call = (f: typeof a) =>
      handleHostedMcpRequest(
        mcpPost({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'get_template', arguments: { id: 't_1' } },
        }),
        target(f)
      );
    await call(a);
    await call(b);
    expect(a.calls).toHaveLength(1);
    expect(b.calls).toHaveLength(1);
  });
});

describe('template editor tool visibility', () => {
  const stub = () => stubFetch(() => json(200, {}));
  const listNames = async (server: McpServer) =>
    (await (await connect(server)).listTools()).tools.map((t) => t.name);

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('exports the editor tool names', () => {
    expect([...TEMPLATE_EDITOR_TOOLS]).toEqual([
      'get_template_tree',
      'apply_template_ops',
      'render_template',
      'list_library_files',
      'get_library_file',
      'put_library_file',
    ]);
  });

  it('hosted registers them by default, with WRAPS_MCP_EDITOR_TOOLS unset', async () => {
    vi.stubEnv('WRAPS_MCP_EDITOR_TOOLS', '');
    const names = await listNames(createApiToolServer(target(stub())));
    for (const tool of TEMPLATE_EDITOR_TOOLS) {
      expect(names).toContain(tool);
    }
  });

  it('excludeTools removes only the named tools from tools/list', async () => {
    const names = await listNames(
      createApiToolServer(target(stub()), { excludeTools: TEMPLATE_EDITOR_TOOLS })
    );
    for (const tool of TEMPLATE_EDITOR_TOOLS) {
      expect(names).not.toContain(tool);
    }
    expect(names).toContain('get_template');
    expect(names).toContain('update_template');
  });

  it('a call to an excluded tool is refused as unknown and sends no API request', async () => {
    const fetchStub = stub();
    const client = await connect(
      createApiToolServer(target(fetchStub), { excludeTools: ['render_template'] })
    );
    const result = await client
      .callTool({ name: 'render_template', arguments: { id: 't_1' } })
      .catch((err: unknown) => err);
    expect(String(JSON.stringify(result) + String(result))).toContain(
      'Tool render_template not found'
    );
    expect(fetchStub.calls).toHaveLength(0);
  });

  it('a tool that is not excluded still works on a server built with excludeTools', async () => {
    const fetchStub = stubFetch(() => json(200, TEMPLATE));
    const client = await connect(
      createApiToolServer(target(fetchStub), { excludeTools: TEMPLATE_EDITOR_TOOLS })
    );
    const result = await client.callTool({ name: 'get_template', arguments: { id: 't_1' } });
    expect(result.isError).toBeFalsy();
    expect(fetchStub.calls).toHaveLength(1);
    expect(new URL(fetchStub.calls[0]?.url ?? '').pathname).toBe('/v1/templates/t_1');
  });

  it('excludeTools passes through handleHostedMcpRequest', async () => {
    const response = await handleHostedMcpRequest(
      mcpPost({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      target(stub()),
      { excludeTools: ['apply_template_ops'] }
    );
    const body = (await response.json()) as { result: { tools: { name: string }[] } };
    const names = body.result.tools.map((t) => t.name);
    expect(names).not.toContain('apply_template_ops');
    expect(names).toContain('get_template_tree');
    expect(names).toContain('render_template');
  });

  const config = { api: target(), enforcedMode: false, writeEnabled: true } as unknown as MCPConfig;
  const stdioNames = (): string[] => {
    const server = new McpServer({ name: 'probe', version: '0.0.0' });
    const names: string[] = [];
    const original = server.registerTool.bind(server);
    (server as unknown as { registerTool: unknown }).registerTool = (
      name: string,
      ...rest: unknown[]
    ) => {
      names.push(name);
      return (original as (...args: unknown[]) => unknown)(name, ...rest);
    };
    registerApiTools(server, config, { hosted: false });
    return names;
  };

  it('stdio leaves them out when WRAPS_MCP_EDITOR_TOOLS is unset', () => {
    vi.stubEnv('WRAPS_MCP_EDITOR_TOOLS', '');
    const names = stdioNames();
    for (const tool of TEMPLATE_EDITOR_TOOLS) {
      expect(names).not.toContain(tool);
    }
  });

  it('stdio registers them when WRAPS_MCP_EDITOR_TOOLS=1', () => {
    vi.stubEnv('WRAPS_MCP_EDITOR_TOOLS', '1');
    const names = stdioNames();
    for (const tool of TEMPLATE_EDITOR_TOOLS) {
      expect(names).toContain(tool);
    }
  });

  it('stdio ignores other values of WRAPS_MCP_EDITOR_TOOLS', () => {
    vi.stubEnv('WRAPS_MCP_EDITOR_TOOLS', 'true');
    expect(stdioNames()).not.toContain('apply_template_ops');
  });
});
