import { MigrationInterface, QueryRunner } from 'typeorm';

export class ClassCompetencies1796256000000 implements MigrationInterface {
  readonly name = 'ClassCompetencies1796256000000';
  async up(queryRunner: QueryRunner): Promise<void> {
    if (queryRunner.connection.options.type !== 'postgres') return;
    await queryRunner.query(`ALTER TABLE "classes" ADD COLUMN IF NOT EXISTS "competencies" text NOT NULL DEFAULT '[]'`);
  }
  // Preserve the class competency catalog when reverting application code.
  async down(): Promise<void> {}
}
