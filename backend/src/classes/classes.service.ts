import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomBytes } from 'crypto';
import { In, Repository } from 'typeorm';
import { AuthService } from '../auth/auth.service';
import { AcademicClass } from '../entities/class.entity';
import { Enrollment } from '../entities/enrollment.entity';
import { User, UserRole } from '../entities/user.entity';
import { MailService } from '../mail/mail.service';
import { CreateClassDto, EnrollmentStudentDto } from './classes.dto';

@Injectable()
export class ClassesService {
  private readonly logger = new Logger(ClassesService.name);

  constructor(
    @InjectRepository(AcademicClass) private readonly classes: Repository<AcademicClass>,
    @InjectRepository(Enrollment) private readonly enrollments: Repository<Enrollment>,
    @InjectRepository(User) private readonly users: Repository<User>,
    private readonly authService: AuthService,
    private readonly mailService: MailService,
  ) {}

  async listForTeacher(teacherId: number) {
    const classes = await this.classes.find({
      where: { teacher: { id: teacherId } },
      order: { id: 'DESC' },
    });
    return Promise.all(classes.map((academicClass) => this.classResponse(academicClass)));
  }

  async create(teacher: User, input: CreateClassDto) {
    const code = input.code.trim().toUpperCase();
    if (await this.classes.findOne({ where: { code } })) {
      throw new ConflictException('Ya existe una clase con ese código');
    }
    const academicClass = await this.classes.save(
      this.classes.create({
        name: input.name.trim(),
        legacySubject: input.name.trim(),
        section: input.section.trim(),
        code,
        period: input.period.trim(),
        competencies: this.normalizeCompetencies(input.competencies ?? []),
        teacher,
      }),
    );
    return this.classResponse(academicClass);
  }

  async enrollStudent(teacherId: number, classId: number, email: string, name?: string) {
    const academicClass = await this.ownedClass(teacherId, classId);
    const normalizedEmail = email.trim().toLowerCase();
    let student = await this.users.findOne({ where: { email: normalizedEmail } });
    let accountCreated = false;
    let invitationEmailSent: boolean | null = null;
    let enrollmentEmailSent: boolean | null = null;
    let temporaryPassword: string | null = null;

    if (student && student.role !== UserRole.STUDENT) {
      throw new ConflictException('El correo pertenece a una cuenta que no es estudiantil');
    }
    if (student && !student.active) {
      throw new ConflictException('La cuenta estudiantil está desactivada');
    }
    if (!student) {
      const studentName = name?.trim();
      if (!studentName) {
        throw new BadRequestException('El nombre es obligatorio para crear un estudiante nuevo');
      }
      temporaryPassword = this.generateTemporaryPassword();
      student = await this.users.save(
        this.users.create({
          email: normalizedEmail,
          name: studentName,
          role: UserRole.STUDENT,
          active: true,
          mustChangePassword: true,
          passwordHash: await this.authService.hashPassword(temporaryPassword),
        }),
      );
      accountCreated = true;
    }

    let enrollment = await this.enrollments.findOne({
      where: { student: { id: student.id }, academicClass: { id: classId } },
    });
    const shouldNotifyExistingStudent = !accountCreated && !enrollment?.active;
    if (!enrollment) enrollment = this.enrollments.create({ student, academicClass });
    enrollment.active = true;
    await this.enrollments.save(enrollment);

    if (accountCreated && temporaryPassword) {
      try {
        invitationEmailSent = await this.mailService.sendTemporaryPasswordEmail(
          student.email,
          student.name,
          temporaryPassword,
          this.classDetails(academicClass),
        );
      } catch (error) {
        invitationEmailSent = false;
        this.logger.error(
          `No fue posible enviar la contraseña temporal a ${student.email}`,
          error instanceof Error ? error.stack : undefined,
        );
      }
    } else if (shouldNotifyExistingStudent) {
      enrollmentEmailSent = await this.sendEnrollmentNotification(student, academicClass);
    }
    return {
      ...this.enrollmentResponse(enrollment),
      accountCreated,
      invitationEmailSent,
      enrollmentEmailSent,
    };
  }

  async updateCompetencies(teacherId: number, classId: number, competencies: string[]) {
    const academicClass = await this.ownedClass(teacherId, classId);
    academicClass.competencies = this.normalizeCompetencies(competencies);
    await this.classes.save(academicClass);
    return { id: classId, competencies: academicClass.competencies };
  }

  private normalizeCompetencies(values: string[]) {
    if (!Array.isArray(values) || values.length > 20 || values.some((value) => typeof value !== 'string' || !value.trim() || value.trim().length > 500)) {
      throw new BadRequestException('Registra hasta 20 competencias con contenido y hasta 500 caracteres cada una');
    }
    const normalized = values.map((value) => value.trim());
    if (new Set(normalized.map((value) => value.toLowerCase())).size !== normalized.length) {
      throw new BadRequestException('Las competencias de la clase no pueden repetirse');
    }
    return normalized;
  }

