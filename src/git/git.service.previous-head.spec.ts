import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { RetryableError } from '#src/common/retryable-error.js';
import type { VerdictConfig } from '#src/config/verdict-config.dto.js';

import { cloneFolders, git, gitRemote, removeCloneFolders } from '../../test/helpers/gitRemote.js';
import { GitService } from './git.service.js';

const originalEnv = process.env;
const caseId = 900000021;

let remote: ReturnType<typeof gitRemote>;
let service: GitService;

// /tmp/merge-verdict is shared with a running `npm run dev`, so only this case's folders are removed.
const ownFolder = new RegExp(`^case-${caseId}-`);

// Pushed in this order, so the force push of `headSha` drops the earlier head from the PR ref.
const publish = (baseSha: string, previousHeadSha: string, headSha: string) => {
  remote.push(baseSha, 'refs/heads/main');
  remote.push(previousHeadSha);
  remote.push(headSha);

  return { baseSha, previousHeadSha, headSha };
};

const forcePushed = () => {
  const start = remote.chain(1);

  return publish(remote.chain(1, start), remote.chain(1, start), remote.chain(1, start));
};

// Base and head fork `distance` commits after the earlier head, so their own merge base is proven
// at depth 50 while the earlier head's is not.
const farBehind = (distance: number) => {
  const previous = remote.chain(1, remote.chain(1));
  const fork = remote.chain(distance, previous);

  return publish(remote.chain(1, fork), previous, remote.chain(1, fork));
};

const checkout = (shas: { baseSha: string; headSha: string; previousHeadSha?: string }) =>
  service.checkout({ caseId, repo: 'acme/shop', prNumber: 1, token: 'ghs_specToken123', ...shas });

describe('GitService checkout with an earlier head', () => {
  beforeEach(() => {
    removeCloneFolders(ownFolder);
    remote = gitRemote();
    process.env = { ...originalEnv, PATH: remote.path };
    service = new GitService({} as VerdictConfig);
  });

  afterEach(() => {
    process.env = originalEnv;
    remote.remove();
    removeCloneFolders(ownFolder);
  });

  it('holds the earlier head that a force push dropped from the PR ref', async () => {
    const shas = forcePushed();

    const directory = await checkout(shas);

    expect(git(directory, 'cat-file', '-t', shas.previousHeadSha)).toBe('commit');
  });

  it('can prove the merge base of an earlier head that one deepening does not reach', async () => {
    const shas = farBehind(300);

    const directory = await checkout(shas);

    expect(git(directory, 'merge-base', shas.previousHeadSha, shas.headSha)).toBe(
      shas.previousHeadSha
    );
  });

  it('can prove the merge base of an earlier head with a long history of its own', async () => {
    const start = remote.chain(1);
    const shas = publish(remote.chain(1, start), remote.chain(300, start), remote.chain(1, start));

    const directory = await checkout(shas);

    expect(git(directory, 'merge-base', shas.previousHeadSha, shas.headSha)).toBe(start);
    expect(git(directory, 'merge-base', shas.baseSha, shas.previousHeadSha)).toBe(start);
  });

  // The earlier head had merged the base in, so its history runs down the base side.
  it.each([150, 1500])(
    'keeps the merge base of base and head that lies %i commits down the base',
    async (distance) => {
      const fork = remote.chain(1);
      const base = remote.chain(distance, fork);
      const head = remote.chain(1, fork);
      const shas = publish(base, remote.chain(1, head, base), head);

      const directory = await checkout(shas);

      expect(git(directory, 'merge-base', shas.baseSha, shas.headSha)).toBe(fork);
    }
  );

  it('checks out the new head when the remote does not have the earlier one', async () => {
    const shas = forcePushed();

    const directory = await checkout({ ...shas, previousHeadSha: '1'.repeat(40) });

    expect(git(directory, 'rev-parse', 'HEAD')).toBe(shas.headSha);
  });

  it('checks out the new head when the earlier one shares no history with it', async () => {
    const start = remote.chain(1);
    const shas = publish(remote.chain(1, start), remote.chain(1), remote.chain(1, start));

    const directory = await checkout(shas);

    expect(git(directory, 'rev-parse', 'HEAD')).toBe(shas.headSha);
  });

  it('is retryable and leaves no folder when the fetch of the earlier head fails', async () => {
    const shas = forcePushed();
    // The shim fails a command by one of its arguments, so only that fetch fails.
    writeFileSync(
      join(remote.root, `fail-${shas.previousHeadSha}`),
      'fatal: unable to access: Could not resolve host: github.com'
    );

    const error = await checkout(shas).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(RetryableError);
    expect((error as Error).message).toContain('git fetch failed:');
    expect((error as Error).message).toContain('Could not resolve host');
    expect(cloneFolders(ownFolder)).toStrictEqual([]);
  });

  it('is retryable when a deepening for the earlier head fails', async () => {
    const shas = farBehind(60);
    writeFileSync(join(remote.root, 'fail---depth=250'), 'fatal: Could not resolve host');

    const error = await checkout(shas).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(RetryableError);
    expect((error as Error).message).toContain('Could not resolve host');
    expect(cloneFolders(ownFolder)).toStrictEqual([]);
  });

  it('checks out the new head when no deepening proves the earlier merge base', async () => {
    // Past the 6250 commits that all the fetches reach together.
    const shas = farBehind(6500);

    const directory = await checkout(shas);

    expect(git(directory, 'rev-parse', 'HEAD')).toBe(shas.headSha);
  });

  it.each(['--upload-pack=x', 'a'.repeat(39), 'a'.repeat(41), 'A'.repeat(40)])(
    'refuses the earlier head %s before git starts',
    async (previousHeadSha) => {
      const shas = forcePushed();

      await expect(checkout({ ...shas, previousHeadSha })).rejects.toThrow(
        'previousHeadSha must be 40 lowercase hex characters'
      );

      expect(remote.calls()).toStrictEqual([]);
    }
  );

  it('has the token in the environment of the fetch calls only', async () => {
    await checkout(farBehind(60));

    const calls = remote.calls();
    const withToken = calls.filter(({ env }) => env.GIT_CONFIG_VALUE_0 !== undefined);
    expect(withToken).toStrictEqual(calls.filter(({ args }) => args.includes('fetch')));
    // Base and head, the earlier head, and one deepening for it.
    expect(withToken).toHaveLength(3);
    expect(calls.length).toBeGreaterThan(withToken.length);
  });

  it('fetches no third commit without an earlier head', async () => {
    const { baseSha, headSha } = forcePushed();

    await checkout({ baseSha, headSha });

    const fetched = remote
      .calls()
      .filter(({ args }) => args.includes('fetch'))
      .map(({ args }) => args.slice(args.indexOf('https://github.com/acme/shop.git') + 1));
    expect(fetched).toStrictEqual([[baseSha, 'refs/pull/1/head']]);
  });

  it('keeps the merge drivers the PR names out of the clone', async () => {
    const start = remote.commit({ 'a.txt': 'one\n' });
    const head = remote.commit({ '.gitattributes': '*.txt merge=union\n' }, start);
    remote.push(start, 'refs/heads/main');
    remote.push(head);

    const directory = await checkout({ baseSha: start, headSha: head });

    expect(git(directory, 'check-attr', 'merge', 'a.txt')).toBe('a.txt: merge: unspecified');
  });
});
