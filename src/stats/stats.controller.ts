import { Controller, Get, Header, Query, UseGuards } from '@nestjs/common';

import { LocalHostGuard } from '#src/cases/local-host.guard.js';

import { renderFeedbackReport } from './stats-report.js';
import { FeedbackStatsQuery } from './stats.dto.js';
import { StatsService, type FeedbackStatsResponse } from './stats.service.js';

@Controller('stats')
@UseGuards(LocalHostGuard)
export class StatsController {
  constructor(private readonly stats: StatsService) {}

  @Get('feedback')
  feedback(@Query() query: FeedbackStatsQuery): Promise<FeedbackStatsResponse> {
    return this.stats.getFeedbackStats(query);
  }

  @Get('feedback/report')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'")
  async report(@Query() query: FeedbackStatsQuery): Promise<string> {
    const data = await this.stats.getFeedbackStats(query);

    return renderFeedbackReport(data);
  }
}
