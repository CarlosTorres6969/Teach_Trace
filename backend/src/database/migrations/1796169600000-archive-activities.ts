import { MigrationInterface, QueryRunner } from 'typeorm';

export class ArchiveActivities1796169600000 implements MigrationInterface {
  readonly name = 'ArchiveActivities1796169600000';

  async up(queryRunner: QueryRunner): Promise<void> {
    if (queryRunner.connection.options.type !== 'postgres') return;
    await queryRunner.query(
      'ALTER TABLE "activities" ADD COLUMN IF NOT EXISTS "archivedAt" TIMESTAMP NULL',
    );
  }

  // Keep archival state when reverting application code; archived activities are user data.
  async down(): Promise<void> {}
}
