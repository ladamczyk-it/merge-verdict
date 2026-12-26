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
  const failed = (status: number, ms: number) =>
    `POST /repos/acme/shop/pulls/7/comments - ${status} with id C0DE:1F2A:9B in ${ms}ms`;
  const rewritten = (status: string) =>
    `POST /repos/acme/shop/pulls/7/comments - ${status} with id C0DE:1F2A:9B in #ms`;

  it('writes request lines that differ only in duration identically', () => {
    console.error(failed(403, 0));
    console.error(failed(403, 14));

    const line = rewritten('four-zero-three');
    expect(write.mock.calls).toStrictEqual([[line], [line]]);
  });

  it('keeps request lines that differ in status apart, without digits', () => {
    console.error(failed(403, 4));
    console.error(failed(500, 4));

    expect(write.mock.calls).toStrictEqual([
      [rewritten('four-zero-three')],
      [rewritten('five-zero-zero')],
    ]);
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

    expect(write.mock.calls).toStrictEqual([
      ['GET /repos/acme/shop - four-two-two with id UNKNOWN in #ms'],
    ]);
  });
});
