import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  Res,
  UseGuards,
  UseInterceptors,
  UploadedFile,
} from '@nestjs/common';
import { Response } from 'express';
import { CreateActivityDto, UpdateActivityDueDateDto, UpdateActivityTitleDto, UpdateLearningOutcomesDto, PrepareTeacherContextUploadDto, SaveTeacherContextDto } from '../activities/activities.dto';
import { FileInterceptor } from '@nestjs/platform-express';
import { TeacherContextService } from '../activities/teacher-context.service';
import type { UploadedAcademicFile } from '../submissions/submissions.service';
import { CurrentUser } from '../auth/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { CreateClassDto, EnrollStudentDto, EnrollStudentsDto, UpdateClassCompetenciesDto } from '../classes/classes.dto';
import { User, UserRole } from '../entities/user.entity';
import { SubmissionStatus } from '../entities/submission.entity';
import { AssociateRubricDto, CreateRubricDto } from '../rubrics/rubrics.dto';
import { SubmissionsService } from '../submissions/submissions.service';
import { ConfirmValuationDto } from './confirm-valuation.dto';
import { UpdatePublishedGradeDto } from './update-published-grade.dto';
import { UpdateFeedbackDto } from './update-feedback.dto';
import { TeacherService } from './teacher.service';
import { TeacherValuationsService } from './teacher-valuations.service';

@Controller('teacher')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.TEACHER)
export class TeacherController {
  constructor(
    private readonly teacherService: TeacherService,
    private readonly submissionsService: SubmissionsService,
    private readonly teacherValuationsService: TeacherValuationsService,
    private readonly teacherContext: TeacherContextService,
  ) {}

  @Get('classes')
  listClasses(@CurrentUser() user: User) {
    return this.teacherService.listClasses(user.id);
  }

  @Post('classes')
  createClass(@CurrentUser() user: User, @Body() input: CreateClassDto) {
    return this.teacherService.createClass(user, input);
  }

  @Get('classes/:classId/enrollments')
  listEnrollments(
    @CurrentUser() user: User,
    @Param('classId', ParseIntPipe) classId: number,
  ) {
    return this.teacherService.listEnrollments(user.id, classId);
  }

  @Put('classes/:classId/competencies')
  updateClassCompetencies(@CurrentUser() user: User, @Param('classId', ParseIntPipe) classId: number, @Body() input: UpdateClassCompetenciesDto) {
    return this.teacherService.updateClassCompetencies(user.id, classId, input.competencies);
  }

  @Post('classes/:classId/enrollments')
  enrollStudent(
    @CurrentUser() user: User,
    @Param('classId', ParseIntPipe) classId: number,
    @Body() input: EnrollStudentDto,
  ) {
    return this.teacherService.enrollStudent(user.id, classId, input.email, input.name);
  }

  @Post('classes/:classId/enrollments/bulk')
  enrollStudents(
    @CurrentUser() user: User,
    @Param('classId', ParseIntPipe) classId: number,
    @Body() input: EnrollStudentsDto,
  ) {
    return this.teacherService.enrollStudents(user.id, classId, input.students);
  }

  @Delete('classes/:classId/enrollments/:studentId')
  removeStudent(
    @CurrentUser() user: User,
    @Param('classId', ParseIntPipe) classId: number,
    @Param('studentId', ParseIntPipe) studentId: number,
  ) {
    return this.teacherService.removeStudent(user.id, classId, studentId);
  }

  @Get('activities')
  listActivities(@CurrentUser() user: User) {
    return this.teacherService.listActivities(user.id);
  }

  @Get('activities/archived')
  listArchivedActivities(@CurrentUser() user: User) {
    return this.teacherService.listArchivedActivities(user.id);
  }

  @Post('activities')
  createActivity(@CurrentUser() user: User, @Body() input: CreateActivityDto) {
    return this.teacherService.createActivity(user, input);
  }

