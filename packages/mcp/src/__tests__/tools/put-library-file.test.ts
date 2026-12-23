import { describe, expect, it } from 'vitest';
import { registerPutLibraryFile } from '../../tools/put-library-file.ts';
import { connectTool, makeApiConfig, mockApi } from '../helpers/mock-api.ts';

const PATH = '/v1/templates/library/file';
const HASH = 'a'.repeat(64);
const NEW_HASH = 'b'.repeat(64);
const ARGS = {
  path: 'components/footer.tsx',
  source: 'export const Footer = () => null;\n',
  ifMatch: HASH,
};
const WRITTEN = {
  path: ARGS.path,
  sourceHash: NEW_HASH,
  version: 3,
  created: false,
  unchanged: false,
};

async function call(args: Record<string, unknown> = ARGS, writeEnabled = true) {
  const client = await connectTool(registerPutLibraryFile, makeApiConfig({ writeEnabled }));
  const result = await client.callTool({ name: 'put_library_file', arguments: args });
  return { result, text: (result.content as { text: string }[])[0]?.text ?? '' };
}

describe('put_library_file', () => {
  it('PUTs path, source and ifMatch, and nothing else', async () => {
    const api = mockApi([{ method: 'PUT', path: PATH, body: WRITTEN }]);

    const { result, text } = await call();

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual(WRITTEN);
    expect(text).toContain(`Updated ${ARGS.path} to version 3`);
    expect(text).toContain(NEW_HASH);
    expect(api.calls).toHaveLength(1);
    expect(api.calls[0]?.method).toBe('PUT');
    expect(api.calls[0]?.query).toEqual({});
    // The route's body schema is strict and `client` accepts only "cli".
    expect(api.calls[0]?.body).toEqual(ARGS);
  });

  it('sends ifMatch "empty" to create, and says it created the file', async () => {
    const api = mockApi([
      { method: 'PUT', path: PATH, body: { ...WRITTEN, version: 1, created: true } },
    ]);

    const { text } = await call({ ...ARGS, ifMatch: 'empty' });

    expect(api.calls[0]?.body).toEqual({ ...ARGS, ifMatch: 'empty' });
    expect(text).toContain(`Created ${ARGS.path} (version 1)`);
  });

  it('says when the stored source was already this', async () => {
    mockApi([
      { method: 'PUT', path: PATH, body: { ...WRITTEN, sourceHash: HASH, unchanged: true } },
    ]);

    const { result, text } = await call();

    expect(result.isError).toBeFalsy();
    expect(text).toContain('No change');
    expect(text).toContain('already holds this source');
  });

  it.each([
    [
      'the file changed',
      {
        error: 'conflict',
        message: 'the library file changed since ifMatch: read it again and retry',
        current: { sourceHash: NEW_HASH, version: 3 },
      },
      ARGS,
    ],
    [
      'the file does not exist',
      {
        error: 'conflict',
        message: 'the library file doesn\'t exist; send ifMatch "empty" to create it',
        current: null,
      },
      ARGS,
    ],
    [
      '"empty" met an existing file',
      {
        error: 'conflict',
        message: 'the library file changed since ifMatch: read it again and retry',
        current: { sourceHash: NEW_HASH, version: 3 },
      },
      { ...ARGS, ifMatch: 'empty' },
    ],
  ])('on a 409 (%s) says to read, reapply and send the new hash', async (_name, body, args) => {
    mockApi([{ method: 'PUT', path: PATH, status: 409, body }]);

    const { result, text } = await call(args);

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toBeUndefined();
    expect(text).toContain(body.message);
    expect(text).toContain('This call wrote nothing');
    expect(text).toContain('get_library_file');
    expect(text).toContain('reapply your edit');
    expect(text).toContain('sourceHash as ifMatch');
    expect(text).toContain('send ifMatch "empty" to create it');
    expect(text).not.toMatch(/(without|omit|leave out|drop|remove) (the )?ifMatch|--force/i);
    // Not the current hash from the body: the agent has to read the file, not just resend.
    expect(text).not.toContain(NEW_HASH);
  });

  it.each([
    [403, { error: "You don't have permission to perform this action" }, ['Permission denied']],
    [404, { error: 'Not found', code: 'NOT_FOUND' }, ['Not found']],
    [
      422,
      { error: 'invalid_path', message: 'a.js must end in .ts or .tsx (not .d.ts)' },
      ['invalid_path', 'must end in .ts or .tsx'],
    ],
    [
      422,
      {
        error: 'path_case_collision',
        message: 'components/footer.tsx already exists; paths may not differ only in case',
        existingPath: 'components/footer.tsx',
      },
      ['path_case_collision', 'components/footer.tsx already exists'],
    ],
    [
      422,
      { error: 'library_full', reason: 'files', message: 'the library is at its file limit' },
      ['library_full', 'file limit'],
    ],
    [
      422,
      { error: 'library_full', reason: 'bytes', message: 'the library is at its size limit' },
      ['library_full', 'size limit'],
    ],
    [
      422,
      { error: 'invalid_request', message: 'source: at most 512000 characters' },
      ['invalid_request', 'at most 512000 characters'],
    ],
    [429, { error: 'Rate limit exceeded' }, ['Rate limited']],
  ])(
    'passes a %i through as a tool error, with no conflict advice: %o',
    async (status, body, expected) => {
      mockApi([{ method: 'PUT', path: PATH, status, body }]);

      const { result, text } = await call();

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toBeUndefined();
      for (const part of expected) {
        expect(text).toContain(part);
      }
      expect(text).not.toContain('get_library_file');
      expect(text.includes('cannot delete')).toBe(body.error === 'library_full');
    }
  );

  it.each([
    ['files', 'the library is at its file limit', 'change an existing file'],
    ['bytes', 'the library is at its size limit', 'shorten a file'],
  ])('on a full library (%s) gives advice that can work', async (reason, message, advice) => {
    mockApi([
      { method: 'PUT', path: PATH, status: 422, body: { error: 'library_full', reason, message } },
    ]);

    const { text } = await call();

    expect(text).toContain('This tool cannot delete files');
    expect(text).toContain(advice);
    expect(text).toContain('tell the user');
  });

  it.each([
    ['no ifMatch', { path: ARGS.path, source: ARGS.source }],
    ['an ifMatch that is not a hash or "empty"', { ...ARGS, ifMatch: 'abc' }],
    ['an upper-case hash', { ...ARGS, ifMatch: HASH.toUpperCase() }],
    ['no source', { path: ARGS.path, ifMatch: HASH }],
    ['an empty path', { ...ARGS, path: '' }],
  ])('rejects %s before any request', async (_name, args) => {
    const api = mockApi([]);

    const { result } = await call(args);

    expect(result.isError).toBe(true);
    expect(api.calls).toHaveLength(0);
  });

  it('declares ifMatch required in its input schema', async () => {
    const client = await connectTool(registerPutLibraryFile, makeApiConfig());
    const { tools } = await client.listTools();
    expect(tools[0]?.inputSchema.required).toEqual(
      expect.arrayContaining(['path', 'source', 'ifMatch'])
    );
    expect(tools[0]?.annotations).toEqual({ readOnlyHint: false, destructiveHint: false });
  });

  it('says in its description what the write leaves alone', async () => {
    const client = await connectTool(registerPutLibraryFile, makeApiConfig());
    const { tools } = await client.listTools();
    expect(tools[0]?.description).toContain('does not recompile or republish');
    expect(tools[0]?.description).toContain('stay keepable and undoable');
  });

  it('refuses when writes are disabled and sends no request', async () => {
    const api = mockApi([]);

    const { result, text } = await call(ARGS, false);

    expect(result.isError).toBe(true);
    expect(text).toContain('WRAPS_WRITE_ENABLED=true');
    expect(api.calls).toHaveLength(0);
  });
});
