import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { VerdictConfig } from '#src/config/verdict-config.dto.js';

import { git, gitRemote, removeCloneFolders } from '../../test/helpers/gitRemote.js';
import { GitService } from './git.service.js';

const originalEnv = process.env;
const caseId = 900000022;

let remote: ReturnType<typeof gitRemote>;

// /tmp/merge-verdict is shared with a running `npm run dev`, so only this case's folders are removed.
const ownFolder = new RegExp(`^case-${caseId}-`);

const serviceWith = (diff: Partial<VerdictConfig['diff']> = {}): GitService =>
  new GitService({
    diff: {
      ignore_globs: ['**/dist/**'],
      max_diff_bytes: 120_000,
      context_lines: 3,
      ...diff,
    },
  } as VerdictConfig);

/** Pushed in this order, so a force push of `headSha` drops the earlier head from the PR ref. */
const clonePullRequest = async (baseSha: string, previousHeadSha: string, headSha: string) => {
  remote.push(baseSha, 'refs/heads/main');
  remote.push(previousHeadSha);
  remote.push(headSha);

  return serviceWith().checkout({
    caseId,
    repo: 'acme/shop',
    prNumber: 1,
    token: 'ghs_specToken123',
    baseSha,
    headSha,
    previousHeadSha,
  });
};

/** Merges `theirs` into `ours`. A conflict is solved with `resolution`, written over `src/a.ts`. */
const merge = (ours: string, theirs: string, resolution?: string): string => {
  const work = join(remote.root, 'work');
  git(work, 'checkout', '--quiet', '--detach', ours);
  try {
    git(work, 'merge', '--quiet', '--no-ff', '--no-edit', theirs);
  } catch (error) {
    if (resolution === undefined) {
      throw error;
    }

    writeFileSync(join(work, 'src/a.ts'), resolution);
    git(work, 'commit', '--quiet', '--all', '--no-edit');
  }

  return git(work, 'rev-parse', 'HEAD');
};

/** Ten lines, so that a change of the first and one of the last do not conflict. */
const file = (first: string, last: string): string =>
  `${[first, 2, 3, 4, 5, 6, 7, 8, 9, last].join('\n')}\n`;

const followUp = async (
  baseSha: string,
  previousHeadSha: string,
  headSha: string,
  config: Partial<VerdictConfig['diff']> = {}
) => {
  const directory = await clonePullRequest(baseSha, previousHeadSha, headSha);

  return serviceWith(config).diffFollowUp(directory, baseSha, headSha, previousHeadSha);
};

beforeEach(() => {
  removeCloneFolders(ownFolder);
  remote = gitRemote();
  process.env = { ...originalEnv, PATH: remote.path };
});

afterEach(() => {
  process.env = originalEnv;
  remote.remove();
  removeCloneFolders(ownFolder);
});