  @Put('activities/:activityId/title')
  updateTitle(
    @CurrentUser() user: User,
    @Param('activityId', ParseIntPipe) activityId: number,
    @Body() input: UpdateActivityTitleDto,
  ) {
    return this.teacherService.updateTitle(user.id, activityId, input);
  }

  @Get('activities/:activityId/teacher-context')
  getTeacherContext(@CurrentUser() user: User, @Param('activityId', ParseIntPipe) activityId: number) {
    return this.teacherContext.get(user.id, activityId);
  }

  @Post('activities/:activityId/teacher-context/upload')
  prepareTeacherContext(@CurrentUser() user: User, @Param('activityId', ParseIntPipe) activityId: number, @Body() input: PrepareTeacherContextUploadDto) {
    return this.teacherContext.prepareUpload(user.id, activityId, input);
  }

  @Put('activities/:activityId/teacher-context')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 + 1 } }))
  saveTeacherContext(@CurrentUser() user: User, @Param('activityId', ParseIntPipe) activityId: number, @Body() input: SaveTeacherContextDto, @UploadedFile() file?: UploadedAcademicFile) {
    return this.teacherContext.save(user.id, activityId, input, file);
  }

  @Delete('activities/:activityId/teacher-context')
  removeTeacherContext(@CurrentUser() user: User, @Param('activityId', ParseIntPipe) activityId: number) {
    return this.teacherContext.remove(user.id, activityId);
  }

  @Get('activities/:activityId/teacher-context/download')
  downloadTeacherContext(@CurrentUser() user: User, @Param('activityId', ParseIntPipe) activityId: number) {
    return this.teacherContext.download(user.id, activityId);
  }

  @Get('activities/:activityId/teacher-context/file')
  async teacherContextFile(@CurrentUser() user: User, @Param('activityId', ParseIntPipe) activityId: number, @Res() response: Response) {
    const file = await this.teacherContext.readFile(user.id, activityId);
    response.setHeader('Content-Type', file.mimeType);
    response.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`);
    response.send(file.content);
  }

  @Put('activities/:activityId/due-date')
  updateDueDate(
    @CurrentUser() user: User,
    @Param('activityId', ParseIntPipe) activityId: number,
    @Body() input: UpdateActivityDueDateDto,
  ) {
    return this.teacherService.updateDueDate(user.id, activityId, input);
  }

  @Put('activities/:activityId/learning-outcomes')
  updateLearningOutcomes(
    @CurrentUser() user: User,
    @Param('activityId', ParseIntPipe) activityId: number,
    @Body() input: UpdateLearningOutcomesDto,
  ) {
    return this.teacherService.updateLearningOutcomes(user.id, activityId, input);
  }

  @Get('rubrics')
  listRubrics(@CurrentUser() user: User) {
    return this.teacherService.listRubrics(user.id);
  }

  @Post('rubrics')
  createRubric(@CurrentUser() user: User, @Body() input: CreateRubricDto) {
    return this.teacherService.createRubric(user, input);
  }

  @Put('activities/:activityId/rubric')
  associateRubric(
    @CurrentUser() user: User,
    @Param('activityId', ParseIntPipe) activityId: number,
    @Body() input: AssociateRubricDto,
  ) {
    return this.teacherService.associateRubric(user.id, activityId, input);
  }

  @Get('activities/:activityId/submissions')
  listSubmissions(
    @CurrentUser() user: User,
    @Param('activityId', ParseIntPipe) activityId: number,
  ) {
    return this.teacherService.listSubmissions(user.id, activityId);
  }

  @Put('activities/:activityId/publish')
  publishActivity(
    @CurrentUser() user: User,
    @Param('activityId', ParseIntPipe) activityId: number,
  ) {
    return this.teacherService.publishActivity(user.id, activityId);
  }

  @Delete('activities/:activityId')
  archiveActivity(
    @CurrentUser() user: User,
    @Param('activityId', ParseIntPipe) activityId: number,
  ) {
    return this.teacherService.archiveActivity(user.id, activityId);
  }

  @Put('activities/:activityId/restore')
  restoreActivity(
    @CurrentUser() user: User,
    @Param('activityId', ParseIntPipe) activityId: number,
  ) {
    return this.teacherService.restoreActivity(user.id, activityId);
  }

  @Delete('activities/:activityId/permanent')
  permanentlyDeleteActivity(
    @CurrentUser() user: User,
    @Param('activityId', ParseIntPipe) activityId: number,
  ) {
    return this.teacherService.permanentlyDeleteActivity(user.id, activityId);
  }

  @Get('submissions')
  listEvaluationDashboard(
    @CurrentUser() user: User,
    @Query('classId') classId?: string,
    @Query('activityId') activityId?: string,
    @Query('studentId') studentId?: string,
    @Query('status') status?: SubmissionStatus,
  ) {
    return this.submissionsService.listEvaluationDashboard(user.id, {
      classId: classId ? Number(classId) : undefined,
      activityId: activityId ? Number(activityId) : undefined,
      studentId: studentId ? Number(studentId) : undefined,
      status,
    });
  }

  @Post('activities/:activityId/evaluation')
  startManualEvaluation(
    @CurrentUser() user: User,
    @Param('activityId', ParseIntPipe) activityId: number,
  ) {
    return this.submissionsService.startManualEvaluation(user.id, activityId);
  }

  @Get('submissions/:submissionId')
  getSubmission(
    @CurrentUser() user: User,
    @Param('submissionId', ParseIntPipe) submissionId: number,
  ) {
    return this.teacherService.getSubmission(user.id, submissionId);
  }

  @Get('submissions/:submissionId/file-download')
  getFileDownload(
    @CurrentUser() user: User,
    @Param('submissionId', ParseIntPipe) submissionId: number,
  ) {
    return this.submissionsService.getFileDownloadForTeacher(user.id, submissionId);
  }

  @Get('submissions/:submissionId/file')
  async downloadSubmissionFile(
    @CurrentUser() user: User,
    @Param('submissionId', ParseIntPipe) submissionId: number,
    @Res() response: Response,
  ) {
    const file = await this.submissionsService.getFileForTeacher(user.id, submissionId);
    response.setHeader('Content-Type', file.mimeType);
    response.setHeader(
      'Content-Disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
    );
    response.send(file.content);
  }

  @Put('submissions/:submissionId/valuations/:valuationId')
  confirmValuation(
    @CurrentUser() user: User,
    @Param('submissionId', ParseIntPipe) submissionId: number,
    @Param('valuationId', ParseIntPipe) valuationId: number,
    @Body() dto: ConfirmValuationDto,
  ) {
    return this.teacherValuationsService.confirmValuation(
      user.id,
      submissionId,
      valuationId,
      dto,
    );
  }

  @Put('submissions/:submissionId/published-grade')
  updatePublishedGrade(
    @CurrentUser() user: User,
    @Param('submissionId', ParseIntPipe) submissionId: number,
    @Body() input: UpdatePublishedGradeDto,
  ) {
    return this.teacherValuationsService.updatePublishedGrade(user.id, submissionId, input);
  }

  @Put('submissions/:submissionId/close')
  closeEvaluation(
    @CurrentUser() user: User,
    @Param('submissionId', ParseIntPipe) submissionId: number,
  ) {
    return this.teacherValuationsService.closeEvaluationManually(user.id, submissionId);
  }

  @Put('submissions/:submissionId/feedback')
  updateFeedback(
    @CurrentUser() user: User,
    @Param('submissionId', ParseIntPipe) submissionId: number,
    @Body() dto: UpdateFeedbackDto,
  ) {
    return this.teacherValuationsService.updateFeedback(user.id, submissionId, dto.feedback);
  }
}