  async enrollStudents(
    teacherId: number,
    classId: number,
    requestedStudents: EnrollmentStudentDto[],
  ) {
    const academicClass = await this.ownedClass(teacherId, classId);
    const importsByEmail = new Map<string, { name: string; email: string }>();
    for (const requestedStudent of requestedStudents) {
      const email = requestedStudent.email.trim().toLowerCase();
      const name = requestedStudent.name.trim();
      const duplicate = importsByEmail.get(email);
      if (duplicate && duplicate.name.toLocaleLowerCase() !== name.toLocaleLowerCase()) {
        throw new BadRequestException(`El correo ${email} aparece con nombres diferentes`);
      }
      importsByEmail.set(email, { name, email });
    }

    const imports = [...importsByEmail.values()];
    const normalizedEmails = imports.map((student) => student.email);
    const existingUsers = await this.users.find({ where: { email: In(normalizedEmails) } });
    const unavailableUsers = existingUsers.filter(
      (user) => user.role !== UserRole.STUDENT || !user.active,
    );
    if (unavailableUsers.length) {
      throw new ConflictException(
        `No se pueden matricular estas cuentas: ${unavailableUsers
          .slice(0, 5)
          .map((user) => user.email)
          .join(', ')}${unavailableUsers.length > 5 ? '…' : ''}`,
      );
    }

    const studentsByEmail = new Map(existingUsers.map((student) => [student.email, student]));
    const createdAccounts: Array<{ student: User; temporaryPassword: string }> = [];
    const missingImports = imports.filter((student) => !studentsByEmail.has(student.email));
    for (let index = 0; index < missingImports.length; index += 5) {
      const batch = missingImports.slice(index, index + 5);
      const prepared = await Promise.all(
        batch.map(async (student) => ({
          temporaryPassword: this.generateTemporaryPassword(),
          input: student,
        })),
      );
      const userEntities = await Promise.all(
        prepared.map(async ({ input, temporaryPassword }) =>
          this.users.create({
            email: input.email,
            name: input.name,
            role: UserRole.STUDENT,
            active: true,
            mustChangePassword: true,
            passwordHash: await this.authService.hashPassword(temporaryPassword),
          }),
        ),
      );
      const savedUsers = await this.users.save(userEntities);
      savedUsers.forEach((student, savedIndex) => {
        studentsByEmail.set(student.email, student);
        createdAccounts.push({
          student,
          temporaryPassword: prepared[savedIndex].temporaryPassword,
        });
      });
    }

    const students = imports.map((student) => studentsByEmail.get(student.email)!);
    const existingEnrollments = students.length
      ? await this.enrollments.find({
          where: {
            academicClass: { id: classId },
            student: { id: In(students.map((student) => student.id)) },
          },
        })
      : [];
    const enrollmentsByStudent = new Map(
      existingEnrollments.map((enrollment) => [enrollment.student.id, enrollment]),
    );
    const enrollmentsToSave: Enrollment[] = [];
    let enrolledCount = 0;
    let alreadyEnrolledCount = 0;

    for (const student of students) {
      const existing = enrollmentsByStudent.get(student.id);
      if (existing?.active) {
        alreadyEnrolledCount += 1;
        continue;
      }
      const enrollment = existing ?? this.enrollments.create({ student, academicClass });
      enrollment.active = true;
      enrollmentsToSave.push(enrollment);
      enrolledCount += 1;
    }

    if (enrollmentsToSave.length) await this.enrollments.save(enrollmentsToSave);

    const notificationFailedEmails: string[] = [];
    for (let index = 0; index < createdAccounts.length; index += 5) {
      const batch = createdAccounts.slice(index, index + 5);
      const results = await Promise.all(
        batch.map(({ student, temporaryPassword }) =>
          this.sendTemporaryPasswordNotification(student, temporaryPassword, academicClass),
        ),
      );
      results.forEach((sent, resultIndex) => {
        if (!sent) notificationFailedEmails.push(batch[resultIndex].student.email);
      });
    }

    const createdEmails = new Set(createdAccounts.map(({ student }) => student.email));
    const existingStudentsToNotify = enrollmentsToSave.filter(
      (enrollment) => !createdEmails.has(enrollment.student.email),
    );
    for (let index = 0; index < existingStudentsToNotify.length; index += 5) {
      const batch = existingStudentsToNotify.slice(index, index + 5);
      const results = await Promise.all(
        batch.map((enrollment) =>
          this.sendEnrollmentNotification(enrollment.student, academicClass),
        ),
      );
      results.forEach((sent, resultIndex) => {
        if (!sent) notificationFailedEmails.push(batch[resultIndex].student.email);
      });
    }

    return {
      processedCount: normalizedEmails.length,
      enrolledCount,
      alreadyEnrolledCount,
      createdAccountCount: createdAccounts.length,
      notificationFailedEmails,
    };
  }

