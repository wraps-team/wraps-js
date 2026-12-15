import { describe, expect, it } from 'vitest';
import { registerDeleteContacts } from '../../tools/delete-contacts.ts';
import { connectTool, makeApiConfig, mockApi } from '../helpers/mock-api.ts';

const A = '0b6f3c1e-6a59-4b8e-9d2a-3f1c7e5a9b01';
const B = '5d2e8f4a-1c3b-4e7d-8a9f-0b1c2d3e4f50';
const C = '9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d';

function text(result: { content?: unknown }): string {
  const first = (result.content as { type: string; text: string }[] | undefined)?.[0];
  return first?.text ?? '';
}

/** Calls the tool and returns the refusal text, whether the SDK returns it or throws it. */
async function callExpectingRefusal(
  client: Awaited<ReturnType<typeof connectTool>>,
  args: Record<string, unknown>
): Promise<string> {
  try {
    const result = await client.callTool({ name: 'delete_contacts', arguments: args });
    expect(result.isError).toBe(true);
    return text(result);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

describe('delete_contacts', () => {
  it('refuses when write is disabled, and sends no request', async () => {
    const api = mockApi([]);
    const client = await connectTool(
      registerDeleteContacts,
      makeApiConfig({ writeEnabled: false })
    );

    const result = await client.callTool({
      name: 'delete_contacts',
      arguments: { ids: [A], confirm: true },
    });

    expect(result.isError).toBe(true);
    expect(text(result)).toContain('WRAPS_WRITE_ENABLED=true');
    expect(api.calls).toHaveLength(0);
    await client.close();
  });

  it.each([
    ['missing', {}],
    ['false', { confirm: false }],
    ['the string "true"', { confirm: 'true' }],
  ])('refuses when confirm is %s, and sends no request', async (_label, extra) => {
    const api = mockApi([]);
    const client = await connectTool(registerDeleteContacts, makeApiConfig({ writeEnabled: true }));

    const refusal = await callExpectingRefusal(client, { ids: [A], ...extra });

    expect(refusal).toContain('confirm must be true');
    expect(api.calls).toHaveLength(0);
    await client.close();
  });

  it('sends the deduplicated ids to the bulk route and returns the deleted count', async () => {
    const api = mockApi([
      { method: 'DELETE', path: '/v1/contacts', body: { success: true, deleted: 2 } },
    ]);
    const client = await connectTool(registerDeleteContacts, makeApiConfig({ writeEnabled: true }));

    const result = await client.callTool({
      name: 'delete_contacts',
      arguments: { ids: [A, B, A], confirm: true },
    });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({ deleted: 2 });
    expect(text(result)).toContain('Deleted 2 of 2 contact(s)');
    expect(api.calls).toHaveLength(1);
    expect(api.calls[0]).toMatchObject({ method: 'DELETE', path: '/v1/contacts' });
    expect(api.calls[0].body).toEqual({ ids: [A, B] });
    expect(api.calls[0].query).toEqual({});
    expect(api.calls[0].headers.authorization).toBe('Bearer test-token-not-real');
    await client.close();
  });

  it('says how many ids were skipped when the count is lower than the ids sent', async () => {
    mockApi([{ method: 'DELETE', path: '/v1/contacts', body: { success: true, deleted: 1 } }]);
    const client = await connectTool(registerDeleteContacts, makeApiConfig({ writeEnabled: true }));

    const result = await client.callTool({
      name: 'delete_contacts',
      arguments: { ids: [A, B, C], confirm: true },
    });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({ deleted: 1 });
    expect(text(result)).toContain('2 id(s) were not contacts of this organization');
    await client.close();
  });

  it('refuses an email or externalId instead of a UUID, and sends no request', async () => {
    const api = mockApi([]);
    const client = await connectTool(registerDeleteContacts, makeApiConfig({ writeEnabled: true }));

    const refusal = await callExpectingRefusal(client, {
      ids: [A, 'jane@example.com'],
      confirm: true,
    });

    expect(refusal).toMatch(/uuid/i);
    expect(api.calls).toHaveLength(0);
    await client.close();
  });

  it('refuses 101 ids, and sends no request', async () => {
    const api = mockApi([]);
    const client = await connectTool(registerDeleteContacts, makeApiConfig({ writeEnabled: true }));

    const ids = Array.from({ length: 101 }, () => crypto.randomUUID());
    const refusal = await callExpectingRefusal(client, { ids, confirm: true });

    expect(refusal).toMatch(/100/);
    expect(api.calls).toHaveLength(0);
    await client.close();
  });

  it('accepts exactly 100 ids', async () => {
    const api = mockApi([
      { method: 'DELETE', path: '/v1/contacts', body: { success: true, deleted: 100 } },
    ]);
    const client = await connectTool(registerDeleteContacts, makeApiConfig({ writeEnabled: true }));

    const ids = Array.from({ length: 100 }, () => crypto.randomUUID());
    const result = await client.callTool({
      name: 'delete_contacts',
      arguments: { ids, confirm: true },
    });

    expect(result.isError).toBeFalsy();
    expect((api.calls[0].body as { ids: string[] }).ids).toHaveLength(100);
    await client.close();
  });

  it('surfaces a 403 as an error', async () => {
    mockApi([
      {
        method: 'DELETE',
        path: '/v1/contacts',
        status: 403,
        body: { error: 'Forbidden: missing contacts:delete' },
      },
    ]);
    const client = await connectTool(registerDeleteContacts, makeApiConfig({ writeEnabled: true }));

    const result = await client.callTool({
      name: 'delete_contacts',
      arguments: { ids: [A], confirm: true },
    });

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toBeUndefined();
    await client.close();
  });

  it('passes a client that validates outputSchema when the API adds an unknown field', async () => {
    mockApi([
      {
        method: 'DELETE',
        path: '/v1/contacts',
        body: { success: true, deleted: 1, auditId: 'aud_1' },
      },
    ]);
    const client = await connectTool(registerDeleteContacts, makeApiConfig({ writeEnabled: true }));

    // Listing first caches the output schema, so the client validates the result below.
    await client.listTools();
    const result = await client.callTool({
      name: 'delete_contacts',
      arguments: { ids: [A], confirm: true },
    });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({ deleted: 1 });
    await client.close();
  });

  it('is destructive and states its gates in the description', async () => {
    mockApi([]);
    const client = await connectTool(registerDeleteContacts, makeApiConfig({ writeEnabled: true }));

    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === 'delete_contacts');
    expect(tool?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(tool?.description).toMatch(/Requires confirm: true/);
    expect(tool?.description).toMatch(/Requires WRAPS_WRITE_ENABLED=true/);
    expect(tool?.description).toMatch(/cannot be undone/);
    expect(tool?.description).toMatch(/not which ids were not found/);
    await client.close();
  });
});
