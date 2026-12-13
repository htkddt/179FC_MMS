import { Controller, Get, Res } from '@nestjs/common';
import { Response } from 'express';
import { AppService } from './app.service';
import { Public } from './auth/access-policy';

@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  @Get('health')
  @Public()
  getHealth() {
    return this.appService.getHealth();
  }

  @Get('health/ready')
  @Public()
  async getReadiness(@Res({ passthrough: true }) response: Response) {
    const readiness = await this.appService.getReadiness();
    response.status(readiness.status === 'ok' ? 200 : 503);
    return readiness;
  }
}
