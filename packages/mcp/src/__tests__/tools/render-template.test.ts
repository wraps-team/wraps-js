import { describe, expect, it } from 'vitest';
import { RENDER_RESULT_CAP, registerRenderTemplate } from '../../tools/render-template.ts';
import { connectTool, makeApiConfig, mockApi } from '../helpers/mock-api.ts';

const ID = '11111111-2222-4333-8444-555555555555';

describe('render_template', () => {
  it('POSTs testData and turnId and returns html, text, issues and bundleHash', async () => {
    const api = mockApi([
      {
        method: 'POST',
        path: `/v1/templates/${ID}/render`,
        body: {
          html: '<p>Hi Ada</p>',
          text: 'Hi Ada',
          issues: [{ at: 'preamble', message: 'unused import' }],
          bundleHash: 'h_1',
        },
      },
    ]);
    const client = await connectTool(registerRenderTemplate, makeApiConfig());

    const result = await client.callTool({
      name: 'render_template',
      arguments: { id: ID, testData: { name: 'Ada' }, turnId: 'turn_1' },
    });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      html: '<p>Hi Ada</p>',
      htmlTruncated: false,
      text: 'Hi Ada',
      issues: [{ at: 'preamble', message: 'unused import' }],
      bundleHash: 'h_1',
    });
    expect(api.calls[0].method).toBe('POST');
    expect(api.calls[0].path).toBe(`/v1/templates/${ID}/render`);
    expect(api.calls[0].body).toEqual({ testData: { name: 'Ada' }, turnId: 'turn_1' });
  });

  it('sends an empty object body when no testData or turnId is given', async () => {
    const api = mockApi([
      {
        method: 'POST',
        path: `/v1/templates/${ID}/render`,
        body: { html: '', text: '', issues: [], bundleHash: null },
      },
    ]);
    const client = await connectTool(registerRenderTemplate, makeApiConfig());

    const result = await client.callTool({ name: 'render_template', arguments: { id: ID } });

    expect(result.isError).toBeFalsy();
    expect(api.calls[0].body).toEqual({});
  });

  it('cuts html to the cap and reports the full length', async () => {
    mockApi([
      {
        method: 'POST',
        path: `/v1/templates/${ID}/render`,
        body: { html: 'x'.repeat(RENDER_RESULT_CAP + 10), text: 'ok', issues: [], bundleHash: 'h' },
      },
    ]);
    const client = await connectTool(registerRenderTemplate, makeApiConfig());

    const result = await client.callTool({ name: 'render_template', arguments: { id: ID } });

    const out = result.structuredContent as {
      html: string;
      htmlTruncated: boolean;
      htmlLength: number;
    };
    expect(out.html).toHaveLength(RENDER_RESULT_CAP);
    expect(out.htmlTruncated).toBe(true);
    expect(out.htmlLength).toBe(RENDER_RESULT_CAP + 10);
  });

  it('passes render_failed through with its kind', async () => {
    mockApi([
      {
        method: 'POST',
        path: `/v1/templates/${ID}/render`,
        status: 504,
        body: { error: 'render_failed', kind: 'timeout', message: 'the render timed out' },
      },
    ]);
    const client = await connectTool(registerRenderTemplate, makeApiConfig());

    const result = await client.callTool({ name: 'render_template', arguments: { id: ID } });

    expect(result.isError).toBe(true);
    const text = (result.content as { text: string }[])[0].text;
    expect(text).toContain('render_failed/timeout');
    expect(text).toContain('the render timed out');
  });

  it('passes render_unavailable (503) through', async () => {
    mockApi([
      {
        method: 'POST',
        path: `/v1/templates/${ID}/render`,
        status: 503,
        body: {
          error: 'render_unavailable',
          message: 'template rendering is not available yet; retry later',
        },
      },
    ]);
    const client = await connectTool(registerRenderTemplate, makeApiConfig());

    const result = await client.callTool({ name: 'render_template', arguments: { id: ID } });

    expect(result.isError).toBe(true);
    expect((result.content as { text: string }[])[0].text).toContain('render_unavailable');
  });
});
