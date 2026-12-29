import { jest } from '@jest/globals';
import { Logger } from '@nestjs/common';

import type { VerdictConfig } from '#src/config/verdict-config.dto.js';

// `rm` never runs for real here: a broken guard would delete every clone on the machine.
const rm = jest.fn<() => Promise<void>>().mockResolvedValue(undefined);
const actual = await import('node:fs/promises');
jest.unstable_mockModule('node:fs/promises', () => ({ ...actual, rm }));
const { GitService } = await import('./git.service.js');

describe('GitService remove', () => {
  it('keeps /tmp/merge-verdict itself and warns', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const service = new GitService({} as VerdictConfig);

    // Proves the mock is wired in before the root is passed.
    await service.remove('/tmp/merge-verdict/case-900000001-x');
    expect(rm).toHaveBeenCalledTimes(1);
    rm.mockClear();

    await expect(service.remove('/tmp/merge-verdict')).resolves.toBeUndefined();

    expect(rm).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
