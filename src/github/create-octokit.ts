import { createPrivateKey } from 'node:crypto';

import { createAppAuth } from '@octokit/auth-app';
import { Octokit } from '@octokit/rest';

const appVariables = ['GITHUB_APP_ID', 'GITHUB_APP_PRIVATE_KEY', 'GITHUB_APP_INSTALLATION_ID'];

const isPrivateKey = (value: string): boolean => {
  try {
    // Octokit unescapes the newlines the same way before it signs.
    createPrivateKey(value.replaceAll('\\n', '\n'));

    return true;
  } catch {
    return false;
  }
};

// Octokit has no time limit of its own.
const fetchWithTimeout = (url: string, init: RequestInit): Promise<Response> =>
  globalThis.fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });

const isSafeInstallationId = (id: string): boolean =>
  /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id));

export class GitHubInstallations {
  constructor(
    private readonly octokits: ReadonlyMap<bigint, Octokit>,
    private readonly createFor: (installationId: string) => Octokit
  ) {}

  has(installationId: bigint): boolean {
    return this.octokits.has(installationId);
  }

  /** `null` is the first listed installation, for cases older than the column. */
  for(installationId: bigint | null): Octokit {
    const octokit =
      installationId === null
        ? this.octokits.values().next().value
        : this.octokits.get(installationId);

    if (!octokit) {
      throw new Error(`installation ${installationId} is not listed in GITHUB_APP_INSTALLATION_ID`);
    }

    return octokit;
  }

  /** Ephemeral client for sending an unconfigured notice only; never stored in `octokits`. */
  createUnlisted(installationId: bigint): Octokit {
    const id = String(installationId);

    if (!isSafeInstallationId(id)) {
      throw new Error(`installation ${installationId} is not a valid positive integer`);
    }

    return this.createFor(id);
  }
}

export const createOctokit = (env: NodeJS.ProcessEnv): GitHubInstallations => {
  const {
    GITHUB_APP_ID: appId,
    GITHUB_APP_PRIVATE_KEY: privateKey = '',
    GITHUB_APP_INSTALLATION_ID: installationList = '',
  } = env;
  const missing = appVariables.filter((name) => !env[name]);

  if (missing.length > 0) {
    throw new Error(`Missing ${missing.join(', ')}: the court logs in as a GitHub App`);
  }

  if (!isPrivateKey(privateKey)) {
    throw new Error('GITHUB_APP_PRIVATE_KEY is not a readable private key');
  }

  const installationIds = [...new Set(installationList.split(',').map((id) => id.trim()))];

  if (!installationIds.every(isSafeInstallationId)) {
    throw new Error(
      'GITHUB_APP_INSTALLATION_ID must be one or more comma-separated positive integers'
    );
  }

  const createFor = (installationId: string) =>
    new Octokit({
      authStrategy: createAppAuth,
      request: { fetch: fetchWithTimeout },
      auth: {
        appId,
        privateKey,
        installationId: Number(installationId),
      },
    });

  return new GitHubInstallations(
    new Map(installationIds.map((id) => [BigInt(id), createFor(id)])),
    createFor
  );
};
