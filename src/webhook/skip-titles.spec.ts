import { isSkippedTitle } from './skip-titles.js';

const rules = { '*': ['^chore\\(deps\\)'], 'Acme/Shop': ['sync with cli-template'] };

describe('isSkippedTitle', () => {
  it.each([
    ['acme/other', 'chore(deps): bump yaml', true],
    ['acme/shop', 'chore(deps): bump yaml', true],
    ['acme/shop', 'chore: sync with cli-template@00c3193', true],
    ['acme/other', 'chore: sync with cli-template@00c3193', false],
    ['acme/shop', 'chore: Sync with cli-template', false],
    ['acme/shop', 'Add a cart', false],
  ])('%s "%s" is %s', (repo, title, skipped) => {
    expect(isSkippedTitle(rules, repo, title)).toBe(skipped);
  });

  it('skips nothing without rules', () => {
    expect(isSkippedTitle(undefined, 'acme/shop', 'Add a cart')).toBe(false);
  });
});
