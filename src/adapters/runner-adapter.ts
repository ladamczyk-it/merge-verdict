import type { RoleConfig } from '#src/config/verdict-config.dto.js';

export interface RunRequest {
  role: RoleConfig;
  prompt: string;
  schema: object;
  clonePath: string;
}

export interface RunnerAdapter {
  run(request: RunRequest): Promise<unknown>;
}
