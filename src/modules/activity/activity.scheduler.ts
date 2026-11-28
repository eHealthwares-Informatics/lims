import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { ActivityService } from './activity.service';

/**
 * Runs the LIS demo-activity generator once a day at 06:30 server time.
 * The generator is idempotent per calendar day.
 */
@Injectable()
export class ActivityScheduler {
  private readonly logger = new Logger(ActivityScheduler.name);

  constructor(private readonly activity: ActivityService) {}

  @Cron('30 6 * * *')
  async runDaily(): Promise<void> {
    try {
      const result = await this.activity.run();
      if (result.error) {
        this.logger.warn(`LIS daily activity finished with an error: ${result.error}`);
      }
    } catch (error) {
      this.logger.warn(`LIS daily activity pass failed: ${error}`);
    }
  }
}
