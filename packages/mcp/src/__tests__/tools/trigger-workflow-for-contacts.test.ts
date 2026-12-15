import { describe, expect, it } from 'vitest';
import { registerTriggerWorkflowForContacts } from '../../tools/trigger-workflow-for-contacts.ts';
import { connectTool, makeApiConfig, mockApi } from '../helpers/mock-api.ts';

const NAME = 'trigger_workflow_for_contacts';
const PATH = '/v1/workflows/wf_1/trigger/batch';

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
    const result = await client.callTool({ name: NAME, arguments: args });
    expect(result.isError).toBe(true);
    return text(result);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

async function open(writeEnabled = true) {
  return connectTool(registerTriggerWorkflowForContacts, makeApiConfig({ writeEnabled }));
}

const CONTACTS = [{ contactId: 'c_1' }, { contactEmail: 'ada@example.com' }];

describe('trigger_workflow_for_contacts', () => {
  it('refuses when write is disabled, and sends no request', async () => {
    const api = mockApi([]);
    const client = await open(false);

    const result = await client.callTool({
      name: NAME,
      arguments: { workflowId: 'wf_1', contacts: CONTACTS, confirm: true },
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
    const client = await open();

    const refusal = await callExpectingRefusal(client, {
      workflowId: 'wf_1',
      contacts: CONTACTS,
      ...extra,
    });

    expect(refusal).toContain('confirm must be true');
    expect(api.calls).toHaveLength(0);
    await client.close();
  });

  it('posts the contacts and shared data, without confirm, to the batch route', async () => {
    const api = mockApi([
      {
        method: 'POST',
        path: PATH,
        body: {
          success: true,
          workflowId: 'wf_1',
          workflowName: 'Onboarding',
          triggered: 2,
          errors: [],
        },
      },
    ]);
    const client = await open();
    const contacts = [
      { contactId: 'c_1', data: { plan: 'pro' } },
      { contactEmail: 'ada@example.com' },
    ];

    const result = await client.callTool({
      name: NAME,
      arguments: { workflowId: 'wf_1', contacts, data: { campaign: 'q4' }, confirm: true },
    });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({
      id: 'wf_1',
      workflowName: 'Onboarding',
      triggered: 2,
      errors: [],
    });
    expect(api.calls).toHaveLength(1);
    expect(api.calls[0]).toMatchObject({ method: 'POST', path: PATH });
    expect(api.calls[0].body).toEqual({ contacts, data: { campaign: 'q4' } });
    expect(api.calls[0].query).toEqual({});
    await client.close();
  });

  it.each([
    ['not enabled', 'Workflow is not enabled'],
    ['the wrong trigger type', 'Workflow has trigger type "event", expected "api"'],
    ['not found', 'Workflow not found'],
  ])('maps an HTTP 200 refusal (%s) to an error that says nothing started', async (_l, error) => {
    mockApi([{ method: 'POST', path: PATH, body: { success: false, error } }]);
    const client = await open();

    const result = await client.callTool({
      name: NAME,
      arguments: { workflowId: 'wf_1', contacts: CONTACTS, confirm: true },
    });

    expect(result.isError).toBe(true);
    expect(text(result)).toContain(error);
    expect(text(result)).toContain('Nothing was started');
    await client.close();
  });

  it('returns a partial failure where some runs started as a normal result listing the errors', async () => {
    mockApi([
      {
        method: 'POST',
        path: PATH,
        body: {
          success: false,
          workflowId: 'wf_1',
          workflowName: 'Onboarding',
          triggered: 1,
          errors: ['Contact not found: ada@example.com'],
        },
      },
    ]);
    const client = await open();

    const result = await client.callTool({
      name: NAME,
      arguments: { workflowId: 'wf_1', contacts: CONTACTS, confirm: true },
    });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({
      id: 'wf_1',
      workflowName: 'Onboarding',
      triggered: 1,
      errors: ['Contact not found: ada@example.com'],
    });
    expect(text(result)).toContain('for 1 contact(s)');
    expect(text(result)).toContain('Contact not found: ada@example.com');
    expect(text(result)).toContain('Retry with only those contacts, never the whole list');
    await client.close();
  });

  it('maps a call where no listed contact was found to an error that says nothing started', async () => {
    mockApi([
      {
        method: 'POST',
        path: PATH,
        body: {
          success: false,
          workflowId: 'wf_1',
          workflowName: 'Onboarding',
          triggered: 0,
          errors: ['Contact not found: c_1', 'Contact not found: ada@example.com'],
        },
      },
    ]);
    const client = await open();

    const result = await client.callTool({
      name: NAME,
      arguments: { workflowId: 'wf_1', contacts: CONTACTS, confirm: true },
    });

    expect(result.isError).toBe(true);
    expect(text(result)).toContain('Contact not found: c_1');
    expect(text(result)).toContain('Nothing was started');
    await client.close();
  });

  it.each([
    ['no contact key', {}],
    ['both contact keys', { contactId: 'c_1', contactEmail: 'ada@example.com' }],
  ])('refuses a contact with %s, and sends no request', async (_label, contact) => {
    const api = mockApi([]);
    const client = await open();

    const refusal = await callExpectingRefusal(client, {
      workflowId: 'wf_1',
      contacts: [{ contactId: 'c_2' }, contact],
      confirm: true,
    });

    expect(refusal).toContain('exactly one of contactId or contactEmail');
    expect(api.calls).toHaveLength(0);
    await client.close();
  });

  it('refuses 101 contacts, and sends no request', async () => {
    const api = mockApi([]);
    const client = await open();

    const contacts = Array.from({ length: 101 }, (_, i) => ({ contactId: `c_${i}` }));
    const refusal = await callExpectingRefusal(client, {
      workflowId: 'wf_1',
      contacts,
      confirm: true,
    });

    expect(refusal).toMatch(/100/);
    expect(api.calls).toHaveLength(0);
    await client.close();
  });

  it('passes a client that validates outputSchema when the API adds an unknown field', async () => {
    mockApi([
      {
        method: 'POST',
        path: PATH,
        body: {
          success: true,
          workflowId: 'wf_1',
          workflowName: 'Onboarding',
          triggered: 2,
          errors: [],
          executionIds: ['ex_1', 'ex_2'],
        },
      },
    ]);
    const client = await open();

    // Listing first caches the output schema, so the client validates the result below.
    await client.listTools();
    const result = await client.callTool({
      name: NAME,
      arguments: { workflowId: 'wf_1', contacts: CONTACTS, confirm: true },
    });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({
      id: 'wf_1',
      workflowName: 'Onboarding',
      triggered: 2,
      errors: [],
    });
    await client.close();
  });

  it('on a server error says runs may be queued and to check list_workflow_executions first', async () => {
    mockApi([
      { method: 'POST', path: PATH, status: 500, body: { error: 'Internal server error' } },
    ]);
    const client = await open();

    const result = await client.callTool({
      name: NAME,
      arguments: { workflowId: 'wf_1', contacts: CONTACTS, confirm: true },
    });

    expect(result.isError).toBe(true);
    expect(text(result)).toContain('HTTP 500');
    expect(text(result)).toContain('may have queued runs for some of these contacts');
    expect(text(result)).toContain(
      'check list_workflow_executions before retrying, and never resend the whole list'
    );
    await client.close();
  });

  it('on a 403 refusal says no run was queued', async () => {
    mockApi([
      {
        method: 'POST',
        path: PATH,
        status: 403,
        body: { error: 'Forbidden', message: 'Missing workflows:write' },
      },
    ]);
    const client = await open();

    const result = await client.callTool({
      name: NAME,
      arguments: { workflowId: 'wf_1', contacts: CONTACTS, confirm: true },
    });

    expect(result.isError).toBe(true);
    expect(text(result)).toContain('After an HTTP 4xx refusal no run was queued.');
    await client.close();
  });

  it('is destructive and states its gates and that it sends real messages', async () => {
    mockApi([]);
    const client = await open();

    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === NAME);
    expect(tool?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(tool?.description).toMatch(/Requires confirm: true/);
    expect(tool?.description).toMatch(/Requires WRAPS_WRITE_ENABLED=true/);
    expect(tool?.description).toMatch(/send real email or SMS/);
    expect(tool?.description).toMatch(/never the whole list/);
    expect(tool?.description).toMatch(
      /When the API answers \(HTTP 200\), the call is an error only/
    );
    await client.close();
  });
});
