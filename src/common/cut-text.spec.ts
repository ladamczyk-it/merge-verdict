import { cutText } from './cut-text.js';

describe('cutText', () => {
  it('drops the half of an emoji that the cut goes through', () => {
    expect(cutText('ab😀', 3)).toBe('ab');
  });

  it('leaves a text under the length unchanged', () => {
    expect(cutText('ab', 5)).toBe('ab');
  });
});
