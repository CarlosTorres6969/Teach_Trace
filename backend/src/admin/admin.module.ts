import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { User } from '../entities/user.entity';
import { AdminBootstrapService } from './admin-bootstrap.service';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { AiEngineModule } from '../ai-engine/ai-engine.module';
import { PilotReportsController } from './pilot-reports.controller';
import { PilotReportsService } from './pilot-reports.service';

@Module({
  imports: [AuthModule, ConfigModule, AiEngineModule, TypeOrmModule.forFeature([User])],
  controllers: [AdminController, PilotReportsController],
  providers: [AdminService, AdminBootstrapService, PilotReportsService],
})
export class AdminModule {}
