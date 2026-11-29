import { Controller, Get, Res } from '@nestjs/common';
import type { Response } from 'express';
import { HealthService } from './health.service';

@Controller('health')
export class HealthController {
  constructor(private readonly health: HealthService) {}

  @Get()
  live() {
    return this.health.liveness();
  }

  @Get('ready')
  async ready(@Res({ passthrough: true }) response: Response) {
    const result = await this.health.readiness();
    // 503 only when the process cannot serve traffic at all (database down). A Redis
    // outage is reported in the body but must not pull machines out of the proxy.
    response.status(result.serving ? 200 : 503);
    return result;
  }
}
