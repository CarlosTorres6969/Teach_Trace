import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateActivityDto } from '../activities/activities.dto';
import { UpdateClassCompetenciesDto } from '../classes/classes.dto';
import { rubricPercentage, weightedRubricCriteria } from './weighted-rubric';

const validRows = [{ description: ' Explica y justifica la solución ', points: 70 }, { description: 'Valida con pruebas', points: 30 }];
describe('Rúbrica integrada de 100 puntos', () => {
  it('normaliza descripciones y conserva las ponderaciones', () => {
    const criteria = weightedRubricCriteria({ rows: validRows });
    expect(criteria.map((row) => [row.name, row.maxPoints])).toEqual([['Explica y justifica la solución', 70], ['Valida con pruebas', 30]]);
    expect(criteria.every((row) => Object.values(row.descriptors).length === 4)).toBe(true);
  });
  it.each([99.99, 100.01, 0, -1, 101, NaN, Infinity, 99.999])('rechaza un total inválido %s', (points) => {
    expect(() => weightedRubricCriteria({ rows: [{ description: 'Descripción', points }] })).toThrow(BadRequestException);
  });
  it.each([[], [{ description: '  ', points: 100 }], [{ description: 'A', points: 50 }, { description: ' a ', points: 50 }]].map((rows) => ({ rows })))('rechaza descripciones vacías o duplicadas', ({ rows }) => {
    expect(() => weightedRubricCriteria({ rows })).toThrow(BadRequestException);
  });
  it('acepta una suma decimal exacta de 100', () => {
    expect(weightedRubricCriteria({ rows: [{ description: 'A', points: 33.33 }, { description: 'B', points: 33.33 }, { description: 'C', points: 33.34 }] })).toHaveLength(3);
  });
  it('aplica el peso de cada criterio y no depende del orden de las valoraciones', () => {
    const criteria = weightedRubricCriteria({ rows: validRows });
    const valuations = [
      { criterion: criteria[1].name, aiValue: 1, teacherValue: 4, confirmed: true },
      { criterion: criteria[0].name, aiValue: 4, teacherValue: 1, confirmed: true },
    ];
    expect(rubricPercentage(criteria, valuations, 'ai')).toBe(70);
    expect(rubricPercentage(criteria, valuations, 'teacher')).toBe(30);
    expect(rubricPercentage(criteria, valuations.map((v) => ({ ...v, confirmed: false })), 'teacher')).toBeNull();
    expect(rubricPercentage(criteria, valuations.slice(1), 'ai')).toBeNull();
  });
  it('mantiene el promedio uniforme de las rúbricas anteriores', () => {
    const criteria = weightedRubricCriteria({ rows: validRows }).map(({ maxPoints, ...criterion }) => criterion);
    const valuations = criteria.map((criterion, index) => ({ criterion: criterion.name, aiValue: index ? 1 : 4, teacherValue: 3, confirmed: true }));
    expect(rubricPercentage(criteria, valuations, 'ai')).toBe(50);
    expect(rubricPercentage(criteria, valuations, 'teacher')).toBe(66.67);
  });
  it.each(['100', true, null, 10.001])('la API rechaza puntos transformados o imprecisos: %s', async (points) => {
    const dto = plainToInstance(CreateActivityDto, { title: 'Tarea', classId: 1, dueDate: '2026-12-20', activityType: 'Proyecto', learningOutcomes: ['Competencia'], rubric: { rows: [{ description: 'Descripción', points }] } });
    expect(await validate(dto)).not.toHaveLength(0);
  });
  it.each([[' '], ['A', ' a '], [123], ['a'.repeat(501)], Array.from({ length: 21 }, (_, i) => String(i))].map((competencies) => ({ competencies })))('valida el catálogo de competencias', async ({ competencies }) => {
    expect(await validate(plainToInstance(UpdateClassCompetenciesDto, { competencies }))).not.toHaveLength(0);
  });
});
