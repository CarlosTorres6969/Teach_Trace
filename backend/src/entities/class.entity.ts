import { Column, Entity, Index, ManyToOne, OneToMany, PrimaryGeneratedColumn } from 'typeorm';
import { Activity } from './activity.entity';
import { Enrollment } from './enrollment.entity';
import { User } from './user.entity';

@Entity('classes')
export class AcademicClass {
  @PrimaryGeneratedColumn()
  id: number;

  @Column()
  name: string;

  // Retained internally so pre-section records can still be interpreted safely.
  @Column({ name: 'subject' })
  legacySubject: string;

  @Column({ default: '' })
  section: string;

  @Index({ unique: true })
  @Column()
  code: string;

  @Column()
  period: string;

  @Column({ type: 'simple-json', default: '[]' })
  competencies: string[];

  @ManyToOne(() => User, { eager: true, onDelete: 'CASCADE' })
  teacher: User;

  @OneToMany(() => Enrollment, (enrollment) => enrollment.academicClass)
  enrollments: Enrollment[];

  @OneToMany(() => Activity, (activity) => activity.academicClass)
  activities: Activity[];
}