  async listEnrollments(teacherId: number, classId: number) {
    await this.ownedClass(teacherId, classId);
    const enrollments = await this.enrollments.find({
      where: { academicClass: { id: classId }, active: true },
      order: { enrolledAt: 'ASC' },
    });
    return enrollments.map((enrollment) => this.enrollmentResponse(enrollment));
  }

  async removeStudent(teacherId: number, classId: number, studentId: number) {
    await this.ownedClass(teacherId, classId);
    const enrollment = await this.enrollments.findOne({
      where: {
        academicClass: { id: classId },
        student: { id: studentId },
        active: true,
      },
    });
    if (!enrollment) {
      throw new NotFoundException('El estudiante no está matriculado activamente en esta clase');
    }

    enrollment.active = false;
    await this.enrollments.save(enrollment);
    return {
      removed: true,
      student: {
        id: enrollment.student.id,
        name: enrollment.student.name,
        email: enrollment.student.email,
      },
    };
  }

  async ownedClass(teacherId: number, classId: number) {
    const academicClass = await this.classes.findOne({
      where: { id: classId, teacher: { id: teacherId } },
    });
    if (!academicClass) throw new NotFoundException('La clase no existe o no pertenece al docente');
    return academicClass;
  }

  async isStudentEnrolled(studentId: number, classId: number) {
    return Boolean(
      await this.enrollments.findOne({
        where: { student: { id: studentId }, academicClass: { id: classId }, active: true },
      }),
    );
  }

  async sharedClassExists(studentId: number, teacherId: number): Promise<boolean> {
    const teacherClasses = await this.classes.find({
      where: { teacher: { id: teacherId } },
    });
    if (!teacherClasses.length) return false;
    const classIds = teacherClasses.map((c) => c.id);
    const enrollment = await this.enrollments.findOne({
      where: {
        student: { id: studentId },
        academicClass: { id: In(classIds) },
        active: true,
      },
    });
    return !!enrollment;
  }

  private async classResponse(academicClass: AcademicClass) {
    const enrollments = await this.enrollments.find({
      where: { academicClass: { id: academicClass.id }, active: true },
      order: { enrolledAt: 'ASC' },
    });
    return {
      id: academicClass.id,
      ...this.classDetails(academicClass),
      studentCount: enrollments.length,
      competencies: academicClass.competencies ?? [],
      students: enrollments.map((enrollment) => ({
        id: enrollment.student.id,
        name: enrollment.student.name,
        email: enrollment.student.email,
      })),
    };
  }

  classDetails(academicClass: AcademicClass) {
    const section = academicClass.section?.trim();
    if (section) {
      return {
        name: academicClass.name,
        section,
        code: academicClass.code,
        period: academicClass.period,
      };
    }

    const legacyGroup = academicClass.name?.trim() ?? '';
    const inferredSection = legacyGroup.replace(/^secci[oó]n\s*/i, '').trim();
    return {
      name: academicClass.legacySubject?.trim() || legacyGroup,
      section: inferredSection || legacyGroup,
      code: academicClass.code,
      period: academicClass.period,
    };
  }

  private enrollmentResponse(enrollment: Enrollment) {
    return {
      id: enrollment.id,
      enrolledAt: enrollment.enrolledAt,
      student: {
        id: enrollment.student.id,
        name: enrollment.student.name,
        email: enrollment.student.email,
      },
    };
  }

  private async sendEnrollmentNotification(
    student: User,
    academicClass: AcademicClass,
  ): Promise<boolean> {
    try {
      return await this.mailService.sendEnrollmentEmail(
        student.email,
        student.name,
        this.classDetails(academicClass),
      );
    } catch (error) {
      this.logger.error(
        `No fue posible enviar la notificación de matrícula a ${student.email}`,
        error instanceof Error ? error.stack : undefined,
      );
      return false;
    }
  }

  private async sendTemporaryPasswordNotification(
    student: User,
    temporaryPassword: string,
    academicClass: AcademicClass,
  ): Promise<boolean> {
    try {
      return await this.mailService.sendTemporaryPasswordEmail(
        student.email,
        student.name,
        temporaryPassword,
        this.classDetails(academicClass),
      );
    } catch (error) {
      this.logger.error(
        `No fue posible enviar la contraseña temporal a ${student.email}`,
        error instanceof Error ? error.stack : undefined,
      );
      return false;
    }
  }

  private generateTemporaryPassword(): string {
    return `Tt!${randomBytes(18).toString('base64url')}`;
  }
}