describe('GitService diffFollowUp', () => {
  it('holds the change made since the earlier head and not the earlier one', async () => {
    const baseSha = remote.commit({ 'src/a.ts': 'a\n' });
    const previous = remote.commit({ 'src/first.ts': 'first change\n' }, baseSha);
    const headSha = remote.commit({ 'src/second.ts': 'second change\n' }, previous);

    const { text, isIncremental } = await followUp(baseSha, previous, headSha);

    expect(text).toContain('+second change');
    expect(text).not.toContain('first change');
    expect(isIncremental).toBe(true);
  });

  it('holds only the own change after a merge from the base branch that touched the same file', async () => {
    const start = remote.commit({ 'src/a.ts': file('one', 'ten') });
    const previous = remote.commit({ 'src/first.ts': 'first change\n' }, start);
    const baseSha = remote.commit({ 'src/a.ts': file('one from base', 'ten') }, start);
    const headSha = remote.commit(
      { 'src/a.ts': file('one from base', 'ten from pr') },
      merge(previous, baseSha)
    );

    const { text, isIncremental } = await followUp(baseSha, previous, headSha);

    expect(text).toContain('+ten from pr');
    expect(text).not.toContain('+one from base');
    expect(text).not.toContain('first change');
    expect(isIncremental).toBe(true);
  });

  it('holds nothing after a merge from the base branch and nothing else', async () => {
    const start = remote.commit({ 'src/a.ts': 'a\n' });
    const previous = remote.commit({ 'src/first.ts': 'first change\n' }, start);
    const baseSha = remote.commit({ 'src/base.ts': 'from the base\n' }, start);
    const headSha = merge(previous, baseSha);

    const { text, isIncremental } = await followUp(baseSha, previous, headSha);

    expect(text).toBe('');
    expect(isIncremental).toBe(true);
  });

  it('does not show a base commit that was never merged into the PR as a deletion', async () => {
    const start = remote.commit({ 'src/a.ts': 'a\n' });
    const previous = remote.commit({ 'src/first.ts': 'first change\n' }, start);
    const headSha = remote.commit({ 'src/second.ts': 'second change\n' }, previous);
    const baseSha = remote.commit({ 'src/base.ts': 'from the base\n' }, start);

    const { text, isIncremental } = await followUp(baseSha, previous, headSha);

    expect(text).toContain('+second change');
    expect(text).not.toContain('from the base');
    expect(isIncremental).toBe(true);
  });

  it('does not show a base commit made after the last merge from the base branch', async () => {
    const start = remote.commit({ 'src/a.ts': 'a\n' });
    const previous = remote.commit({ 'src/first.ts': 'first change\n' }, start);
    const merged = remote.commit({ 'src/base.ts': 'merged from the base\n' }, start);
    const headSha = merge(previous, merged);
    const baseSha = remote.commit({ 'src/later.ts': 'never merged\n' }, merged);

    const { text, isIncremental } = await followUp(baseSha, previous, headSha);

    expect(text).toBe('');
    expect(isIncremental).toBe(true);
  });

  it('runs no merge-tree when nothing was merged in', async () => {
    const baseSha = remote.commit({ 'src/a.ts': 'a\n' });
    const previous = remote.commit({ 'src/first.ts': 'first change\n' }, baseSha);
    const headSha = remote.commit({ 'src/second.ts': 'second change\n' }, previous);
    const directory = await clonePullRequest(baseSha, previous, headSha);
    // The shim fails a command by one of its arguments.
    writeFileSync(join(remote.root, 'fail-merge-tree'), 'fatal: broken');

    const { isIncremental } = await serviceWith().diffFollowUp(
      directory,
      baseSha,
      headSha,
      previous
    );

    expect(isIncremental).toBe(true);
  });

  it('gives the whole diff after a rebase', async () => {
    const start = remote.commit({ 'src/a.ts': 'a\n' });
    const previous = remote.commit({ 'src/first.ts': 'first change\n' }, start);
    const baseSha = remote.commit({ 'src/base.ts': 'from the base\n' }, start);
    const rebased = remote.commit({ 'src/first.ts': 'first change\n' }, baseSha);
    const headSha = remote.commit({ 'src/second.ts': 'second change\n' }, rebased);
    const directory = await clonePullRequest(baseSha, previous, headSha);

    const { text, isIncremental } = await serviceWith().diffFollowUp(
      directory,
      baseSha,
      headSha,
      previous
    );

    expect(text).toBe((await serviceWith().diff(directory, baseSha, headSha)).text);
    expect(isIncremental).toBe(false);
  });

  it('gives the whole diff when the clone does not have the earlier head', async () => {
    const baseSha = remote.commit({ 'src/a.ts': 'a\n' });
    const headSha = remote.commit({ 'src/first.ts': 'first change\n' }, baseSha);
    remote.push(baseSha, 'refs/heads/main');
    const directory = await clonePullRequest(baseSha, headSha, headSha);

    const { text, isIncremental } = await serviceWith().diffFollowUp(
      directory,
      baseSha,
      headSha,
      '1'.repeat(40)
    );

    expect(text).toContain('+first change');
    expect(text).toBe((await serviceWith().diff(directory, baseSha, headSha)).text);
    expect(isIncremental).toBe(false);
  });

  it('gives the whole diff when the merge from the base branch had a conflict', async () => {
    const start = remote.commit({ 'src/a.ts': 'start\n' });
    const previous = remote.commit({ 'src/a.ts': 'from the pr\n' }, start);
    const baseSha = remote.commit({ 'src/a.ts': 'from the base\n' }, start);
    const headSha = merge(previous, baseSha, 'solved\n');

    const directory = await clonePullRequest(baseSha, previous, headSha);

    const { text, isIncremental } = await serviceWith().diffFollowUp(
      directory,
      baseSha,
      headSha,
      previous
    );

    expect(text).toBe((await serviceWith().diff(directory, baseSha, headSha)).text);
    expect(text).toContain('-from the base\n+solved\n');
    expect(isIncremental).toBe(false);
  });

  it('stays incremental although the PR marks every file merge=binary', async () => {
    const start = remote.commit({ 'src/a.ts': file('one', 'ten') });
    // Both sides of merge-tree change `src/a.ts`, so git has to merge its content.
    const previous = remote.commit(
      { '.gitattributes': '* merge=binary\n', 'src/a.ts': file('one', 'ten from pr') },
      start
    );
    const own = remote.commit({ 'src/own.ts': 'own\n' }, previous);
    const baseSha = remote.commit({ 'src/a.ts': file('one from base', 'ten') }, start);

    // GitHub's own merge does not read the attribute, so the merge commit here must not either.
    writeFileSync(join(remote.root, 'work/.git/info/attributes'), '* !merge\n');
    const headSha = merge(own, baseSha);

    const { isIncremental } = await followUp(baseSha, previous, headSha);

    expect(isIncremental).toBe(true);
  });

  it('gives the lines of a file that only the earlier commits changed', async () => {
    const baseSha = remote.commit({ 'src/a.ts': 'a\n' });
    const previous = remote.commit({ 'src/first.ts': 'first change\n' }, baseSha);
    const headSha = remote.commit({ 'src/second.ts': 'second change\n' }, previous);

    const { files } = await followUp(baseSha, previous, headSha);

    expect(files.get('src/first.ts')).toStrictEqual([{ startLine: 1, endLine: 1 }]);
  });

  it('counts an ignored file changed since the earlier head as ignored', async () => {
    const baseSha = remote.commit({ 'src/a.ts': 'a\n' });
    const previous = remote.commit({ 'dist/first.js': 'first\n' }, baseSha);
    const headSha = remote.commit({ 'dist/second.js': 'second\n' }, previous);

    const { text, facts } = await followUp(baseSha, previous, headSha);

    expect(text).toBe('');
    expect(facts.coverage.ignored).toBe(1);
  });

  it('counts a file changed since that is over the size limit as too_large', async () => {
    const baseSha = remote.commit({ 'src/a.ts': 'a\n' });
    const previous = remote.commit({ 'src/first.ts': `${'y'.repeat(2000)}\n` }, baseSha);
    const headSha = remote.commit({ 'src/second.ts': `${'z'.repeat(2000)}\n` }, previous);

    const { facts } = await followUp(baseSha, previous, headSha, { max_diff_bytes: 500 });

    expect(facts.coverage.too_large).toBe(1);
  });
});

