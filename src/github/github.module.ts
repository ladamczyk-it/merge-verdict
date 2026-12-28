import { Module } from '@nestjs/common';

import { createOctokit, GitHubInstallations } from './create-octokit.js';
import { GitHubService } from './github.service.js';

@Module({
  // The environment is read in the factory, because .env is loaded by ConfigModule.forRoot().
  providers: [
    { provide: GitHubInstallations, useFactory: () => createOctokit(process.env) },
    GitHubService,
  ],
  exports: [GitHubService],
})
export class GitHubModule {}
