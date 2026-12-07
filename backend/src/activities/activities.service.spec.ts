import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { ActivityPhase } from '../entities/activity.entity';
import { Rubric } from '../entities/rubric.entity';
import { ActivitiesService } from './activities.service';

describe('ActivitiesService', () => {
  it('crea actividad con competencias y asocia una rúbrica por niveles', async () => {
    const rubric = { id: 20, activity: null, criteria: [{ name: 'Argumentación', dimension: 'Análisis', descriptors: { level1: 'Inicial', level2: 'Básico', level3: 'Competente', level4: 'Avanzado' } }] };
    const rubricRepository = { findOne: jest.fn().mockResolvedValue(rubric), save: jest.fn(async (value) => value) };
    const activityRepository = { create: jest.fn((value) => value), save: jest.fn(async (value) => ({ id: 30, ...value })) };
    const manager = { getRepository: jest.fn((entity) => entity === Rubric ? rubricRepository : activityRepository) };
    const activities = { manager: { transaction: jest.fn(async (work) => work(manager)) } };
    const classService = { ownedClass: jest.fn().mockResolvedValue({ id: 5, competencies: ['Analiza evidencia'] }), classDetails: jest.fn().mockReturnValue({ name: 'Clase' }) };
    const service = new ActivitiesService(activities as never, {} as never, classService as never);
    const result = await service.create({ id: 2 } as never, { title: 'Tarea', classId: 5, dueDate: '2026-12-20', activityType: 'Proyecto', learningOutcomes: ['Analiza evidencia'], rubricId: 20 });
    expect(result.learningOutcomes).toEqual(['Analiza evidencia']);
    expect(result.rubric).toBe(rubric);
    expect(result.rubric?.criteria[0]).not.toHaveProperty('maxPoints');
  });

  it.each([['Competencia ajena'], ['Competencia propia', 'Competencia propia']].map((learningOutcomes) => ({ learningOutcomes })))('rechaza competencias ajenas o duplicadas antes de crear registros', async ({ learningOutcomes }) => {
    const activities = { manager: { transaction: jest.fn() } };
    const classService = { ownedClass: jest.fn().mockResolvedValue({ id: 5, competencies: ['Competencia propia'] }) };
    const service = new ActivitiesService(activities as never, {} as never, classService as never);
    await expect(service.create({ id: 2 } as never, { title: 'Tarea', classId: 5, dueDate: '2026-12-20', activityType: 'Proyecto', learningOutcomes, rubricId: 20 })).rejects.toBeInstanceOf(BadRequestException);
    expect(activities.manager.transaction).not.toHaveBeenCalled();
  });

  it('no permite asociar una rúbrica histórica por puntos a una actividad nueva', async () => {
    const rubricRepository = { findOne: jest.fn().mockResolvedValue({ id: 20, activity: null, criteria: [{ name: 'Criterio', maxPoints: 100 }] }) };
    const activityRepository = { create: jest.fn(), save: jest.fn() };
    const activities = { manager: { transaction: jest.fn(async (work) => work({ getRepository: (entity: unknown) => entity === Rubric ? rubricRepository : activityRepository })) } };
    const classService = { ownedClass: jest.fn().mockResolvedValue({ id: 5, competencies: [] }), classDetails: jest.fn().mockReturnValue({ name: 'Clase' }) };
    const service = new ActivitiesService(activities as never, {} as never, classService as never);
    await expect(service.create({ id: 2 } as never, { title: 'Tarea', classId: 5, dueDate: '2026-12-20', activityType: 'Proyecto', rubricId: 20 })).rejects.toBeInstanceOf(BadRequestException);
    expect(activityRepository.save).not.toHaveBeenCalled();
  });
  it('cambia solo el nombre de una actividad propia, sin guardar ni modificar otros campos', async () => {
    const activities = {
      findOne: jest.fn().mockResolvedValue({ id: 8, title: 'Anterior', published: true }),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      save: jest.fn(),
    };
    const service = new ActivitiesService(activities as never, {} as never, {} as never);
    expect(await service.updateTitle(2, 8, { title: '  Nombre corregido  ' })).toEqual({ id: 8, title: 'Nombre corregido' });
    expect(activities.update).toHaveBeenCalledWith({ id: 8, teacher: { id: 2 } }, { title: 'Nombre corregido' });
    expect(activities.save).not.toHaveBeenCalled();
  });

  it('rechaza cambiar el nombre de la actividad de otro docente', async () => {
    const activities = { findOne: jest.fn().mockResolvedValue(null), update: jest.fn() };
    const service = new ActivitiesService(activities as never, {} as never, {} as never);
    await expect(service.updateTitle(99, 8, { title: 'Cambio ajeno' })).rejects.toBeInstanceOf(NotFoundException);
    expect(activities.update).not.toHaveBeenCalled();
  });

  it('lista únicamente actividades de matrículas activas', async () => {
    const enrollments = {
      find: jest.fn().mockResolvedValue([{ academicClass: { id: 5 } }]),
    };
    const activities = {
      find: jest.fn().mockResolvedValue([{ id: 8, academicClass: { id: 5 } }]),
    };
    const service = new ActivitiesService(activities as never, enrollments as never, {} as never);

    const result = await service.listForStudent(3);

    expect(enrollments.find).toHaveBeenCalledWith({
      where: { student: { id: 3 }, active: true },
    });
    expect(result).toHaveLength(1);
  });

  it('rechaza una actividad cuando el estudiante no está matriculado', async () => {
    const activities = {
      findOne: jest.fn().mockResolvedValue({ id: 8, academicClass: { id: 5 } }),
    };
    const classesService = { isStudentEnrolled: jest.fn().mockResolvedValue(false) };
    const service = new ActivitiesService(activities as never, {} as never, classesService as never);

    await expect(service.getForStudent(3, 8)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('crea la actividad dentro de una clase propia y conserva su fase', async () => {
    const academicClass = { id: 5, name: 'Ingeniería del Software', section: '1200' };
    const activities = {
      create: jest.fn((value) => value),
      save: jest.fn(async (value) => ({ id: 8, ...value })),
    };
    const classesService = {
      ownedClass: jest.fn().mockResolvedValue(academicClass),
      classDetails: jest.fn().mockReturnValue({
        name: academicClass.name,
        section: academicClass.section,
        code: '',
        period: '',
      }),
    };
    const service = new ActivitiesService(activities as never, {} as never, classesService as never);

    const result = await service.create({ id: 2 } as never, {
      title: 'Actividad piloto',
      classId: 5,
      dueDate: '2026-09-15',
      activityType: 'Ensayo',
      evaluationPhase: ActivityPhase.PILOT,
    });

    expect(result.evaluationPhase).toBe(ActivityPhase.PILOT);
    expect(result.subject).toBe('Ingeniería del Software');
    expect(result.academicClass).toBe(academicClass);
    expect(result.manualEvaluationRequired).toBe(false);
  });

  it('crea la actividad y asocia una rúbrica libre en la misma transacción', async () => {
    const academicClass = { id: 5, name: 'Ingeniería del Software', section: '1200' };
    const rubric = { id: 9, name: 'Rúbrica de proyecto', activity: null };
    const savedActivity = { id: 8 } as Record<string, unknown>;
    const activityRepository = {
      create: jest.fn((value) => value),
      save: jest.fn(async (value) => Object.assign(savedActivity, value)),
    };
    const rubricRepository = {
      findOne: jest.fn().mockResolvedValue(rubric),
      save: jest.fn(async (value) => value),
    };
    const transactionManager = {
      getRepository: jest.fn((entity) =>
        entity === Rubric ? rubricRepository : activityRepository,
      ),
    };
    const activities = {
      manager: { transaction: jest.fn(async (work) => work(transactionManager)) },
    };
    const classesService = {
      ownedClass: jest.fn().mockResolvedValue(academicClass),
      classDetails: jest.fn().mockReturnValue({ name: academicClass.name }),
    };
    const service = new ActivitiesService(activities as never, {} as never, classesService as never);

    const result = await service.create({ id: 2 } as never, {
      title: '  Actividad con rúbrica  ',
      classId: 5,
      dueDate: '2026-10-30',
      activityType: '  Proyecto  ',
      rubricId: 9,
      agentInstructions: '  Prioriza las decisiones justificadas.  ',
    });

    expect(rubricRepository.findOne).toHaveBeenCalledWith({
      where: { id: 9, teacher: { id: 2 } },
      relations: { activity: true },
    });
    expect(activityRepository.save).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Actividad con rúbrica',
      activityType: 'Proyecto',
      evaluationPhase: ActivityPhase.PILOT,
      agentInstructions: 'Prioriza las decisiones justificadas.',
    }));
    expect(rubric.activity).toBe(result);
    expect(rubricRepository.save).toHaveBeenCalledWith(rubric);
    expect(result.rubric).toBe(rubric);
  });

  it('no crea la actividad cuando la rúbrica ya está asociada', async () => {
    const activityRepository = { create: jest.fn(), save: jest.fn() };
    const rubricRepository = {
      findOne: jest.fn().mockResolvedValue({ id: 9, activity: { id: 44 } }),
    };
    const activities = {
      manager: {
        transaction: jest.fn(async (work) => work({
          getRepository: (entity: unknown) =>
            entity === Rubric ? rubricRepository : activityRepository,
        })),
      },
    };
    const classesService = {
      ownedClass: jest.fn().mockResolvedValue({ id: 5, name: 'Clase' }),
      classDetails: jest.fn().mockReturnValue({ name: 'Clase' }),
    };
    const service = new ActivitiesService(activities as never, {} as never, classesService as never);

    await expect(service.create({ id: 2 } as never, {
      title: 'Actividad',
      classId: 5,
      dueDate: '2026-10-30',
      activityType: 'Proyecto',
      rubricId: 9,
    })).rejects.toBeInstanceOf(ConflictException);
    expect(activityRepository.save).not.toHaveBeenCalled();
  });

  it('asocia, normaliza y persiste resultados de aprendizaje en una actividad propia', async () => {
    const activity = { id: 8, learningOutcomes: [] as string[] };
    const activities = {
      findOne: jest.fn().mockResolvedValue(activity),
      save: jest.fn(async (value) => value),
    };
    const service = new ActivitiesService(activities as never, {} as never, {} as never);

    const result = await service.updateLearningOutcomes(2, 8, {
      learningOutcomes: ['  Analiza evidencia académica  ', 'Argumenta sus decisiones'],
    });

    expect(activities.findOne).toHaveBeenCalledWith({
      where: { id: 8, teacher: { id: 2 } },
      relations: undefined,
    });
    expect(result.learningOutcomes).toEqual([
      'Analiza evidencia académica',
      'Argumenta sus decisiones',
    ]);
    expect(activities.save).toHaveBeenCalledWith(activity);
  });

  it('rechaza resultados vacíos después de normalizarlos', async () => {
    const activities = {
      findOne: jest.fn().mockResolvedValue({ id: 8, learningOutcomes: [] }),
      save: jest.fn(),
    };
    const service = new ActivitiesService(activities as never, {} as never, {} as never);

    await expect(
      service.updateLearningOutcomes(2, 8, { learningOutcomes: ['   '] }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(activities.save).not.toHaveBeenCalled();
  });

  it('elimina una actividad propia sin trabajo estudiantil', async () => {
    const activity = { id: 8, title: 'Actividad creada por error' };
    const notificationRepository = { delete: jest.fn().mockResolvedValue({ affected: 0 }) };
    const activityRepository = { delete: jest.fn().mockResolvedValue({ affected: 1 }) };
    const transactionManager = {
      getRepository: jest.fn((entity: { name: string }) =>
        entity.name === 'Notification' ? notificationRepository : activityRepository,
      ),
    };
    const manager = {
      getRepository: jest.fn(() => ({ exist: jest.fn().mockResolvedValue(false) })),
      transaction: jest.fn(async (work) => work(transactionManager)),
    };
    const activities = {
      findOne: jest.fn().mockResolvedValue(activity),
      manager,
    };
    const service = new ActivitiesService(activities as never, {} as never, {} as never);

    await expect(service.remove(2, 8)).resolves.toEqual({ id: 8, deleted: true });
    expect(notificationRepository.delete).toHaveBeenCalledWith({ activityId: 8 });
    expect(activityRepository.delete).toHaveBeenCalledWith(8);
  });

  it('protege una actividad que ya contiene avances o entregas', async () => {
    const transaction = jest.fn();
    const activities = {
      findOne: jest.fn().mockResolvedValue({ id: 8 }),
      manager: {
        getRepository: jest.fn((entity: { name: string }) => ({
          exist: jest.fn().mockResolvedValue(entity.name === 'Logbook'),
        })),
        transaction,
      },
    };
    const service = new ActivitiesService(activities as never, {} as never, {} as never);

    await expect(service.remove(2, 8)).rejects.toBeInstanceOf(ConflictException);
    expect(transaction).not.toHaveBeenCalled();
  });
});
