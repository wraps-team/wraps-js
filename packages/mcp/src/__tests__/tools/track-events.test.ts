import { describe, expect, it } from 'vitest';
import { registerTrackEvents } from '../../tools/track-events.ts';
import { connectTool, makeApiConfig, mockApi } from '../helpers/mock-api.ts';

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
    const result = await client.callTool({ name: 'track_events', arguments: args });
    expect(result.isError).toBe(true);
    return text(result);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

const EVENT = { name: 'purchase.completed', contactId: 'c_1' };

describe('track_events', () => {
  it('refuses when write is disabled, and sends no request', async () => {
    const api = mockApi([]);
    const client = await connectTool(registerTrackEvents, makeApiConfig({ writeEnabled: false }));

    const result = await client.callTool({
      name: 'track_events',
      arguments: { events: [EVENT], confirm: true },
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
    const client = await connectTool(registerTrackEvents, makeApiConfig({ writeEnabled: true }));

    const refusal = await callExpectingRefusal(client, { events: [EVENT], ...extra });

    expect(refusal).toContain('confirm must be true');
    expect(api.calls).toHaveLength(0);
    await client.close();
  });

  it('posts the events, without confirm, to the batch route and returns the counts', async () => {
    const api = mockApi([
      {
        method: 'POST',
        path: '/v1/events/batch',
        body: {
          success: true,
          processed: 3,
          workflowsTriggered: 2,
          executionsResumed: 1,
          errors: [],
        },
      },
    ]);
    const client = await connectTool(registerTrackEvents, makeApiConfig({ writeEnabled: true }));
    const events = [
      { name: 'purchase.completed', contactId: 'c_1', properties: { orderId: 'o_1' } },
      { name: 'trial.started', contactExternalId: 'user-42' },
      { name: 'trial.started', contactEmail: 'ada@example.com' },
    ];

    const result = await client.callTool({
      name: 'track_events',
      arguments: { events, confirm: true },
    });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({
      success: true,
      processed: 3,
      workflowsTriggered: 2,
      executionsResumed: 1,
      errors: [],
    });
    expect(api.calls).toHaveLength(1);
    expect(api.calls[0]).toMatchObject({ method: 'POST', path: '/v1/events/batch' });
    expect(api.calls[0].body).toEqual({ events });
    expect(api.calls[0].query).toEqual({});
    await client.close();
  });

  it('returns a partial failure as a normal result that lists the errors', async () => {
    mockApi([
      {
        method: 'POST',
        path: '/v1/events/batch',
        body: {
          success: false,
          processed: 1,
          workflowsTriggered: 0,
          executionsResumed: 0,
          errors: ['Contact not found for event trial.started'],
        },
      },
    ]);
    const client = await connectTool(registerTrackEvents, makeApiConfig({ writeEnabled: true }));

    const result = await client.callTool({
      name: 'track_events',
      arguments: {
        events: [EVENT, { name: 'trial.started', contactEmail: 'nobody@example.com' }],
        confirm: true,
      },
    });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      success: false,
      processed: 1,
      errors: ['Contact not found for event trial.started'],
    });
    expect(text(result)).toContain('Recorded 1 of 2 event(s)');
    expect(text(result)).toContain('Contact not found for event trial.started');
    await client.close();
  });

  it.each([
    ['no contact key', { name: 'x' }],
    ['two contact keys', { name: 'x', contactId: 'c_1', contactEmail: 'ada@example.com' }],
  ])('refuses an event with %s, and sends no request', async (_label, event) => {
    const api = mockApi([]);
    const client = await connectTool(registerTrackEvents, makeApiConfig({ writeEnabled: true }));

    const refusal = await callExpectingRefusal(client, { events: [EVENT, event], confirm: true });

    expect(refusal).toContain('exactly one of contactId, contactExternalId, or contactEmail');
    expect(api.calls).toHaveLength(0);
    await client.close();
  });

  it('refuses 101 events, and sends no request', async () => {
    const api = mockApi([]);
    const client = await connectTool(registerTrackEvents, makeApiConfig({ writeEnabled: true }));

    const events = Array.from({ length: 101 }, () => EVENT);
    const refusal = await callExpectingRefusal(client, { events, confirm: true });

    expect(refusal).toMatch(/100/);
    expect(api.calls).toHaveLength(0);
    await client.close();
  });

  it('surfaces a 429 from the event allowance as an error', async () => {
    mockApi([
      {
        method: 'POST',
        path: '/v1/events/batch',
        status: 429,
        body: { error: 'event_limit_exceeded', message: 'Monthly event limit reached' },
      },
    ]);
    const client = await connectTool(registerTrackEvents, makeApiConfig({ writeEnabled: true }));

    const result = await client.callTool({
      name: 'track_events',
      arguments: { events: [EVENT], confirm: true },
    });

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toBeUndefined();
    const text = (result.content as Array<{ text: string }>)[0]?.text ?? '';
    expect(text).toContain('After an HTTP 4xx refusal nothing was recorded.');
    expect(text).toMatch(/If this was a timeout[^.]*never resend the whole list\./);
    await client.close();
  });

  it('passes a client that validates outputSchema when the API adds an unknown field', async () => {
    mockApi([
      {
        method: 'POST',
        path: '/v1/events/batch',
        body: {
          success: true,
          processed: 1,
          workflowsTriggered: 0,
          executionsResumed: 0,
          errors: [],
          eventIds: ['ev_1'],
        },
      },
    ]);
    const client = await connectTool(registerTrackEvents, makeApiConfig({ writeEnabled: true }));

    // Listing first caches the output schema, so the client validates the result below.
    await client.listTools();
    const result = await client.callTool({
      name: 'track_events',
      arguments: { events: [EVENT], confirm: true },
    });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({
      success: true,
      processed: 1,
      workflowsTriggered: 0,
      executionsResumed: 0,
      errors: [],
    });
    await client.close();
  });

  it('does not tell the agent to resend when skipped events share a name with recorded ones', async () => {
    mockApi([
      {
        method: 'POST',
        path: '/v1/events/batch',
        body: {
          success: false,
          processed: 1,
          workflowsTriggered: 1,
          executionsResumed: 0,
          errors: ['Contact not found for event purchase.completed'],
        },
      },
    ]);
    const client = await connectTool(registerTrackEvents, makeApiConfig({ writeEnabled: true }));

    const result = await client.callTool({
      name: 'track_events',
      arguments: {
        events: [
          { name: 'purchase.completed', contactId: 'c_1' },
          { name: 'purchase.completed', contactEmail: 'nobody@example.com' },
        ],
        confirm: true,
      },
    });

    expect(result.isError).toBeFalsy();
    const out = text(result);
    expect(out).toContain('cannot be told apart');
    expect(out).toContain('Do not resend any of them until you have checked');
    expect(out).not.toMatch(/resend only/i);
    await client.close();
  });

  it('returns a call where no event was recorded as a normal result', async () => {
    mockApi([
      {
        method: 'POST',
        path: '/v1/events/batch',
        body: {
          success: false,
          processed: 0,
          workflowsTriggered: 0,
          executionsResumed: 0,
          errors: ['Contact not found for event purchase.completed'],
        },
      },
    ]);
    const client = await connectTool(registerTrackEvents, makeApiConfig({ writeEnabled: true }));

    const result = await client.callTool({
      name: 'track_events',
      arguments: { events: [EVENT], confirm: true },
    });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ success: false, processed: 0 });
    expect(text(result)).toContain('Recorded 0 of 1 event(s)');
    await client.close();
  });

  it('on a server error says events may be recorded and to check list_events before retrying', async () => {
    mockApi([
      {
        method: 'POST',
        path: '/v1/events/batch',
        status: 500,
        body: { error: 'Internal server error' },
      },
    ]);
    const client = await connectTool(registerTrackEvents, makeApiConfig({ writeEnabled: true }));

    const result = await client.callTool({
      name: 'track_events',
      arguments: { events: [EVENT], confirm: true },
    });

    expect(result.isError).toBe(true);
    expect(text(result)).toContain('HTTP 500');
    expect(text(result)).toContain('may have recorded some of these events');
    expect(text(result)).toContain(
      'check list_events before retrying, and never resend the whole list'
    );
    await client.close();
  });

  it('is destructive and states its gates and effects in the description', async () => {
    mockApi([]);
    const client = await connectTool(registerTrackEvents, makeApiConfig({ writeEnabled: true }));

    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === 'track_events');
    expect(tool?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(tool?.description).toMatch(/Requires confirm: true/);
    expect(tool?.description).toMatch(/Requires write mode \(WRAPS_WRITE_ENABLED=true\)/);
    expect(tool?.description).toMatch(/counts toward the plan event allowance/);
    expect(tool?.description).toMatch(/START workflows that send/);
    expect(tool?.description).toMatch(/RESUME workflow steps/);
    expect(tool?.description).toMatch(/a smaller batch may still fit/);
    expect(tool?.description).toMatch(/cannot be told apart/);
    await client.close();
  });
});
