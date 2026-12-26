import { jest } from '@jest/globals';
import { Octokit } from '@octokit/rest';

// Taken before the helper loads: only setupFiles can have replaced it by now.
const wired = console.error;
const { stderr } = await import('./stableStderr.js');

let write: jest.SpiedFunction<typeof stderr.write>;

beforeEach(() => {
  write = jest.spyOn(stderr, 'write').mockImplementation(() => undefined);
});

afterEach(() => {
  write.mockRestore();
});

describe('console.error under Jest', () => {
  it('writes request lines that differ only in status and duration identically', () => {
    console.error('POST /repos/acme/shop/pulls/7/comments - 422 with id C0DE:1F2A:9B in 0ms');
    console.error('POST /repos/acme/shop/pulls/7/comments - 403 with id C0DE:1F2A:9B in 14ms');

    const line = 'POST /repos/acme/shop/pulls/7/comments - # with id C0DE:1F2A:9B in #ms';
    expect(write.mock.calls).toStrictEqual([[line], [line]]);
  });

  const line = 'GET /repos/acme/shop - 403 with id UNKNOWN in 4ms';

  it.each([
    { name: 'text before the line', args: [`Error: ${line}`] },
    { name: 'text after the line', args: [`${line} again`] },
    { name: 'a second line', args: [`${line}\nat request`] },
    { name: 'the line with more arguments', args: [line, { attempt: 2 }] },
    { name: 'an error and its context', args: [new Error(line), 'while posting', 3] },
    { name: 'no arguments', args: [] },
  ])('passes $name through unchanged', ({ args }) => {
    console.error(...args);

    expect(write.mock.calls).toStrictEqual([args]);
  });
});

describe('a failed Octokit request', () => {
  it('goes to a console.error the setup file replaced', () => {
    expect(console.error).toBe(wired);
  });

  it('writes the rewritten line', async () => {
    const octokit = new Octokit({
      request: { fetch: () => Promise.resolve(new Response('{}', { status: 422 })) },
    });

    await expect(octokit.request('GET /repos/acme/shop')).rejects.toMatchObject({ status: 422 });

    expect(write.mock.calls).toStrictEqual([['GET /repos/acme/shop - # with id UNKNOWN in #ms']]);
  });
});
