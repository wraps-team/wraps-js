import { describe, expect, it } from 'vitest';
import { registerGetLibraryFile } from '../../tools/get-library-file.ts';
import { connectTool, makeApiConfig, mockApi } from '../helpers/mock-api.ts';

const PATH = '/v1/templates/library/file';
const FILE = {
  path: 'components/footer.tsx',
  source: 'export const Footer = () => null;\n',
  sourceHash: 'a'.repeat(64),
  version: 2,
  updatedAt: '2026-01-02T00:00:00.000Z',
  lastEditedFrom: null,
};

async function call(args: Record<string, unknown> = { path: FILE.path }) {
  const client = await connectTool(registerGetLibraryFile, makeApiConfig());
  const result = await client.callTool({ name: 'get_library_file', arguments: args });
  return { result, text: (result.content as { text: string }[])[0]?.text ?? '' };
}

describe('get_library_file', () => {
  it('sends the path as a query parameter and returns the file', async () => {
    const api = mockApi([{ method: 'GET', path: PATH, query: { path: FILE.path }, body: FILE }]);

    const { result, text } = await call();

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual(FILE);
    expect(text).toContain(`sourceHash ${FILE.sourceHash}`);
    expect(text).toContain('ifMatch');
    expect(api.calls).toHaveLength(1);
    expect(api.calls[0]?.method).toBe('GET');
    expect(api.calls[0]?.query).toEqual({ path: FILE.path });
    expect(api.calls[0]?.body).toBeUndefined();
  });

  it('returns a long source whole', async () => {
    const source = 'x'.repeat(200_000);
    mockApi([{ method: 'GET', path: PATH, body: { ...FILE, source } }]);

    const { result } = await call();

    expect((result.structuredContent as { source: string }).source).toBe(source);
  });

  it.each([
    [403, { error: "You don't have permission to perform this action" }, 'Permission denied'],
    [404, { error: 'not_found', message: 'Library file not found' }, 'Library file not found'],
    [404, { error: 'Not found', code: 'NOT_FOUND' }, 'Not found'],
    [422, { error: 'invalid_request', message: 'path: too long' }, 'path: too long'],
    [429, { error: 'Rate limit exceeded' }, 'Rate limited'],
  ])('passes a %i through as a tool error: %o', async (status, body, expected) => {
    mockApi([{ method: 'GET', path: PATH, status, body }]);

    const { result, text } = await call();

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toBeUndefined();
    expect(text).toContain(expected);
  });

  it.each([
    ['no path', {}],
    ['an empty path', { path: '' }],
    ['a path over 256 characters', { path: `${'a'.repeat(254)}.ts` }],
  ])('rejects %s before any request', async (_name, args) => {
    const api = mockApi([]);

    const { result } = await call(args);

    expect(result.isError).toBe(true);
    expect(api.calls).toHaveLength(0);
  });

  it('is annotated read-only', async () => {
    const client = await connectTool(registerGetLibraryFile, makeApiConfig());
    const { tools } = await client.listTools();
    expect(tools[0]?.annotations).toEqual({ readOnlyHint: true, idempotentHint: true });
  });
});
