import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { UserRole } from '../entities/user.entity';
import { PilotReportQueryDto } from './pilot-report.dto';
import { PilotReportsService } from './pilot-reports.service';

@Controller('admin/reports')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
export class PilotReportsController {
  constructor(private readonly reports: PilotReportsService) {}

  @Get('pilot')
  getReport(@Query() input: PilotReportQueryDto) {
    return this.reports.getReport(input);
  }
}