describe('GitService diffFollowUp fallbacks and failures', () => {
  // Cut below what the clone holds, as a later shallow fetch could leave it.
  const cutHistoryAt = (directory: string, sha: string): void =>
    writeFileSync(join(directory, '.git/shallow'), `${sha}\n`);

  it('gives the whole diff when the merge base of base and head is not proven', async () => {
    const start = remote.commit({ 'src/a.ts': 'a\n' });
    const previous = remote.commit({ 'src/first.ts': 'first change\n' }, start);
    const side = remote.commit({ 'src/side.ts': 'from a side branch\n' }, start);
    const baseSha = remote.commit({ 'src/base.ts': 'from the base\n' }, start);
    const headSha = merge(previous, side);
    const directory = await clonePullRequest(baseSha, previous, headSha);
    cutHistoryAt(directory, side);

    const { isIncremental } = await serviceWith().diffFollowUp(
      directory,
      baseSha,
      headSha,
      previous
    );

    expect(isIncremental).toBe(false);
  });

  it('gives the whole diff when the merge base of base and earlier head is not proven', async () => {
    const fork = remote.commit({ 'src/a.ts': 'a\n' });
    const previous = remote.commit({ 'src/first.ts': 'first change\n' }, fork);
    const middle = remote.commit({ 'src/base.ts': 'from the base\n' }, fork);
    const baseSha = remote.commit({ 'src/base-two.ts': 'more\n' }, middle);
    const headSha = merge(previous, baseSha);
    const directory = await clonePullRequest(baseSha, previous, headSha);
    cutHistoryAt(directory, middle);

    const { isIncremental } = await serviceWith().diffFollowUp(
      directory,
      baseSha,
      headSha,
      previous
    );

    expect(isIncremental).toBe(false);
  });

  it('rejects when merge-tree fails for another reason than a conflict', async () => {
    const start = remote.commit({ 'src/a.ts': 'a\n' });
    const previous = remote.commit({ 'src/first.ts': 'first change\n' }, start);
    const baseSha = remote.commit({ 'src/base.ts': 'from the base\n' }, start);
    const headSha = merge(previous, baseSha);
    const directory = await clonePullRequest(baseSha, previous, headSha);
    // The shim fails a command by one of its arguments.
    writeFileSync(join(remote.root, 'fail-merge-tree'), 'fatal: broken');

    await expect(serviceWith().diffFollowUp(directory, baseSha, headSha, previous)).rejects.toThrow(
      'git merge-tree failed:'
    );
  });

  it('gives the whole diff when the base shares no history with the earlier head', async () => {
    const baseSha = remote.commit({ 'src/a.ts': 'a\n' });
    const own = remote.commit({ 'src/first.ts': 'first change\n' }, baseSha);
    const previous = remote.chain(1);
    const headSha = remote.chain(1, own, previous);

    const { isIncremental } = await followUp(baseSha, previous, headSha);

    expect(isIncremental).toBe(false);
  });

  it('refuses a malformed earlier head before git runs', async () => {
    await expect(
      serviceWith().diffFollowUp(remote.root, '1'.repeat(40), '2'.repeat(40), '--batch')
    ).rejects.toThrow('previousHeadSha must be 40 lowercase hex characters');

    expect(remote.calls()).toStrictEqual([]);
  });
});
