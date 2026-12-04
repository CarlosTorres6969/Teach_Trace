import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, In, Repository } from 'typeorm';
import { ClassesService } from '../classes/classes.service';
import { Activity, ActivityPhase, TeacherContextDocument } from '../entities/activity.entity';
import { AiConversation } from '../entities/ai-conversation.entity';
import { AiDeclaration } from '../entities/ai-declaration.entity';
import { Enrollment } from '../entities/enrollment.entity';
import { Logbook } from '../entities/logbook.entity';
import { Notification } from '../entities/notification.entity';
import { Rubric } from '../entities/rubric.entity';
import { Submission } from '../entities/submission.entity';
import { User } from '../entities/user.entity';
import { weightedRubricCriteria } from '../rubrics/weighted-rubric';
import {
  CreateActivityDto,
  MAX_LEARNING_OUTCOMES,
  MAX_LEARNING_OUTCOME_LENGTH,
  UpdateActivityDueDateDto,
  UpdateActivityTitleDto,
  UpdateLearningOutcomesDto,
} from './activities.dto';

export type StudentActivityFilter = 'week' | 'month' | 'all';

@Injectable()
export class ActivitiesService {
  constructor(
    @InjectRepository(Activity) private readonly activities: Repository<Activity>,
    @InjectRepository(Enrollment) private readonly enrollments: Repository<Enrollment>,
    private readonly classesService: ClassesService,
  ) {}

  async listForStudent(studentId: number, filter: StudentActivityFilter = 'all') {
    if (!['week', 'month', 'all'].includes(filter)) {
      throw new BadRequestException('El filtro debe ser week, month o all');
    }
    const enrollments = await this.enrollments.find({
      where: { student: { id: studentId }, active: true },
    });
    const classIds = enrollments.map((enrollment) => enrollment.academicClass.id);
    if (!classIds.length) return [];
    const dueDateRange = this.dateRange(filter);
    return this.activities.find({
      where: {
        academicClass: { id: In(classIds) },
        published: true,
        ...(dueDateRange ? { dueDate: Between(dueDateRange.from, dueDateRange.to) } : {}),
      },
      relations: { rubric: true },
      order: { dueDate: 'ASC', id: 'ASC' },
    });
  }

  async markViewed(studentId: number, activityId: number) {
    const activity = await this.getForStudent(studentId, activityId);
    activity.viewedByStudents ??= [];
    if (!activity.viewedByStudents.some((view) => view.studentId === studentId)) {
      activity.viewedByStudents.push({ studentId, viewedAt: new Date().toISOString() });
      await this.activities.save(activity);
    }
    return { activityId, viewed: true };
  }

  async getForStudent(studentId: number, activityId: number) {
    const activity = await this.activities.findOne({
      where: { id: activityId, published: true },
      relations: { rubric: true },
    });
    if (
      !activity ||
      !activity.academicClass ||
      !(await this.classesService.isStudentEnrolled(studentId, activity.academicClass.id))
    ) {
      throw new NotFoundException('La actividad no existe o no está asignada al estudiante');
    }
    return activity;
  }

  async listForTeacher(teacherId: number) {
    return this.activities.find({
      where: { teacher: { id: teacherId } },
      relations: { rubric: true },
      order: { id: 'DESC' },
    });
  }

  async create(teacher: User, input: CreateActivityDto) {
    const academicClass = await this.classesService.ownedClass(teacher.id, input.classId);
    if (input.rubric && input.rubricId) throw new BadRequestException('Crea la rúbrica de la actividad o selecciona una existente, no ambas');
    const inlineCriteria = input.rubric ? weightedRubricCriteria(input.rubric) : null;
    const learningOutcomes = (input.learningOutcomes ?? []).map((value) => value.trim());
    if ((inlineCriteria && !learningOutcomes.length) || learningOutcomes.length > 20 || new Set(learningOutcomes).size !== learningOutcomes.length || learningOutcomes.some((value) => !value || value.length > 500 || !(academicClass.competencies ?? []).includes(value))) {
      throw new BadRequestException('Selecciona al menos una competencia válida de la clase, sin duplicados');
    }
    const values = {
      title: input.title.trim(),
      subject: this.classesService.classDetails(academicClass).name,
      dueDate: input.dueDate,
      activityType: input.activityType.trim(),
      agentInstructions: input.agentInstructions?.trim() ?? '',
      evaluationPhase: ActivityPhase.PILOT,
      learningOutcomes,
      teacher,
      academicClass,
      manualEvaluationRequired: false,
      published: false,
      weight: input.weight ?? 1.0,
      rubric: null,
    };

    if (inlineCriteria) {
      return this.activities.manager.transaction(async (manager) => {
        const activityRepository = manager.getRepository(Activity);
        const rubricRepository = manager.getRepository(Rubric);
        const activity = await activityRepository.save(activityRepository.create(values));
        const rubric = await rubricRepository.save(rubricRepository.create({
          name: `Rúbrica · ${values.title}`.slice(0, 160), criteria: inlineCriteria, teacher, activity,
        }));
        activity.rubric = rubric;
        return activity;
      });
    }

    if (!input.rubricId) {
      return this.activities.save(this.activities.create(values));
    }

    return this.activities.manager.transaction(async (manager) => {
      const rubricRepository = manager.getRepository(Rubric);
      const rubric = await rubricRepository.findOne({
        where: { id: input.rubricId, teacher: { id: teacher.id } },
        relations: { activity: true },
      });
      if (!rubric) {
        throw new NotFoundException('La rúbrica no existe o no pertenece al docente');
      }
      if (rubric.activity) {
        throw new ConflictException('La rúbrica ya está asociada a otra actividad');
      }

      const activityRepository = manager.getRepository(Activity);
      const activity = await activityRepository.save(activityRepository.create(values));
      rubric.activity = activity;
      await rubricRepository.save(rubric);
      activity.rubric = rubric;
      return activity;
    });
  }

