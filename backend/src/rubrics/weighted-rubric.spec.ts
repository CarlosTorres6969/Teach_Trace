import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateActivityDto } from '../activities/activities.dto';
import { UpdateClassCompetenciesDto } from '../classes/classes.dto';
import { CreateRubricDto } from './rubrics.dto';
import { rubricPercentage } from './weighted-rubric';

const criteria = [
  { name: 'Argumentación', dimension: 'Análisis', maxPoints: 70, descriptors: { level1: 'Inicial', level2: 'Básico', level3: 'Competente', level4: 'Avanzado' } },
  { name: 'Pruebas', dimension: 'Validación', maxPoints: 30, descriptors: { level1: 'Inicial', level2: 'Básico', level3: 'Competente', level4: 'Avanzado' } },
];
describe('Rúbricas por niveles y compatibilidad histórica', () => {
  it('conserva las notas de rúbricas históricas por puntos', () => {
    const valuations = [
      { criterion: criteria[1].name, aiValue: 1, teacherValue: 4, confirmed: true },
      { criterion: criteria[0].name, aiValue: 4, teacherValue: 1, confirmed: true },
    ];
    expect(rubricPercentage(criteria, valuations, 'ai')).toBe(70);
    expect(rubricPercentage(criteria, valuations, 'teacher')).toBe(30);
    expect(rubricPercentage(criteria, valuations.slice(1), 'ai')).toBeNull();
  });
  it('mantiene el cálculo uniforme para rúbricas por niveles', () => {
    const unweighted = criteria.map(({ maxPoints, ...criterion }) => criterion);
    const valuations = unweighted.map((criterion, index) => ({ criterion: criterion.name, aiValue: index ? 1 : 4, teacherValue: 3, confirmed: true }));
    expect(rubricPercentage(unweighted, valuations, 'ai')).toBe(50);
    expect(rubricPercentage(unweighted, valuations, 'teacher')).toBe(66.67);
  });
  it('no exige puntos ni suma de 100 al crear una rúbrica por niveles', async () => {
    const dto = plainToInstance(CreateRubricDto, { name: 'Rúbrica', criteria: criteria.map(({ maxPoints, ...criterion }) => criterion) });
    expect(await validate(dto, { whitelist: true, forbidNonWhitelisted: true })).toHaveLength(0);
  });
  it('rechaza la creación de rúbricas por puntos en la API', async () => {
    const dto = plainToInstance(CreateActivityDto, { title: 'Tarea', classId: 1, dueDate: '2026-12-20', activityType: 'Proyecto', rubric: { rows: [{ description: 'Criterio', points: 100 }] } });
    expect(await validate(dto, { whitelist: true, forbidNonWhitelisted: true })).not.toHaveLength(0);
    const rubric = plainToInstance(CreateRubricDto, { name: 'Rúbrica', criteria });
    expect(await validate(rubric, { whitelist: true, forbidNonWhitelisted: true })).not.toHaveLength(0);
  });
  it.each([[' '], ['A', ' a '], [123], ['a'.repeat(501)], Array.from({ length: 21 }, (_, i) => String(i))].map((competencies) => ({ competencies })))('conserva la validación de las competencias', async ({ competencies }) => {
    expect(await validate(plainToInstance(UpdateClassCompetenciesDto, { competencies }))).not.toHaveLength(0);
  });
});
