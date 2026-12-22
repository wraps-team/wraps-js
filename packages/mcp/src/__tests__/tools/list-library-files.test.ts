import { describe, expect, it } from 'vitest';
import { registerListLibraryFiles } from '../../tools/list-library-files.ts';
import { connectTool, makeApiConfig, mockApi } from '../helpers/mock-api.ts';

const PATH = '/v1/templates/library';
const FILE = {
  path: 'components/footer.tsx',
  sourceHash: 'a'.repeat(64),
  version: 2,
  updatedAt: '2026-01-02T00:00:00.000Z',
  lastEditedFrom: 'cli',
  usedBy: 3,
};

async function call() {
  const client = await connectTool(registerListLibraryFiles, makeApiConfig());
  const result = await client.callTool({ name: 'list_library_files', arguments: {} });
  return { result, text: (result.content as { text: string }[])[0]?.text ?? '' };
}

describe('list_library_files', () => {
  it('GETs the library and returns every file with a count', async () => {
    const api = mockApi([{ method: 'GET', path: PATH, body: { files: [FILE] } }]);

    const { result, text } = await call();

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({ files: [FILE], count: 1 });
    expect(text).toBe('Found 1 library file.');
    expect(api.calls).toHaveLength(1);
    expect(api.calls[0]?.method).toBe('GET');
    expect(api.calls[0]?.query).toEqual({});
    expect(api.calls[0]?.body).toBeUndefined();
  });

  it('returns an empty library', async () => {
    mockApi([{ method: 'GET', path: PATH, body: { files: [] } }]);

    const { result, text } = await call();

    expect(result.structuredContent).toEqual({ files: [], count: 0 });
    expect(text).toBe('Found 0 library files.');
  });

  it.each([
    [403, { error: "You don't have permission to perform this action" }, 'Permission denied'],
    [404, { error: 'Not found', code: 'NOT_FOUND' }, 'Not found'],
    [429, { error: 'Rate limit exceeded' }, 'Rate limited'],
  ])('passes a %i through as a tool error', async (status, body, expected) => {
    mockApi([{ method: 'GET', path: PATH, status, body }]);

    const { result, text } = await call();

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toBeUndefined();
    expect(text).toContain(expected);
  });

  it('is annotated read-only', async () => {
    const client = await connectTool(registerListLibraryFiles, makeApiConfig());
    const { tools } = await client.listTools();
    expect(tools[0]?.annotations).toEqual({ readOnlyHint: true, idempotentHint: true });
  });
});