  async updateTitle(teacherId: number, activityId: number, input: UpdateActivityTitleDto) {
    await this.ownedActivity(teacherId, activityId);
    const title = input.title.trim();
    const result = await this.activities.update({ id: activityId, teacher: { id: teacherId } }, { title });
    if (!result.affected) throw new NotFoundException('La actividad no existe o no pertenece al docente');
    return { id: activityId, title };
  }

  async getTeacherContext(teacherId: number, activityId: number) {
    const activity = await this.activities.findOne({
      where: { id: activityId, teacher: { id: teacherId } },
      select: { id: true, teacherContextDocument: true },
      loadEagerRelations: false,
    });
    if (!activity) throw new NotFoundException('La actividad no existe o no pertenece al docente');
    return activity.teacherContextDocument ?? null;
  }

  async setTeacherContext(teacherId: number, activityId: number, document: TeacherContextDocument | null) {
    const result = await this.activities.update(
      { id: activityId, teacher: { id: teacherId } }, { teacherContextDocument: document },
    );
    if (!result.affected) throw new NotFoundException('La actividad no existe o no pertenece al docente');
  }

  async updateDueDate(teacherId: number, activityId: number, input: UpdateActivityDueDateDto) {
    await this.ownedActivity(teacherId, activityId);
    const result = await this.activities.update(
      { id: activityId, teacher: { id: teacherId } },
      { dueDate: input.dueDate },
    );
    if (!result.affected) throw new NotFoundException('La actividad no existe o no pertenece al docente');
    return { id: activityId, dueDate: input.dueDate };
  }

  async updateLearningOutcomes(
    teacherId: number,
    activityId: number,
    input: UpdateLearningOutcomesDto,
  ) {
    const activity = await this.ownedActivity(teacherId, activityId);
    const learningOutcomes = input.learningOutcomes.map((outcome) => outcome.trim());
    if (
      learningOutcomes.length < 1 ||
      learningOutcomes.length > MAX_LEARNING_OUTCOMES ||
      learningOutcomes.some(
        (outcome) => !outcome || outcome.length > MAX_LEARNING_OUTCOME_LENGTH,
      )
    ) {
      throw new BadRequestException('Los resultados de aprendizaje no son válidos');
    }
    if (activity.academicClass?.competencies?.length && learningOutcomes.some((outcome) => !activity.academicClass.competencies.includes(outcome))) {
      throw new BadRequestException('Selecciona competencias pertenecientes a la clase de la actividad');
    }
    activity.learningOutcomes = learningOutcomes;
    return this.activities.save(activity);
  }

  async ownedActivity(teacherId: number, activityId: number, includeRubric = false) {
    const activity = await this.activities.findOne({
      where: { id: activityId, teacher: { id: teacherId } },
      relations: includeRubric ? { rubric: true } : undefined,
    });
    if (!activity) throw new NotFoundException('La actividad no existe o no pertenece al docente');
    return activity;
  }

  async setManualEvaluationRequired(activity: Activity, required: boolean) {
    activity.manualEvaluationRequired = required;
    return this.activities.save(activity);
  }

  async publish(teacherId: number, activityId: number) {
    const activity = await this.ownedActivity(teacherId, activityId, true);
    if (!activity.rubric?.criteria?.length) {
      throw new BadRequestException('Asocia una rúbrica antes de publicar la actividad');
    }
    activity.published = true;
    return this.activities.save(activity);
  }

  async remove(teacherId: number, activityId: number) {
    const activity = await this.ownedActivity(teacherId, activityId);
    const manager = this.activities.manager;
    const studentWorkRepositories = [Submission, Logbook, AiDeclaration, AiConversation];
    const studentWorkExists = await Promise.all(
      studentWorkRepositories.map((entity) =>
        manager.getRepository(entity).exist({ where: { activity: { id: activityId } } }),
      ),
    );

    if (studentWorkExists.some(Boolean)) {
      throw new ConflictException(
        'No se puede eliminar la actividad porque ya contiene avances o entregas de estudiantes',
      );
    }

    await manager.transaction(async (transaction) => {
      await transaction.getRepository(Notification).delete({ activityId });
      await transaction.getRepository(Activity).delete(activity.id);
    });

    return { id: activity.id, deleted: true };
  }

  private dateRange(filter: StudentActivityFilter) {
    if (filter === 'all') return null;
    const now = new Date();
    const from = this.toDateOnly(now);
    const end = new Date(now);
    if (filter === 'week') {
      end.setDate(now.getDate() + 6);
    } else {
      end.setMonth(now.getMonth() + 1, 0);
    }
    return { from, to: this.toDateOnly(end) };
  }

  private toDateOnly(date: Date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }
}
