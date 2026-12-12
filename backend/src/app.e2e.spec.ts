import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { AddressInfo } from 'net';
import { DataSource } from 'typeorm';
import { configureApp } from './app.setup';
import { AuthService } from './auth/auth.service';
import { Activity, ActivityPhase } from './entities/activity.entity';
import { Rubric } from './entities/rubric.entity';
import { AiEngineSettings } from './entities/ai-engine-settings.entity';
import { AiEngineSettingsService } from './ai-engine/ai-engine-settings.service';
import { AiDeclaration } from './entities/ai-declaration.entity';
import { AuthSession } from './entities/auth-session.entity';
import { AcademicClass } from './entities/class.entity';
import { Enrollment } from './entities/enrollment.entity';
import { Indicator } from './entities/indicator.entity';
import { Logbook } from './entities/logbook.entity';
import {
  NotificationChannel,
  NotificationEventType,
  NotificationPreference,
} from './entities/notification-preference.entity';
import { Submission, EvaluationStatus, SubmissionStatus } from './entities/submission.entity';
import {
  DEFAULT_ACCESSIBILITY_SETTINGS,
  User,
  UserRole,
  UserTheme,
} from './entities/user.entity';
import { Valuation } from './entities/valuation.entity';
import { Notification, NotificationType } from './entities/notification.entity';
import { PushSubscriptionEntity } from './entities/push-subscription.entity';
import { NotificationPreferencesService } from './notification-preferences/notification-preferences.service';
import { DocumentRepositoryService } from './submissions/document-repository.service';
import JSZip = require('jszip');

jest.setTimeout(180000);

type LoginResponse = {
  sessionCookie: string;
  user: { id: number; role: UserRole; roles?: UserRole[] };
};

describe('TeachTrace API (integración)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let baseUrl: string;
  let admin: LoginResponse;
  let teacher: LoginResponse;
  let student: LoginResponse;
  let classId: number;
  let activityId: number;
  let submissionId: number;

  const previousEnvironment = {
    databasePath: process.env.DATABASE_PATH,
    databaseAutosave: process.env.DATABASE_AUTOSAVE,
    databaseSynchronize: process.env.DATABASE_SYNCHRONIZE,
    demoSeed: process.env.DEMO_SEED,
    jwtSecret: process.env.JWT_SECRET,
    documentStorageProvider: process.env.DOCUMENT_STORAGE_PROVIDER,
    mailEnabled: process.env.MAIL_ENABLED,
    aiApiUrl: process.env.AI_API_URL,
    aiApiKey: process.env.AI_API_KEY,
    aiModel: process.env.AI_MODEL,
    vercelAiSyncEnabled: process.env.VERCEL_AI_SYNC_ENABLED,
    vapidPublicKey: process.env.VAPID_PUBLIC_KEY,
    vapidPrivateKey: process.env.VAPID_PRIVATE_KEY,
    vapidSubject: process.env.VAPID_SUBJECT,
  };

  it('calcula reportes del piloto solo para administrador, filtra y no expone contexto privado ni credenciales', async () => {
    const period = 'PERIODO-REPORTE-QA';
    const academicClass = await request('/api/teacher/classes', {
      method: 'POST', headers: { ...sessionHeaders(teacher.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Clase de reporte QA', section: '1000', code: 'REPORT-QA', period }),
    });
    expect(academicClass.response.status).toBe(201);
    const reportClassId = (academicClass.body as { id: number }).id;
    await dataSource.getRepository(Enrollment).save({ academicClass: { id: reportClassId }, student: { id: student.user.id }, active: true });
    const reportActivityIds: number[] = [];
    for (const phase of [ActivityPhase.BASELINE, ActivityPhase.PILOT]) {
      const activityResponse = await request('/api/teacher/activities', {
        method: 'POST', headers: { ...sessionHeaders(teacher.sessionCookie), 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: `Reporte ${phase}`, classId: reportClassId, dueDate: '2026-12-01', activityType: 'Proyecto' }),
      });
      expect(activityResponse.response.status).toBe(201);
      const id = (activityResponse.body as { id: number }).id;
      reportActivityIds.push(id);
      await dataSource.getRepository(Activity).update(id, {
        evaluationPhase: phase,
        teacherContextDocument: { fileName: 'SECRETO_PRIVADO.pdf', text: 'NO_REVELAR_CONTEXTO_PRIVADO', mimeType: 'application/pdf', storageKey: 'azure:private', size: 10 },
      });
      await prepareRequiredEvidence(id);
      const delivered = await request(`/api/student/activities/${id}/submission`, { method: 'PUT', headers: sessionHeaders(student.sessionCookie), body: buildSubmitForm() });
      expect(delivered.response.status).toBe(200);
      const stored = await dataSource.getRepository(Submission).findOneOrFail({ where: { activity: { id }, student: { id: student.user.id } } });
      await dataSource.getRepository(Submission).update(stored.id, {
        status: SubmissionStatus.EVALUATED, evaluationStatus: EvaluationStatus.VALIDATED,
        submittedAt: new Date('2026-11-15T00:00:00Z'), notificationSentAt: new Date('2026-11-17T00:00:00Z'),
        publishedGradePercentage: phase === ActivityPhase.PILOT ? 90.48 : 60,
      });
      await dataSource.getRepository(AiDeclaration).update({ activity: { id }, student: { id: student.user.id } }, { detectedUsageLevel: 2 });
      await dataSource.getRepository(Valuation).save({
        activity: { id }, submission: { id: stored.id }, criterion: 'Argumentación de decisiones', dimension: 'Razonamiento',
        aiValue: 4, teacherValue: phase === ActivityPhase.PILOT ? 4 : 2, confirmed: true,
      });
    }
    const path = `/api/admin/reports/pilot?period=${encodeURIComponent(period)}&classId=${reportClassId}`;
    expect((await request(path)).response.status).toBe(401);
    for (const cookie of [student.sessionCookie, teacher.sessionCookie]) expect((await request(path, { headers: sessionHeaders(cookie) })).response.status).toBe(403);
    const response = await request(path, { headers: sessionHeaders(admin.sessionCookie) });
    expect(response.response.status).toBe(200);
    expect(response.body).toMatchObject({
      totals: { activities: 2, submissions: 2, pilotSubmissions: 1, baselineSubmissions: 1, published: 2 },
      metrics: { traceability: { value: 100, numerator: 1, denominator: 1 }, responsibleUse: { value: 100 }, feedback: { value: 2 }, concordance: { value: 100 }, improvement: { value: 2, denominator: 1 } },
      evolution: expect.arrayContaining([expect.objectContaining({ id: reportActivityIds[1], averageGrade: 90.48 })]),
    });
    const json = JSON.stringify(response.body);
    for (const secret of ['SECRETO_PRIVADO', 'NO_REVELAR_CONTEXTO_PRIVADO', 'storageKey', 'passwordHash', 'fileBase64', 'Prompt obligatorio de prueba']) expect(json).not.toContain(secret);
    const evidence = (response.body as { evidence: Array<{ activityId: number }> }).evidence;
    expect(evidence).toHaveLength(2);
    expect(evidence.every((row) => reportActivityIds.includes(row.activityId))).toBe(true);
    for (const suffix of ['?classId=-1', '?classId=no', '?period=NO-EXISTE', `?period=${period}&classId=${classId}`, '?private=true']) {
      expect((await request(`/api/admin/reports/pilot${suffix}`, { headers: sessionHeaders(admin.sessionCookie) })).response.status).toBe(400);
    }
  });

  async function requestRaw(path: string, init: RequestInit = {}) {
    const response = await fetch(`${baseUrl}${path}`, init);
    const text = await response.text();
    let body: unknown = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = text;
      }
    }
    return { response, body };
  }

  async function withKeyProvider(run: (provider: jest.Mock) => Promise<void>) {
    const config = app.get(ConfigService);
    const previousUrl = config.get<string>('AI_API_URL');
    config.set('AI_API_URL', 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
    const originalFetch = global.fetch;
    const provider = jest.fn().mockImplementation(async () => new Response(JSON.stringify({ models: [{ name: 'models/test-model' }] })));
    const fetchSpy = jest.spyOn(global, 'fetch').mockImplementation((input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      return url === 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1'
        ? provider(input, init)
        : originalFetch(input, init);
    });
    try {
      await run(provider);
    } finally {
      fetchSpy.mockRestore();
      config.set('AI_API_URL', previousUrl ?? '');
    }
  }

  async function request(path: string, init: RequestInit = {}) {
    const result = await requestRaw(path, init);
    // Las pruebas preexistentes crean actividades auxiliares para otros dominios.
    // Se publican directamente para mantener cada prueba enfocada; el ciclo real
    // borrador/publicación se verifica por separado usando requestRaw.
    if (
      path === '/api/teacher/activities' &&
      init.method === 'POST' &&
      result.response.status === 201 &&
      dataSource?.isInitialized
    ) {
      const id = (result.body as { id: number }).id;
      await dataSource.getRepository(Activity).update(id, { published: true });
    }
    return result;
  }

  function sessionHeaders(cookie: string) {
    return { Cookie: cookie };
  }

  function readSessionCookie(response: Response) {
    const cookie = response.headers.get('set-cookie');
    if (!cookie) throw new Error('El login no devolvió la cookie de sesión');
    return cookie.split(';')[0];
  }

  async function prepareRequiredEvidence(targetActivityId: number) {
    await dataSource.getRepository(Activity).update(targetActivityId, { published: true });
    const logbook = await request(`/api/student/activities/${targetActivityId}/logbook`, {
      method: 'PUT',
      headers: { ...sessionHeaders(student.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        initialIdeas: 'Ideas iniciales de prueba',
        prompts: 'Prompt registrado para la entrega',
        validationsAndDecisions: 'Validaciones y decisiones documentadas',
        finalReflection: 'Reflexión final documentada',
      }),
    });
    expect(logbook.response.status).toBe(200);
    const conversation = await request(
      `/api/student/activities/${targetActivityId}/ai-conversation`,
      {
        method: 'PUT',
        headers: { ...sessionHeaders(student.sessionCookie), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: [
            { role: 'student', content: 'Prompt obligatorio de prueba' },
            { role: 'ai', content: 'Respuesta obligatoria de prueba' },
          ],
        }),
      },
    );
    expect(conversation.response.status).toBe(200);
  }

  beforeAll(async () => {
    process.env.DATABASE_PATH = ':memory:';
    process.env.DATABASE_AUTOSAVE = 'false';
    process.env.DATABASE_SYNCHRONIZE = 'true';
    process.env.DEMO_SEED = 'true';
    process.env.JWT_SECRET = 'clave-exclusiva-para-pruebas-de-integracion';
    // Las pruebas nunca deben modificar variables ni desplegar el proyecto real de Vercel.
    process.env.VERCEL_AI_SYNC_ENABLED = 'false';
    process.env.DOCUMENT_STORAGE_PROVIDER = 'filesystem';
    // Las pruebas de integración deben ser deterministas y no enviar correos,
    // llamar proveedores IA ni publicar notificaciones push reales.
    process.env.MAIL_ENABLED = 'false';
    delete process.env.AI_API_URL;
    delete process.env.AI_API_KEY;
    delete process.env.AI_MODEL;
    delete process.env.VAPID_PUBLIC_KEY;
    delete process.env.VAPID_PRIVATE_KEY;
    delete process.env.VAPID_SUBJECT;

    const { AppModule } = await import('./app.module');
    app = await NestFactory.create(AppModule, { logger: false });
    configureApp(app, app.get(ConfigService));
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
    dataSource = app.get(DataSource);

    const teacherLogin = await request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'docente@unah.edu.hn', password: 'Docente123!' }),
    });
    const studentLogin = await request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'estudiante@unah.edu.hn', password: 'Estudiante123!' }),
    });
    const adminLogin = await request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'administrador@unah.edu.hn',
        password: 'Administrador123!',
      }),
    });
    admin = {
      ...(adminLogin.body as Omit<LoginResponse, 'sessionCookie'>),
      sessionCookie: readSessionCookie(adminLogin.response),
    };
    teacher = {
      ...(teacherLogin.body as Omit<LoginResponse, 'sessionCookie'>),
      sessionCookie: readSessionCookie(teacherLogin.response),
    };
    student = {
      ...(studentLogin.body as Omit<LoginResponse, 'sessionCookie'>),
      sessionCookie: readSessionCookie(studentLogin.response),
    };

    const classes = await request('/api/teacher/classes', {
      headers: sessionHeaders(teacher.sessionCookie),
    });
    classId = (classes.body as Array<{ id: number }>)[0].id;
    const activities = await request('/api/teacher/activities', {
      headers: sessionHeaders(teacher.sessionCookie),
    });
    activityId = (activities.body as Array<{ id: number }>)[0].id;
    await prepareRequiredEvidence(activityId);
  });

  afterAll(async () => {
    await app?.close();
    const restore = (key: string, value: string | undefined) => {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    };
    restore('DATABASE_PATH', previousEnvironment.databasePath);
    restore('DATABASE_AUTOSAVE', previousEnvironment.databaseAutosave);
    restore('DATABASE_SYNCHRONIZE', previousEnvironment.databaseSynchronize);
    restore('DEMO_SEED', previousEnvironment.demoSeed);
    restore('JWT_SECRET', previousEnvironment.jwtSecret);
    restore('DOCUMENT_STORAGE_PROVIDER', previousEnvironment.documentStorageProvider);
    restore('MAIL_ENABLED', previousEnvironment.mailEnabled);
    restore('AI_API_URL', previousEnvironment.aiApiUrl);
    restore('AI_API_KEY', previousEnvironment.aiApiKey);
    restore('AI_MODEL', previousEnvironment.aiModel);
    restore('VERCEL_AI_SYNC_ENABLED', previousEnvironment.vercelAiSyncEnabled);
    restore('VAPID_PUBLIC_KEY', previousEnvironment.vapidPublicKey);
    restore('VAPID_PRIVATE_KEY', previousEnvironment.vapidPrivateKey);
    restore('VAPID_SUBJECT', previousEnvironment.vapidSubject);
  });

  it('R4: protege endpoints y separa los roles en la API real', async () => {
    const anonymous = await request('/api/student/activities');
    expect(anonymous.response.status).toBe(401);

    const studentOnTeacherRoute = await request('/api/teacher/classes', {
      headers: sessionHeaders(student.sessionCookie),
    });
    expect(studentOnTeacherRoute.response.status).toBe(403);

    const invalidPhase = await request('/api/teacher/activities', {
      method: 'POST',
      headers: {
        ...sessionHeaders(teacher.sessionCookie),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        title: 'Actividad inválida',
        classId,
        dueDate: '2026-10-01',
        activityType: 'Ensayo',
        evaluationPhase: 'otra',
      }),
    });
    expect(invalidPhase.response.status).toBe(400);
  });

  it('crea una clase con nombre, sección, código y periodo académico', async () => {
    const created = await request('/api/teacher/classes', {
      method: 'POST',
      headers: {
        ...sessionHeaders(teacher.sessionCookie),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Tópicos Especiales y Avanzados',
        section: '1200',
        code: 'IS-901-QA',
        period: 'III PAC 2026',
      }),
    });

    expect(created.response.status).toBe(201);
    expect(created.body).toMatchObject({
      name: 'Tópicos Especiales y Avanzados',
      section: '1200',
      code: 'IS-901-QA',
      period: 'III PAC 2026',
    });
    expect(created.body).not.toHaveProperty('subject');

    const legacyPayload = await request('/api/teacher/classes', {
      method: 'POST',
      headers: {
        ...sessionHeaders(teacher.sessionCookie),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Clase con contrato anterior',
        subject: 'Asignatura anterior',
        code: 'OLD-CLASS-QA',
        period: 'III PAC 2026',
      }),
    });
    expect(legacyPayload.response.status).toBe(400);
  });

  it('entrega la sesión web en una cookie HttpOnly sin exponer el JWT en el cuerpo', async () => {
    const login = await request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'docente@unah.edu.hn', password: 'Docente123!' }),
    });

    expect(login.response.status).toBe(201);
    expect(login.body).not.toHaveProperty('accessToken');
    expect(login.response.headers.get('set-cookie')).toEqual(
      expect.stringContaining('teachtrace_session='),
    );
    expect(login.response.headers.get('set-cookie')).toEqual(expect.stringContaining('HttpOnly'));
    expect(login.response.headers.get('set-cookie')).toEqual(
      expect.stringContaining('SameSite=Strict'),
    );
    expect(login.response.headers.get('set-cookie')).toEqual(expect.stringContaining('Path=/api'));
  });

  it('consulta opcionalmente la sesión sin generar 401 para visitantes', async () => {
    const anonymous = await request('/api/auth/session');
    expect(anonymous.response.status).toBe(200);
    expect(anonymous.body).toEqual({ user: null });

    const authenticated = await request('/api/auth/session', {
      headers: sessionHeaders(teacher.sessionCookie),
    });
    expect(authenticated.response.status).toBe(200);
    expect(authenticated.body).toMatchObject({
      user: { email: 'docente@unah.edu.hn', role: 'teacher' },
    });
  });

  it('permite al administrador alternar de forma segura entre administrador y docente', async () => {
    expect(admin.user).toMatchObject({
      role: UserRole.ADMIN,
      roles: [UserRole.ADMIN, UserRole.TEACHER],
    });

    const teacherMode = await request('/api/auth/switch-role', {
      method: 'POST',
      headers: {
        ...sessionHeaders(admin.sessionCookie),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ role: UserRole.TEACHER }),
    });

    expect(teacherMode.response.status).toBe(201);
    expect(teacherMode.body).toMatchObject({
      user: {
        id: admin.user.id,
        role: UserRole.TEACHER,
        roles: [UserRole.ADMIN, UserRole.TEACHER],
      },
    });
    const teacherModeCookie = readSessionCookie(teacherMode.response);

    const teacherAccess = await request('/api/teacher/classes', {
      headers: sessionHeaders(teacherModeCookie),
    });
    expect(teacherAccess.response.status).toBe(200);

    const adminAccessWhileTeacher = await request('/api/admin/teachers', {
      headers: sessionHeaders(teacherModeCookie),
    });
    expect(adminAccessWhileTeacher.response.status).toBe(403);

    const adminMode = await request('/api/auth/switch-role', {
      method: 'POST',
      headers: {
        ...sessionHeaders(teacherModeCookie),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ role: UserRole.ADMIN }),
    });
    expect(adminMode.response.status).toBe(201);
    expect(adminMode.body).toMatchObject({ user: { role: UserRole.ADMIN } });

    const teacherEscalation = await request('/api/auth/switch-role', {
      method: 'POST',
      headers: {
        ...sessionHeaders(teacher.sessionCookie),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ role: UserRole.ADMIN }),
    });
    expect(teacherEscalation.response.status).toBe(403);
  });

  it('rechaza el inicio de sesión de un docente inactivo', async () => {
    const users = dataSource.getRepository(User);
    const authService = app.get(AuthService);
    await users.save(
      users.create({
        email: 'docente.inactivo@unah.edu.hn',
        name: 'Docente inactivo',
        passwordHash: await authService.hashPassword('DocenteInactivo123!'),
        role: UserRole.TEACHER,
        active: false,
      }),
    );

    const login = await request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'docente.inactivo@unah.edu.hn',
        password: 'DocenteInactivo123!',
      }),
    });
    expect(login.response.status).toBe(401);
  });

  it('rechaza y elimina la cookie de una sesión expirada', async () => {
    const login = await request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'docente@unah.edu.hn', password: 'Docente123!' }),
    });
    const cookie = readSessionCookie(login.response);
    const token = decodeURIComponent(cookie.slice(cookie.indexOf('=') + 1));
    const payload = await app.get(JwtService).verifyAsync<{ sid: string }>(token);
    await dataSource
      .getRepository(AuthSession)
      .update(payload.sid, { expiresAt: new Date(Date.now() - 1000) });

    const me = await request('/api/auth/me', { headers: sessionHeaders(cookie) });
    expect(me.response.status).toBe(401);
    expect(me.response.headers.get('set-cookie')).toEqual(
      expect.stringContaining('teachtrace_session='),
    );
  });

  it('limita ataques repetidos y responde 429 con Retry-After', async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const invalid = await request('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'ataque@unah.edu.hn', password: 'Incorrecta123!' }),
      });
      expect(invalid.response.status).toBe(401);
    }

    const blocked = await request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'ataque@unah.edu.hn', password: 'Incorrecta123!' }),
    });
    expect(blocked.response.status).toBe(429);
    expect(Number(blocked.response.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('matricula estudiantes en lote con nombre, crea cuentas nuevas y controla el acceso', async () => {
    const users = dataSource.getRepository(User);
    await users.save(
      users.create({
        email: 'estudiante.lote@unah.edu.hn',
        name: 'Estudiante de lote',
        passwordHash: 'no-utilizada-en-esta-prueba',
        role: UserRole.STUDENT,
        active: true,
      }),
    );
    const endpoint = `/api/teacher/classes/${classId}/enrollments/bulk`;
    const imported = await request(endpoint, {
      method: 'POST',
      headers: {
        ...sessionHeaders(teacher.sessionCookie),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        students: [
          { name: 'Estudiante de lote', email: ' ESTUDIANTE.LOTE@UNAH.EDU.HN ' },
          { name: 'Estudiante de lote', email: 'estudiante.lote@unah.edu.hn' },
          { name: 'Estudiante Demo', email: 'estudiante@unah.edu.hn' },
          { name: 'Cuenta importada', email: 'cuenta.inexistente@unah.edu.hn' },
        ],
      }),
    });

    expect(imported.response.status).toBe(201);
    expect(imported.body).toEqual({
      processedCount: 3,
      enrolledCount: 2,
      alreadyEnrolledCount: 1,
      createdAccountCount: 1,
      notificationFailedEmails: [
        'cuenta.inexistente@unah.edu.hn',
        'estudiante.lote@unah.edu.hn',
      ],
    });

    const importedAccount = await users.findOneByOrFail({
      email: 'cuenta.inexistente@unah.edu.hn',
    });
    expect(importedAccount).toMatchObject({
      name: 'Cuenta importada',
      role: UserRole.STUDENT,
      active: true,
      mustChangePassword: true,
    });

    const listed = await request('/api/teacher/classes', {
      headers: sessionHeaders(teacher.sessionCookie),
    });
    const updatedClass = (listed.body as Array<{
      id: number;
      students: Array<{ email: string }>;
    }>).find((academicClass) => academicClass.id === classId);
    expect(updatedClass?.students).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ email: 'estudiante.lote@unah.edu.hn' }),
        expect.objectContaining({
          email: 'cuenta.inexistente@unah.edu.hn',
          name: 'Cuenta importada',
        }),
      ]),
    );

    for (const students of [
      [],
      Array.from({ length: 501 }, (_, index) => ({
        name: `Estudiante ${index}`,
        email: `lote${index}@unah.edu.hn`,
      })),
      [{ email: 'sin.nombre@unah.edu.hn' }],
    ]) {
      const invalid = await request(endpoint, {
        method: 'POST',
        headers: {
          ...sessionHeaders(teacher.sessionCookie),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ students }),
      });
      expect(invalid.response.status).toBe(400);
    }

    const studentAttempt = await request(endpoint, {
      method: 'POST',
      headers: {
        ...sessionHeaders(student.sessionCookie),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        students: [{ name: 'Estudiante de lote', email: 'estudiante.lote@unah.edu.hn' }],
      }),
    });
    expect(studentAttempt.response.status).toBe(403);

    const anonymousAttempt = await request(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        students: [{ name: 'Estudiante de lote', email: 'estudiante.lote@unah.edu.hn' }],
      }),
    });
    expect(anonymousAttempt.response.status).toBe(401);
  });

  it('retira y permite rematricular a un estudiante sin borrar su cuenta ni su historial', async () => {
    const users = dataSource.getRepository(User);
    const enrollments = dataSource.getRepository(Enrollment);
    const authService = app.get(AuthService);
    const removableStudent = await users.save(users.create({
      email: 'estudiante.retiro@unah.edu.hn',
      name: 'Estudiante para retiro',
      passwordHash: await authService.hashPassword('EstudianteRetiro123!'),
      role: UserRole.STUDENT,
      active: true,
    }));
    const enrollmentEndpoint = `/api/teacher/classes/${classId}/enrollments`;
    const removeEndpoint = `${enrollmentEndpoint}/${removableStudent.id}`;

    const enrolled = await request(enrollmentEndpoint, {
      method: 'POST',
      headers: {
        ...sessionHeaders(teacher.sessionCookie),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: removableStudent.name,
        email: removableStudent.email,
      }),
    });
    expect(enrolled.response.status).toBe(201);
    const originalEnrollment = await enrollments.findOneByOrFail({
      academicClass: { id: classId },
      student: { id: removableStudent.id },
    });

    expect((await request(removeEndpoint, {
      method: 'DELETE',
      headers: sessionHeaders(student.sessionCookie),
    })).response.status).toBe(403);
    expect((await request(removeEndpoint, { method: 'DELETE' })).response.status).toBe(401);

    const removed = await request(removeEndpoint, {
      method: 'DELETE',
      headers: sessionHeaders(teacher.sessionCookie),
    });
    expect(removed.response.status).toBe(200);
    expect(removed.body).toMatchObject({
      removed: true,
      student: { id: removableStudent.id, email: removableStudent.email },
    });

    const inactiveEnrollment = await enrollments.findOneByOrFail({ id: originalEnrollment.id });
    expect(inactiveEnrollment.active).toBe(false);
    expect(await users.findOneBy({ id: removableStudent.id })).toMatchObject({
      email: removableStudent.email,
      active: true,
    });
    const classesAfterRemoval = await request('/api/teacher/classes', {
      headers: sessionHeaders(teacher.sessionCookie),
    });
    const updatedClass = (classesAfterRemoval.body as Array<{
      id: number;
      students: Array<{ id: number }>;
    }>).find((academicClass) => academicClass.id === classId);
    expect(updatedClass?.students).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: removableStudent.id })]),
    );
    expect((await request(removeEndpoint, {
      method: 'DELETE',
      headers: sessionHeaders(teacher.sessionCookie),
    })).response.status).toBe(404);

    const reenrolled = await request(enrollmentEndpoint, {
      method: 'POST',
      headers: {
        ...sessionHeaders(teacher.sessionCookie),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: removableStudent.name,
        email: removableStudent.email,
      }),
    });
    expect(reenrolled.response.status).toBe(201);
    const reactivatedEnrollment = await enrollments.findOneByOrFail({ id: originalEnrollment.id });
    expect(reactivatedEnrollment.active).toBe(true);

    // Restaurar el estado inactivo para no afectar las pruebas posteriores.
    expect((await request(removeEndpoint, {
      method: 'DELETE',
      headers: sessionHeaders(teacher.sessionCookie),
    })).response.status).toBe(200);
  });

  it('modifica la fecha en borrador y publicada, la muestra al estudiante y protege permisos y evidencia', async () => {
    const created = await requestRaw('/api/teacher/activities', {
      method: 'POST',
      headers: { ...sessionHeaders(teacher.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Actividad con fecha editable', classId, dueDate: '2028-02-20', activityType: 'Proyecto' }),
    });
    expect(created.response.status).toBe(201);
    const id = (created.body as { id: number }).id;
    const endpoint = `/api/teacher/activities/${id}/due-date`;
    const update = (body: unknown, cookie = teacher.sessionCookie) => request(endpoint, {
      method: 'PUT',
      headers: { ...sessionHeaders(cookie), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect((await update({ dueDate: '2028-02-29' })).response.status).toBe(200);
    expect(await dataSource.getRepository(Activity).findOneByOrFail({ id })).toMatchObject({
      dueDate: '2028-02-29', published: false,
    });

    const rubric = await request('/api/teacher/rubrics', {
      method: 'POST',
      headers: { ...sessionHeaders(teacher.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Rúbrica de fecha editable', criteria: buildCriteria() }),
    });
    expect(rubric.response.status).toBe(201);
    expect((await request(`/api/teacher/activities/${id}/rubric`, {
      method: 'PUT',
      headers: { ...sessionHeaders(teacher.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({ rubricId: (rubric.body as { id: number }).id }),
    })).response.status).toBe(200);
    expect((await request(`/api/teacher/activities/${id}/publish`, {
      method: 'PUT', headers: sessionHeaders(teacher.sessionCookie),
    })).response.status).toBe(200);
    await prepareRequiredEvidence(id);
    const logbookBefore = await dataSource.getRepository(Logbook).findOneByOrFail({
      student: { id: student.user.id }, activity: { id },
    });
    const saved = await update({ dueDate: '2028-03-01' });
    expect(saved.response.status).toBe(200);
    expect(saved.body).toEqual({ id, dueDate: '2028-03-01' });
    expect(await dataSource.getRepository(Activity).findOneByOrFail({ id })).toMatchObject({
      title: 'Actividad con fecha editable', dueDate: '2028-03-01', published: true,
    });
    const logbookAfter = await dataSource.getRepository(Logbook).findOneByOrFail({ id: logbookBefore.id });
    expect(logbookAfter.initialIdeas).toBe(logbookBefore.initialIdeas);
    expect(logbookAfter.updatedAt).toEqual(logbookBefore.updatedAt);
    for (const [path, cookie] of [
      ['/api/teacher/activities', teacher.sessionCookie],
      ['/api/student/activities?filter=all', student.sessionCookie],
    ]) {
      const listed = await request(path, { headers: sessionHeaders(cookie) });
      expect(listed.response.status).toBe(200);
      expect((listed.body as Array<{ id: number; dueDate: string }>).find((item) => item.id === id))
        .toMatchObject({ dueDate: '2028-03-01' });
    }

    for (const body of [{}, { dueDate: null }, { dueDate: '' }, { dueDate: '2026-02-29' },
      { dueDate: '2028-02-30' }, { dueDate: '2028-13-01' }, { dueDate: '2028-03-01T12:00:00Z' },
      { dueDate: '2028-03-02', published: false }]) {
      expect((await update(body)).response.status).toBe(400);
    }
    expect((await update({ dueDate: '2028-03-02' }, student.sessionCookie)).response.status).toBe(403);
    expect((await update({ dueDate: '2028-03-02' }, '')).response.status).toBe(401);
    const adminAsTeacher = await request('/api/auth/switch-role', {
      method: 'POST',
      headers: { ...sessionHeaders(admin.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: UserRole.TEACHER }),
    });
    expect(adminAsTeacher.response.status).toBe(201);
    expect((await update({ dueDate: '2028-03-02' }, readSessionCookie(adminAsTeacher.response))).response.status).toBe(404);
    expect(await dataSource.getRepository(Activity).findOneByOrFail({ id })).toMatchObject({
      dueDate: '2028-03-01', published: true,
    });
  });

  it('renombra actividades y guarda Word privado sin exponerlo al estudiante ni alterar su evidencia', async () => {
    const created = await request('/api/teacher/activities', {
      method: 'POST', headers: { ...sessionHeaders(teacher.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Actividad original con contexto', classId, dueDate: '2028-05-20', activityType: 'Proyecto' }),
    });
    expect(created.response.status).toBe(201);
    const id = (created.body as { id: number }).id;
    await prepareRequiredEvidence(id);
    const delivered = await request(`/api/student/activities/${id}/submission`, {
      method: 'PUT', headers: sessionHeaders(student.sessionCookie), body: buildSubmitForm(),
    });
    expect(delivered.response.status).toBe(200);
    const submissionBefore = await dataSource.getRepository(Submission).findOneOrFail({ where: { student: { id: student.user.id }, activity: { id } } });
    const titlePath = `/api/teacher/activities/${id}/title`;
    const renamed = await request(titlePath, {
      method: 'PUT', headers: { ...sessionHeaders(teacher.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '  Actividad con nombre corregido  ' }),
    });
    expect(renamed.response.status).toBe(200);
    expect(renamed.body).toEqual({ id, title: 'Actividad con nombre corregido' });
    for (const body of [{ title: '   ' }, { title: 'a'.repeat(161) }, { title: 'Intento', published: false }]) {
      expect((await request(titlePath, { method: 'PUT', headers: { ...sessionHeaders(teacher.sessionCookie), 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).response.status).toBe(400);
    }
    expect((await request(titlePath, { method: 'PUT', headers: { ...sessionHeaders(student.sessionCookie), 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Cambio estudiante' }) })).response.status).toBe(403);

    const secret = 'CONTEXTO_PRIVADO_QA_NO_VISIBLE_EN_ESTUDIANTES';
    const fileName = 'definicion-privada-del-docente.docx';
    const zip = new JSZip();
    zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
    zip.file('_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
    zip.file('word/document.xml', `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${secret}</w:t></w:r></w:p></w:body></w:document>`);
    const word = await zip.generateAsync({ type: 'nodebuffer' });
    const contextPath = `/api/teacher/activities/${id}/teacher-context`;
    const authorization = await request(`${contextPath}/upload`, {
      method: 'POST', headers: { ...sessionHeaders(teacher.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName, fileSize: word.length }),
    });
    expect(authorization.response.status).toBe(201);
    expect(authorization.body).toMatchObject({ mode: 'multipart' });
    const form = new FormData();
    form.set('file', new Blob([Uint8Array.from(word)], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), fileName);
    const saved = await request(contextPath, { method: 'PUT', headers: sessionHeaders(teacher.sessionCookie), body: form });
    expect(saved.response.status).toBe(200);
    expect(saved.body).toMatchObject({ document: { fileName, size: word.length } });
    expect(JSON.stringify(saved.body)).not.toContain(secret);
    const privateActivity = await dataSource.getRepository(Activity).findOneOrFail({ where: { id }, select: { id: true, teacherContextDocument: true } });
    expect(privateActivity.teacherContextDocument?.text).toBe(secret);
    const users = dataSource.getRepository(User);
    const otherEmail = 'otro.docente.contexto@unah.edu.hn';
    await users.save(users.create({ email: otherEmail, name: 'Otro docente de contexto', passwordHash: await app.get(AuthService).hashPassword('OtroDocenteContexto123!'), role: UserRole.TEACHER, active: true }));
    const otherLogin = await request('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: otherEmail, password: 'OtroDocenteContexto123!' }) });
    const otherCookie = readSessionCookie(otherLogin.response);
    for (const path of [contextPath, `${contextPath}/download`, `${contextPath}/file`]) {
      expect((await request(path, { headers: sessionHeaders(otherCookie) })).response.status).toBe(404);
    }
    expect((await request(titlePath, { method: 'PUT', headers: { ...sessionHeaders(otherCookie), 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Cambio ajeno' }) })).response.status).toBe(404);
    const defaultActivity = await dataSource.getRepository(Activity).findOneByOrFail({ id });
    expect(defaultActivity.teacherContextDocument).toBeUndefined();
    expect(defaultActivity).toMatchObject({ title: 'Actividad con nombre corregido', published: true, dueDate: '2028-05-20' });
    for (const [suffix, method] of [['', 'GET'], ['', 'PUT'], ['', 'DELETE'], ['/upload', 'POST'], ['/download', 'GET'], ['/file', 'GET']]) {
      const denied = await request(`${contextPath}${suffix}`, { method, headers: sessionHeaders(student.sessionCookie) });
      expect(denied.response.status).toBe(403);
    }
    for (const path of ['/api/student/activities?filter=all', `/api/student/activities/${id}/logbook`, `/api/student/activities/${id}/submission-status`, `/api/student/activities/${id}/ai-declaration`, `/api/student/activities/${id}/ai-conversation`]) {
      const result = await request(path, { headers: sessionHeaders(student.sessionCookie) });
      expect(result.response.status).toBe(200);
      for (const privateValue of [secret, fileName, 'teacherContextDocument', 'teacher-context/']) {
        expect(JSON.stringify(result.body)).not.toContain(privateValue);
      }
    }
    const logbook = await request(`/api/student/activities/${id}/logbook`, { headers: sessionHeaders(student.sessionCookie) });
    expect(logbook.body).toMatchObject({ activity: { title: 'Actividad con nombre corregido' } });
    const download = await request(`${contextPath}/file`, { headers: sessionHeaders(teacher.sessionCookie) });
    expect(download.response.status).toBe(200);
    expect(download.response.headers.get('content-disposition')).toContain(fileName);
    expect((await request(contextPath, { method: 'DELETE', headers: sessionHeaders(teacher.sessionCookie) })).response.status).toBe(200);
    expect((await request(contextPath, { headers: sessionHeaders(teacher.sessionCookie) })).body).toEqual({ document: null });
    const submissionAfter = await dataSource.getRepository(Submission).findOneByOrFail({ id: submissionBefore.id });
    expect(submissionAfter).toMatchObject({
      status: submissionBefore.status, evaluationStatus: submissionBefore.evaluationStatus,
      submittedAt: submissionBefore.submittedAt, fileStorageKey: submissionBefore.fileStorageKey,
      aiStrengths: submissionBefore.aiStrengths, feedback: submissionBefore.feedback,
    });
  });

  it('asocia resultados de aprendizaje con validación, persistencia y permisos', async () => {
    const endpoint = `/api/teacher/activities/${activityId}/learning-outcomes`;
    const update = await request(endpoint, {
      method: 'PUT',
      headers: {
        ...sessionHeaders(teacher.sessionCookie),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        learningOutcomes: ['  Analiza evidencia académica  ', 'Argumenta decisiones'],
      }),
    });
    expect(update.response.status).toBe(200);
    expect(update.body).toMatchObject({
      learningOutcomes: ['Analiza evidencia académica', 'Argumenta decisiones'],
    });

    const persisted = await request('/api/teacher/activities', {
      headers: sessionHeaders(teacher.sessionCookie),
    });
    const persistedActivity = (persisted.body as Array<{ id: number; learningOutcomes: string[] }>).find(
      (activity) => activity.id === activityId,
    );
    expect(persistedActivity?.learningOutcomes).toEqual([
      'Analiza evidencia académica',
      'Argumenta decisiones',
    ]);

    for (const learningOutcomes of [
      [],
      ['   '],
      Array.from({ length: 21 }, (_, index) => `Resultado ${index}`),
      ['a'.repeat(501)],
    ]) {
      const invalid = await request(endpoint, {
        method: 'PUT',
        headers: {
          ...sessionHeaders(teacher.sessionCookie),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ learningOutcomes }),
      });
      expect(invalid.response.status).toBe(400);
    }

    const maximum = await request(endpoint, {
      method: 'PUT',
      headers: {
        ...sessionHeaders(teacher.sessionCookie),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ learningOutcomes: ['a'.repeat(500)] }),
    });
    expect(maximum.response.status).toBe(200);

    const users = dataSource.getRepository(User);
    const authService = app.get(AuthService);
    await users.save(
      users.create({
        email: 'otro.docente.resultados@unah.edu.hn',
        name: 'Otro docente',
        passwordHash: await authService.hashPassword('OtroDocente123!'),
        role: UserRole.TEACHER,
        active: true,
      }),
    );
    const otherTeacherLogin = await request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'otro.docente.resultados@unah.edu.hn',
        password: 'OtroDocente123!',
      }),
    });
    const otherTeacherCookie = readSessionCookie(otherTeacherLogin.response);
    const otherTeacher = await request(endpoint, {
      method: 'PUT',
      headers: {
        ...sessionHeaders(otherTeacherCookie),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ learningOutcomes: ['Intento no autorizado'] }),
    });
    expect(otherTeacher.response.status).toBe(404);

    const studentAttempt = await request(endpoint, {
      method: 'PUT',
      headers: {
        ...sessionHeaders(student.sessionCookie),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ learningOutcomes: ['Intento de estudiante'] }),
    });
    expect(studentAttempt.response.status).toBe(403);

    const anonymousAttempt = await request(endpoint, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ learningOutcomes: ['Intento anónimo'] }),
    });
    expect(anonymousAttempt.response.status).toBe(401);
  });

  it('crea y normaliza rúbricas válidas y rechaza estructuras inválidas o no autorizadas', async () => {
    const endpoint = '/api/teacher/rubrics';
    const criteria = () =>
      Array.from({ length: 7 }, (_, index) => ({
        name: `  Criterio QA ${index + 1}  `,
        dimension: `  Dimensión QA ${index + 1}  `,
        descriptors: {
          level1: '  Nivel inicial  ',
          level2: '  Nivel básico  ',
          level3: '  Nivel competente  ',
          level4: '  Nivel avanzado  ',
        },
      }));
    const validInput = { name: '  Rúbrica de validación QA  ', criteria: criteria() };
    const create = (body: unknown, cookie = teacher.sessionCookie) =>
      request(endpoint, {
        method: 'POST',
        headers: { ...sessionHeaders(cookie), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

    const created = await create(validInput);
    expect(created.response.status).toBe(201);
    expect(created.body).toEqual(expect.objectContaining({
      name: 'Rúbrica de validación QA',
      criteria: expect.arrayContaining([
        {
          name: 'Criterio QA 1',
          dimension: 'Dimensión QA 1',
          descriptors: {
            level1: 'Nivel inicial',
            level2: 'Nivel básico',
            level3: 'Nivel competente',
            level4: 'Nivel avanzado',
          },
        },
      ]),
    }));

    const persisted = await request(endpoint, {
      headers: sessionHeaders(teacher.sessionCookie),
    });
    const persistedRubric = (persisted.body as Array<{
      id: number;
      name: string;
      criteria: Array<{ name: string; dimension: string }>;
    }>).find((rubric) => rubric.id === (created.body as { id: number }).id);
    expect(persistedRubric).toEqual(expect.objectContaining({
      name: 'Rúbrica de validación QA',
      criteria: expect.arrayContaining([
        expect.objectContaining({ name: 'Criterio QA 1', dimension: 'Dimensión QA 1' }),
      ]),
    }));

    const tooManyCriteria = {
      name: 'Demasiados criterios',
      criteria: Array.from({ length: 21 }, (_, index) => ({
        name: `Criterio límite ${index + 1}`,
        dimension: `Dimensión límite ${index + 1}`,
        descriptors: {
          level1: 'Inicial', level2: 'Básico', level3: 'Competente', level4: 'Avanzado',
        },
      })),
    };
    const duplicateDimension = { name: 'Dimensión duplicada', criteria: criteria() };
    duplicateDimension.criteria[1].dimension = '  DIMENSIÓN QA 1  ';
    const duplicateCriterion = { name: 'Criterio duplicado', criteria: criteria() };
    duplicateCriterion.criteria[1].name = '  CRITERIO QA 1  ';
    const whitespaceOnly = {
      name: '   ',
      criteria: Array.from({ length: 7 }, () => ({
        name: '   ',
        dimension: '   ',
        descriptors: { level1: '   ', level2: '   ', level3: '   ', level4: '   ' },
      })),
    };
    const missingDescriptor = { name: 'Descriptor faltante', criteria: criteria() };
    delete (missingDescriptor.criteria[0].descriptors as { level4?: string }).level4;
    const longDescriptor = { name: 'Descriptor extenso', criteria: criteria() };
    longDescriptor.criteria[0].descriptors.level1 = 'a'.repeat(1001);
    const duplicateDescriptors = { name: 'Descriptores duplicados', criteria: criteria() };
    duplicateDescriptors.criteria[0].descriptors.level2 = '  NIVEL INICIAL  ';
    const incorrectDescriptorType = { name: 'Descriptor con tipo inválido', criteria: criteria() };
    (incorrectDescriptorType.criteria[0].descriptors as unknown as Record<string, unknown>).level1 = 1;
    const additionalLevel = { name: 'Nivel adicional', criteria: criteria() };
    (additionalLevel.criteria[0].descriptors as unknown as Record<string, unknown>).level5 =
      'Nivel no permitido';

    for (const invalidInput of [
      tooManyCriteria,
      duplicateDimension,
      duplicateCriterion,
      whitespaceOnly,
      missingDescriptor,
      longDescriptor,
      duplicateDescriptors,
      incorrectDescriptorType,
      additionalLevel,
    ]) {
      expect((await create(invalidInput)).response.status).toBe(400);
    }

    expect((await create(validInput, student.sessionCookie)).response.status).toBe(403);
    expect((await create(validInput, '')).response.status).toBe(401);
  });

  it('asocia, sustituye y protege la reutilización de rúbricas mediante el endpoint real', async () => {
    const criteria = (prefix: string) =>
      Array.from({ length: 7 }, (_, index) => ({
        name: `${prefix} criterio ${index + 1}`,
        dimension: `${prefix} dimensión ${index + 1}`,
        descriptors: {
          level1: 'Nivel inicial',
          level2: 'Nivel básico',
          level3: 'Nivel competente',
          level4: 'Nivel avanzado',
        },
      }));
    const createActivity = async (cookie: string, ownedClassId: number, title: string) =>
      request('/api/teacher/activities', {
        method: 'POST',
        headers: { ...sessionHeaders(cookie), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          classId: ownedClassId,
          dueDate: '2026-12-15',
          activityType: 'Proyecto',
          evaluationPhase: 'pilot',
        }),
      });
    const createRubric = async (cookie: string, name: string) =>
      request('/api/teacher/rubrics', {
        method: 'POST',
        headers: { ...sessionHeaders(cookie), 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, criteria: criteria(name) }),
      });
    const associate = (cookie: string, targetActivityId: number | string, rubricId: unknown) =>
      request(`/api/teacher/activities/${targetActivityId}/rubric`, {
        method: 'PUT',
        headers: { ...sessionHeaders(cookie), 'Content-Type': 'application/json' },
        body: JSON.stringify({ rubricId }),
      });

    const firstActivity = await createActivity(teacher.sessionCookie, classId, 'Actividad con rúbrica');
    const secondActivity = await createActivity(
      teacher.sessionCookie,
      classId,
      'Actividad para comprobar reutilización',
    );
    const firstRubric = await createRubric(teacher.sessionCookie, 'Rúbrica asociable A');
    const replacementRubric = await createRubric(teacher.sessionCookie, 'Rúbrica asociable B');
    const creationRubric = await createRubric(
      teacher.sessionCookie,
      'Rúbrica asociada durante la creación',
    );
    const firstActivityId = (firstActivity.body as { id: number }).id;
    const secondActivityId = (secondActivity.body as { id: number }).id;
    const firstRubricId = (firstRubric.body as { id: number }).id;
    const replacementRubricId = (replacementRubric.body as { id: number }).id;
    const creationRubricId = (creationRubric.body as { id: number }).id;

    const createdWithRubric = await request('/api/teacher/activities', {
      method: 'POST',
      headers: {
        ...sessionHeaders(teacher.sessionCookie),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        title: 'Actividad configurada en un solo paso',
        classId,
        dueDate: '2026-12-20',
        activityType: 'Proyecto',
        rubricId: creationRubricId,
        agentInstructions: '  Prioriza la justificación y el contraste de fuentes.  ',
      }),
    });
    expect(createdWithRubric.response.status).toBe(201);
    expect(createdWithRubric.body).toMatchObject({
      rubric: { id: creationRubricId },
      agentInstructions: 'Prioriza la justificación y el contraste de fuentes.',
    });
    expect(createdWithRubric.body).not.toHaveProperty('evaluationPhase');

    const validAssociation = await associate(
      teacher.sessionCookie,
      firstActivityId,
      firstRubricId,
    );
    expect(validAssociation.response.status).toBe(200);
    expect(validAssociation.body).toMatchObject({ rubric: { id: firstRubricId } });

    const idempotentAssociation = await associate(
      teacher.sessionCookie,
      firstActivityId,
      firstRubricId,
    );
    expect(idempotentAssociation.response.status).toBe(200);

    const persisted = await request('/api/teacher/activities', {
      headers: sessionHeaders(teacher.sessionCookie),
    });
    expect(
      (persisted.body as Array<{ id: number; rubric: { id: number } | null }>).find(
        (item) => item.id === firstActivityId,
      )?.rubric?.id,
    ).toBe(firstRubricId);

    const replacement = await associate(
      teacher.sessionCookie,
      firstActivityId,
      replacementRubricId,
    );
    expect(replacement.response.status).toBe(200);
    expect(replacement.body).toMatchObject({ rubric: { id: replacementRubricId } });

    const listedRubrics = await request('/api/teacher/rubrics', {
      headers: sessionHeaders(teacher.sessionCookie),
    });
    const rubricAssociations = listedRubrics.body as Array<{ id: number; activityId: number | null }>;
    expect(rubricAssociations.find((item) => item.id === firstRubricId)?.activityId).toBeNull();
    expect(rubricAssociations.find((item) => item.id === replacementRubricId)?.activityId).toBe(
      firstActivityId,
    );

    const reused = await associate(
      teacher.sessionCookie,
      secondActivityId,
      replacementRubricId,
    );
    expect(reused.response.status).toBe(409);
    const afterConflict = await request('/api/teacher/activities', {
      headers: sessionHeaders(teacher.sessionCookie),
    });
    const activitiesAfterConflict = afterConflict.body as Array<{
      id: number;
      rubric: { id: number } | null;
    }>;
    expect(activitiesAfterConflict.find((item) => item.id === firstActivityId)?.rubric?.id).toBe(
      replacementRubricId,
    );
    expect(activitiesAfterConflict.find((item) => item.id === secondActivityId)?.rubric).toBeNull();

    expect((await associate(teacher.sessionCookie, 'invalida', firstRubricId)).response.status).toBe(
      400,
    );
    for (const invalidRubricId of [0, -1, 1.5, '1']) {
      expect(
        (await associate(teacher.sessionCookie, secondActivityId, invalidRubricId)).response.status,
      ).toBe(400);
    }

    const users = dataSource.getRepository(User);
    const authService = app.get(AuthService);
    await users.save(
      users.create({
        email: 'docente.ajeno.rubricas@unah.edu.hn',
        name: 'Docente ajeno de rúbricas',
        passwordHash: await authService.hashPassword('DocenteAjeno123!'),
        role: UserRole.TEACHER,
        active: true,
      }),
    );
    const otherLogin = await request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'docente.ajeno.rubricas@unah.edu.hn',
        password: 'DocenteAjeno123!',
      }),
    });
    const otherCookie = readSessionCookie(otherLogin.response);
    const otherClass = await request('/api/teacher/classes', {
      method: 'POST',
      headers: { ...sessionHeaders(otherCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Clase de otro docente',
        section: '1500',
        code: 'AJ-01',
        period: '2026-III',
      }),
    });
    const otherActivity = await createActivity(
      otherCookie,
      (otherClass.body as { id: number }).id,
      'Actividad ajena',
    );
    const otherRubric = await createRubric(otherCookie, 'Rúbrica ajena');

    expect(
      (
        await associate(
          teacher.sessionCookie,
          (otherActivity.body as { id: number }).id,
          firstRubricId,
        )
      ).response.status,
    ).toBe(404);
    expect(
      (
        await associate(
          teacher.sessionCookie,
          secondActivityId,
          (otherRubric.body as { id: number }).id,
        )
      ).response.status,
    ).toBe(404);

    expect((await associate(student.sessionCookie, secondActivityId, firstRubricId)).response.status).toBe(
      403,
    );
    expect((await associate('', secondActivityId, firstRubricId)).response.status).toBe(401);
  });

  it('mantiene la actividad en borrador hasta que el docente la publica con rúbrica', async () => {
    const created = await requestRaw('/api/teacher/activities', {
      method: 'POST',
      headers: { ...sessionHeaders(teacher.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: `Actividad borrador ${Date.now()}`,
        classId,
        dueDate: '2026-12-30',
        activityType: 'Ensayo',
        evaluationPhase: 'pilot',
      }),
    });
    expect(created.response.status).toBe(201);
    expect(created.body).toMatchObject({ published: false });
    const draftId = (created.body as { id: number }).id;

    const hidden = await request('/api/student/activities?filter=all', {
      headers: sessionHeaders(student.sessionCookie),
    });
    expect((hidden.body as Array<{ id: number }>).some((item) => item.id === draftId)).toBe(false);

    const rejected = await request(`/api/teacher/activities/${draftId}/publish`, {
      method: 'PUT',
      headers: sessionHeaders(teacher.sessionCookie),
    });
    expect(rejected.response.status).toBe(400);

    const rubric = await request('/api/teacher/rubrics', {
      method: 'POST',
      headers: { ...sessionHeaders(teacher.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: `Rúbrica publicación ${Date.now()}`, criteria: buildCriteria() }),
    });
    await request(`/api/teacher/activities/${draftId}/rubric`, {
      method: 'PUT',
      headers: { ...sessionHeaders(teacher.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({ rubricId: (rubric.body as { id: number }).id }),
    });
    const published = await request(`/api/teacher/activities/${draftId}/publish`, {
      method: 'PUT',
      headers: sessionHeaders(teacher.sessionCookie),
    });
    expect(published.response.status).toBe(200);
    expect(published.body).toMatchObject({ published: true });

    const visible = await request('/api/student/activities?filter=all', {
      headers: sessionHeaders(student.sessionCookie),
    });
    expect((visible.body as Array<{ id: number }>).some((item) => item.id === draftId)).toBe(true);
  });

  it('permite al docente eliminar una actividad sin avances y protege la evidencia existente', async () => {
    const created = await requestRaw('/api/teacher/activities', {
      method: 'POST',
      headers: { ...sessionHeaders(teacher.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: `Actividad para eliminar ${Date.now()}`,
        classId,
        dueDate: '2026-12-29',
        activityType: 'Ensayo',
        evaluationPhase: 'pilot',
      }),
    });
    const removableId = (created.body as { id: number }).id;
    const rubric = await request('/api/teacher/rubrics', {
      method: 'POST',
      headers: { ...sessionHeaders(teacher.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: `Rúbrica reutilizable ${Date.now()}`,
        criteria: buildCriteria(),
      }),
    });
    const reusableRubricId = (rubric.body as { id: number }).id;
    await request(`/api/teacher/activities/${removableId}/rubric`, {
      method: 'PUT',
      headers: { ...sessionHeaders(teacher.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({ rubricId: reusableRubricId }),
    });

    const forbiddenForStudent = await request(`/api/teacher/activities/${removableId}`, {
      method: 'DELETE',
      headers: sessionHeaders(student.sessionCookie),
    });
    expect(forbiddenForStudent.response.status).toBe(403);

    const removed = await request(`/api/teacher/activities/${removableId}`, {
      method: 'DELETE',
      headers: sessionHeaders(teacher.sessionCookie),
    });
    expect(removed.response.status).toBe(200);
    expect(removed.body).toEqual({ id: removableId, deleted: true });

    const persisted = await dataSource.getRepository(Activity).findOneBy({ id: removableId });
    expect(persisted).toBeNull();
    const rubrics = await request('/api/teacher/rubrics', {
      headers: sessionHeaders(teacher.sessionCookie),
    });
    expect(rubrics.body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: reusableRubricId, activityId: null }),
      ]),
    );

    const protectedActivity = await request(`/api/teacher/activities/${activityId}`, {
      method: 'DELETE',
      headers: sessionHeaders(teacher.sessionCookie),
    });
    expect(protectedActivity.response.status).toBe(409);
    expect(protectedActivity.body).toMatchObject({
      message: expect.stringContaining('avances o entregas'),
    });
  });

  it('valida, normaliza y persiste el nombre de la herramienta de IA', async () => {
    const draftActivity = await request('/api/teacher/activities', {
      method: 'POST',
      headers: { ...sessionHeaders(teacher.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Actividad para declaración en borrador',
        classId,
        dueDate: '2026-12-20',
        activityType: 'Ensayo',
        evaluationPhase: 'pilot',
      }),
    });
    expect(draftActivity.response.status).toBe(201);
    const draftActivityId = (draftActivity.body as { id: number }).id;
    await prepareRequiredEvidence(draftActivityId);
    const endpoint = `/api/student/activities/${draftActivityId}/ai-declaration`;
    const validDeclaration = {
      toolName: '  Claude  ',
      usageLevel: 2,
      purpose: '  Contrastar fuentes  ',
      promptSummary: '  Comparar argumentos  ',
    };

    const updated = await request(endpoint, {
      method: 'PUT',
      headers: { ...sessionHeaders(student.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify(validDeclaration),
    });
    expect(updated.response.status).toBe(200);
    expect(updated.body).toMatchObject({
      toolName: 'Claude',
      purpose: 'Contrastar fuentes',
      promptSummary: 'Comparar argumentos',
    });

    for (const toolName of ['', '   ', 'a'.repeat(121), 42]) {
      const invalid = await request(endpoint, {
        method: 'PUT',
        headers: { ...sessionHeaders(student.sessionCookie), 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...validDeclaration, toolName }),
      });
      expect(invalid.response.status).toBe(400);
    }

    const missing = await request(endpoint, {
      method: 'PUT',
      headers: { ...sessionHeaders(student.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        usageLevel: 2,
        purpose: 'Contrastar fuentes',
        promptSummary: 'Comparar argumentos',
      }),
    });
    expect(missing.response.status).toBe(400);

    const invalidSubmission = new FormData();
    invalidSubmission.set('productText', 'Producto sin herramienta declarada');
    invalidSubmission.set('productUrl', '');
    invalidSubmission.set('toolName', '   ');
    invalidSubmission.set('usageLevel', '2');
    invalidSubmission.set('purpose', 'Contrastar fuentes');
    invalidSubmission.set('promptSummary', 'Comparar argumentos');
    const rejectedSubmission = await request(
      `/api/student/activities/${draftActivityId}/submission`,
      {
        method: 'PUT',
        headers: sessionHeaders(student.sessionCookie),
        body: invalidSubmission,
      },
    );
    expect(rejectedSubmission.response.status).toBe(400);

    const teacherAttempt = await request(endpoint, {
      method: 'PUT',
      headers: { ...sessionHeaders(teacher.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify(validDeclaration),
    });
    expect(teacherAttempt.response.status).toBe(403);
    const anonymousAttempt = await request(endpoint, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(validDeclaration),
    });
    expect(anonymousAttempt.response.status).toBe(401);

    const persisted = await dataSource.getRepository(AiDeclaration).findOneOrFail({
      where: { student: { id: student.user.id }, activity: { id: draftActivityId } },
    });
    expect(persisted.toolName).toBe('Claude');
  });

  it('exige y persiste un nivel declarado válido sin coerciones inseguras', async () => {
    const draftActivity = await request('/api/teacher/activities', {
      method: 'POST',
      headers: { ...sessionHeaders(teacher.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Actividad para niveles de IA',
        classId,
        dueDate: '2026-12-21',
        activityType: 'Proyecto',
        evaluationPhase: 'pilot',
      }),
    });
    expect(draftActivity.response.status).toBe(201);
    const draftActivityId = (draftActivity.body as { id: number }).id;
    await prepareRequiredEvidence(draftActivityId);
    const endpoint = `/api/student/activities/${draftActivityId}/ai-declaration`;
    const declaration = {
      toolName: 'Claude',
      purpose: 'Contrastar fuentes',
      promptSummary: 'Comparar argumentos',
    };

    const initial = await request(endpoint, {
      headers: sessionHeaders(student.sessionCookie),
    });
    expect(initial.response.status).toBe(200);
    expect(initial.body).toMatchObject({ usageLevel: null, updatedAt: null });

    for (const usageLevel of [1, 2, 3]) {
      const updated = await request(endpoint, {
        method: 'PUT',
        headers: { ...sessionHeaders(student.sessionCookie), 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...declaration, usageLevel }),
      });
      expect(updated.response.status).toBe(200);
      expect(updated.body).toMatchObject({ usageLevel });

      const persisted = await dataSource.getRepository(AiDeclaration).findOneOrFail({
        where: { student: { id: student.user.id }, activity: { id: draftActivityId } },
      });
      expect(persisted.usageLevel).toBe(usageLevel);
    }

    for (const usageLevel of [undefined, null, 0, 4, 1.5, true, false, '2']) {
      const invalid = await request(endpoint, {
        method: 'PUT',
        headers: { ...sessionHeaders(student.sessionCookie), 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...declaration, usageLevel }),
      });
      expect(invalid.response.status).toBe(400);
    }

    const unchanged = await dataSource.getRepository(AiDeclaration).findOneOrFail({
      where: { student: { id: student.user.id }, activity: { id: draftActivityId } },
    });
    expect(unchanged.usageLevel).toBe(3);

    const teacherAttempt = await request(endpoint, {
      method: 'PUT',
      headers: { ...sessionHeaders(teacher.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...declaration, usageLevel: 2 }),
    });
    expect(teacherAttempt.response.status).toBe(403);
    const anonymousAttempt = await request(endpoint, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...declaration, usageLevel: 2 }),
    });
    expect(anonymousAttempt.response.status).toBe(401);

    const users = dataSource.getRepository(User);
    const authService = app.get(AuthService);
    await users.save(
      users.create({
        email: 'estudiante.sin.matricula.nivel@unah.edu.hn',
        name: 'Estudiante sin matrícula',
        passwordHash: await authService.hashPassword('SinMatricula123!'),
        role: UserRole.STUDENT,
        active: true,
      }),
    );
    const unenrolledLogin = await request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'estudiante.sin.matricula.nivel@unah.edu.hn',
        password: 'SinMatricula123!',
      }),
    });
    const unenrolledCookie = readSessionCookie(unenrolledLogin.response);
    const unenrolledAttempt = await request(endpoint, {
      method: 'PUT',
      headers: { ...sessionHeaders(unenrolledCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...declaration, usageLevel: 2 }),
    });
    expect(unenrolledAttempt.response.status).toBe(404);

    for (const usageLevel of ['1', '2', '3']) {
      const form = new FormData();
      form.set('productText', `Producto con nivel ${usageLevel}`);
      form.set('productUrl', '');
      form.set('toolName', declaration.toolName);
      form.set('usageLevel', usageLevel);
      form.set('purpose', declaration.purpose);
      form.set('promptSummary', declaration.promptSummary);
      form.set('file', new Blob(['%PDF-1.7\nnivel'], { type: 'application/pdf' }), 'nivel.pdf');
      const submitted = await request(
        `/api/student/activities/${draftActivityId}/submission`,
        {
          method: 'PUT',
          headers: sessionHeaders(student.sessionCookie),
          body: form,
        },
      );
      expect(submitted.response.status).toBe(200);

      const persisted = await dataSource.getRepository(AiDeclaration).findOneOrFail({
        where: { student: { id: student.user.id }, activity: { id: draftActivityId } },
      });
      expect(persisted.usageLevel).toBe(Number(usageLevel));
    }
  });

  it('valida y muestra un propósito normalizado de forma consistente', async () => {
    const draftActivity = await request('/api/teacher/activities', {
      method: 'POST',
      headers: { ...sessionHeaders(teacher.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Actividad para propósito de IA',
        classId,
        dueDate: '2026-12-22',
        activityType: 'Investigación',
        evaluationPhase: 'pilot',
      }),
    });
    expect(draftActivity.response.status).toBe(201);
    const draftActivityId = (draftActivity.body as { id: number }).id;
    await prepareRequiredEvidence(draftActivityId);
    const endpoint = `/api/student/activities/${draftActivityId}/ai-declaration`;
    const declaration = {
      toolName: 'Claude',
      usageLevel: 2,
      promptSummary: 'Consultas para contrastar argumentos',
    };
    const updatePurpose = (cookie: string, purpose: unknown) =>
      request(endpoint, {
        method: 'PUT',
        headers: { ...sessionHeaders(cookie), 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...declaration, purpose }),
      });

    const paragraphs = 'Primer párrafo del propósito.\n\nSegundo párrafo con contexto.';
    const created = await updatePurpose(student.sessionCookie, `  ${paragraphs}  `);
    expect(created.response.status).toBe(200);
    expect(created.body).toMatchObject({ purpose: paragraphs });

    const updated = await updatePurpose(
      student.sessionCookie,
      'Propósito actualizado durante el trabajo',
    );
    expect(updated.response.status).toBe(200);
    expect(updated.body).toMatchObject({ purpose: 'Propósito actualizado durante el trabajo' });

    const maximumPurpose = 'a'.repeat(5000);
    const maximum = await updatePurpose(student.sessionCookie, maximumPurpose);
    expect(maximum.response.status).toBe(200);
    expect((maximum.body as { purpose: string }).purpose).toHaveLength(5000);

    for (const purpose of [undefined, null, '', '   ', 42, 'a'.repeat(5001)]) {
      const invalid = await updatePurpose(student.sessionCookie, purpose);
      expect(invalid.response.status).toBe(400);
    }

    const unchanged = await dataSource.getRepository(AiDeclaration).findOneOrFail({
      where: { student: { id: student.user.id }, activity: { id: draftActivityId } },
    });
    expect(unchanged.purpose).toBe(maximumPurpose);

    expect((await updatePurpose(teacher.sessionCookie, paragraphs)).response.status).toBe(403);
    expect((await updatePurpose('', paragraphs)).response.status).toBe(401);

    const users = dataSource.getRepository(User);
    const authService = app.get(AuthService);
    await users.save(
      users.create({
        email: 'estudiante.sin.matricula.proposito@unah.edu.hn',
        name: 'Estudiante sin matrícula para propósito',
        passwordHash: await authService.hashPassword('SinMatricula123!'),
        role: UserRole.STUDENT,
        active: true,
      }),
    );
    const unenrolledLogin = await request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'estudiante.sin.matricula.proposito@unah.edu.hn',
        password: 'SinMatricula123!',
      }),
    });
    const unenrolledCookie = readSessionCookie(unenrolledLogin.response);
    expect((await updatePurpose(unenrolledCookie, paragraphs)).response.status).toBe(404);

    const independentPurpose = 'Propósito guardado antes de la entrega';
    const independent = await updatePurpose(student.sessionCookie, `  ${independentPurpose}  `);
    expect(independent.response.status).toBe(200);
    const declarationBeforeSubmission = await dataSource
      .getRepository(AiDeclaration)
      .findOneOrFail({
        where: { student: { id: student.user.id }, activity: { id: draftActivityId } },
      });
    expect(declarationBeforeSubmission.purpose).toBe(independentPurpose);

    const submittedPurpose = 'Apoyar la comparación de fuentes.\n\nDocumentar contraargumentos.';
    const form = new FormData();
    form.set('productText', 'Producto académico con propósito declarado');
    form.set('productUrl', '');
    form.set('toolName', declaration.toolName);
    form.set('usageLevel', String(declaration.usageLevel));
    form.set('purpose', `  ${submittedPurpose}  `);
    form.set('promptSummary', declaration.promptSummary);
    form.set('file', new Blob(['%PDF-1.7\nproposito'], { type: 'application/pdf' }), 'proposito.pdf');
    const submitted = await request(
      `/api/student/activities/${draftActivityId}/submission`,
      {
        method: 'PUT',
        headers: sessionHeaders(student.sessionCookie),
        body: form,
      },
    );
    expect(submitted.response.status).toBe(200);

    const declarationAfterSubmission = await dataSource
      .getRepository(AiDeclaration)
      .findOneOrFail({
        where: { student: { id: student.user.id }, activity: { id: draftActivityId } },
      });
    expect(declarationAfterSubmission.id).toBe(declarationBeforeSubmission.id);
    expect(declarationAfterSubmission.purpose).toBe(submittedPurpose);

    const submissions = await request(
      `/api/teacher/activities/${draftActivityId}/submissions`,
      { headers: sessionHeaders(teacher.sessionCookie) },
    );
    expect(submissions.response.status).toBe(200);
    const teacherSubmissionId = (submissions.body as Array<{ id: number }>)[0].id;
    const detail = await request(`/api/teacher/submissions/${teacherSubmissionId}`, {
      headers: sessionHeaders(teacher.sessionCookie),
    });
    expect(detail.response.status).toBe(200);
    expect(detail.body).toMatchObject({
      aiDeclaration: { purpose: submittedPurpose },
    });
  });

  it('ejecuta el flujo base con matrícula, rúbrica, bitácora, declaración y archivo', async () => {
    const teacherActivities = await request('/api/teacher/activities', {
      headers: sessionHeaders(teacher.sessionCookie),
    });
    const configuredActivity = (teacherActivities.body as Array<{
      id: number;
      rubric: { criteria: unknown[] };
    }>).find((activity) => activity.id === activityId)!;
    expect(configuredActivity).toBeDefined();
    expect(configuredActivity.rubric.criteria).toHaveLength(7);

    const studentActivities = await request('/api/student/activities', {
      headers: sessionHeaders(student.sessionCookie),
    });
    expect(
      (studentActivities.body as Array<{ id: number }>).some((activity) => activity.id === activityId),
    ).toBe(true);

    const logbook = await request(`/api/student/activities/${activityId}/logbook`, {
      method: 'PUT',
      headers: {
        ...sessionHeaders(student.sessionCookie),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        initialIdeas: 'Ideas propias del estudiante autenticado',
        prompts: 'Prompt de contraste',
        validationsAndDecisions: 'Validó las fuentes antes de decidir',
        finalReflection: 'Reflexión final',
      }),
    });
    expect(logbook.response.status).toBe(200);

    const form = new FormData();
    form.set('productText', 'Producto académico integrado');
    form.set('productUrl', '');
    form.set('toolName', 'ChatGPT');
    form.set('usageLevel', '2');
    form.set('purpose', 'Contrastar argumentos');
    form.set('promptSummary', 'Consultas para contrastar');
    form.set('file', new Blob(['%PDF-1.7\nevidencia académica'], { type: 'application/pdf' }), 'evidencia.pdf');
    const submitted = await request(`/api/student/activities/${activityId}/submission`, {
      method: 'PUT',
      headers: sessionHeaders(student.sessionCookie),
      body: form,
    });
    expect(submitted.response.status).toBe(200);

    const submissions = await request(`/api/teacher/activities/${activityId}/submissions`, {
      headers: sessionHeaders(teacher.sessionCookie),
    });
    // Tomar la submission del estudiante principal (no otras de contaminación)
    const allSubs = submissions.body as Array<{ id: number; student: { id: number } }>;
    const studentSub = allSubs.find((s) => s.student.id === student.user.id);
    submissionId = studentSub?.id ?? allSubs[0].id;
    const detail = await request(`/api/teacher/submissions/${submissionId}`, {
      headers: sessionHeaders(teacher.sessionCookie),
    });
    expect(detail.body).toMatchObject({
      fileName: 'evidencia.pdf',
      aiDeclaration: { toolName: 'ChatGPT', usageLevel: 2 },
    });

    const downloaded = await request(`/api/teacher/submissions/${submissionId}/file`, {
      headers: sessionHeaders(teacher.sessionCookie),
    });
    expect(downloaded.response.status).toBe(200);
    expect(downloaded.body).toBe('%PDF-1.7\nevidencia académica');

    const studentDownload = await request(`/api/teacher/submissions/${submissionId}/file`, {
      headers: sessionHeaders(student.sessionCookie),
    });
    expect(studentDownload.response.status).toBe(403);
  });

  it('evita modificar la declaración por separado después de entregar', async () => {
    const changedDeclaration = await request(
      `/api/student/activities/${activityId}/ai-declaration`,
      {
        method: 'PUT',
        headers: {
          ...sessionHeaders(student.sessionCookie),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          toolName: 'Gemini',
          usageLevel: 3,
          purpose: 'Cambiar la evidencia',
          promptSummary: 'Cambio aislado',
        }),
      },
    );
    expect(changedDeclaration.response.status).toBe(409);

    const persisted = await dataSource.getRepository(AiDeclaration).findOneOrFail({
      where: { student: { id: student.user.id }, activity: { id: activityId } },
    });
    expect(persisted).toMatchObject({
      toolName: 'ChatGPT',
      usageLevel: 2,
      purpose: 'Contrastar argumentos',
      promptSummary: 'Consultas para contrastar',
    });
  });

  it('R1: protege el análisis IA para docentes autenticados', async () => {
    const anonymous = await request(`/api/entregas/actividad/${activityId}/evaluar`, {
      method: 'POST',
    });
    expect(anonymous.response.status).toBe(401);

    const asStudent = await request(`/api/entregas/actividad/${activityId}/evaluar`, {
      method: 'POST',
      headers: sessionHeaders(student.sessionCookie),
    });
    expect(asStudent.response.status).toBe(403);
  });

  it('permite cambiar y restaurar la API key solo al administrador sin devolver secretos', async () => withKeyProvider(async (provider) => {
    const path = '/api/admin/ai-engine/api-key';
    const apiKey = 'test-only-api-key-from-admin-panel';
    for (const method of ['GET', 'PUT', 'DELETE']) {
      expect((await request(path, { method })).response.status).toBe(401);
      for (const cookie of [teacher.sessionCookie, student.sessionCookie]) {
        expect((await request(path, {
          method,
          headers: { ...sessionHeaders(cookie), 'Content-Type': 'application/json' },
          ...(method === 'PUT' ? { body: JSON.stringify({ apiKey }) } : {}),
        })).response.status).toBe(403);
      }
    }
    const headers = { ...sessionHeaders(admin.sessionCookie), 'Content-Type': 'application/json' };
    const initial = await request('/api/admin/ai-engine', { headers });
    const original = initial.body as { stageInstructions: Record<string, string>; apiKeySource: string };
    const initialKey = await request(path, { headers });
    expect(initialKey.response.status).toBe(200);
    expect(initialKey.body).toEqual({ apiKey: (await app.get(AiEngineSettingsService).getRuntimeSettings()).apiKey });
    expect(initialKey.response.headers.get('Cache-Control')).toBe('no-store');
    const saved = await request(path, { method: 'PUT', headers, body: JSON.stringify({ apiKey }) });
    expect(saved.response.status).toBe(200);
    expect(saved.body).toMatchObject({ apiKeyConfigured: true, apiKeySource: 'admin', stageInstructions: original.stageInstructions });
    for (const response of [saved, await request('/api/admin/ai-engine', { headers })]) {
      expect(JSON.stringify(response.body)).not.toContain(apiKey);
      expect(response.body).not.toHaveProperty('apiKey');
      expect(response.body).not.toHaveProperty('encryptedApiKey');
    }
    const stored = await dataSource.getRepository(AiEngineSettings).findOneByOrFail({ id: 1 });
    expect(stored.encryptedApiKey).toMatch(/^v1\./);
    expect(stored.encryptedApiKey).not.toContain(apiKey);
    expect((await app.get(AiEngineSettingsService).getRuntimeSettings()).apiKey).toBe(apiKey);
    const revealed = await request(path, { headers });
    expect(revealed.response.status).toBe(200);
    expect(revealed.response.headers.get('Cache-Control')).toBe('no-store');
    expect(revealed.body).toEqual({ apiKey });
    expect((await dataSource.getRepository(AiEngineSettings).findOneByOrFail({ id: 1 })).encryptedApiKey).toBe(stored.encryptedApiKey);
    const checksBeforeInvalidFormat = provider.mock.calls.length;
    for (const value of ['', '  ', 'cualquiercosa', 'key\r\nInjected-header', 'x'.repeat(4097), 123]) {
      const invalid = await request(path, { method: 'PUT', headers, body: JSON.stringify({ apiKey: value }) });
      expect(invalid.response.status).toBe(400);
    }
    expect(provider).toHaveBeenCalledTimes(checksBeforeInvalidFormat);
    const rejectedKey = 'test-only-invented-key-long-enough';
    provider.mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: rejectedKey } }), { status: 400 }));
    const rejected = await request(path, { method: 'PUT', headers, body: JSON.stringify({ apiKey: rejectedKey }) });
    expect(rejected.response.status).toBe(400);
    expect(rejected.body).toMatchObject({ message: expect.stringContaining('no es válida') });
    expect(JSON.stringify(rejected.body)).not.toContain(rejectedKey);
    expect((await dataSource.getRepository(AiEngineSettings).findOneByOrFail({ id: 1 })).encryptedApiKey).toBe(stored.encryptedApiKey);
    expect((await app.get(AiEngineSettingsService).getRuntimeSettings()).apiKey).toBe(apiKey);
    const restored = await request(path, { method: 'DELETE', headers });
    expect(restored.response.status).toBe(200);
    expect(restored.body).toMatchObject({ apiKeySource: original.apiKeySource, stageInstructions: original.stageInstructions });
    expect((await dataSource.getRepository(AiEngineSettings).findOneByOrFail({ id: 1 })).encryptedApiKey).toBeNull();
    expect((await request(path, { headers })).body).toEqual(initialKey.body);
  }));

  it('protege el reintento de sincronización y no expone credenciales de Vercel', async () => withKeyProvider(async () => {
    const path = '/api/admin/ai-engine/api-key/sync';
    expect((await request(path, { method: 'POST' })).response.status).toBe(401);
    for (const cookie of [teacher.sessionCookie, student.sessionCookie]) {
      expect((await request(path, { method: 'POST', headers: sessionHeaders(cookie) })).response.status).toBe(403);
    }
    const headers = { ...sessionHeaders(admin.sessionCookie), 'Content-Type': 'application/json' };
    const empty = await request(path, { method: 'POST', headers });
    expect(empty.response.status).toBe(400);
    const apiKey = 'test-only-vercel-sync-key';
    const saved = await request('/api/admin/ai-engine/api-key', { method: 'PUT', headers, body: JSON.stringify({ apiKey }) });
    expect(saved.response.status).toBe(200);
    const retried = await request(path, { method: 'POST', headers });
    expect(retried.response.status).toBe(201);
    expect(retried.body).toMatchObject({ vercelSyncConfigured: false, vercelSync: { status: 'not_configured' } });
    expect(JSON.stringify(retried.body)).not.toContain(apiKey);
    expect(retried.body).not.toHaveProperty('VERCEL_API_TOKEN');
    expect(retried.body).not.toHaveProperty('VERCEL_AI_DEPLOY_HOOK_URL');
    await request('/api/admin/ai-engine/api-key', { method: 'DELETE', headers });
  }));

  it('guarda las instrucciones de los cinco puntos solo para administradores', async () => {
    const path = '/api/admin/ai-engine/instructions';
    expect((await request(path, { method: 'PUT' })).response.status).toBe(401);
    for (const cookie of [teacher.sessionCookie, student.sessionCookie]) {
      expect((await request(path, { method: 'PUT', headers: sessionHeaders(cookie) })).response.status).toBe(403);
    }
    const headers = { ...sessionHeaders(admin.sessionCookie), 'Content-Type': 'application/json' };
    const original = await request('/api/admin/ai-engine', { headers });
    const previous = original.body as { model: string; enabled: boolean; instructions: string; stageInstructions: Record<string, string> };
    const input = {
      model: previous.model,
      enabled: previous.enabled,
      instructions: previous.instructions,
      stageInstructions: { ...previous.stageInstructions, understanding: 'Explica las relaciones entre conceptos con evidencia.' },
    };
    const saved = await request(path, { method: 'PUT', headers, body: JSON.stringify(input) });
    expect(saved.response.status).toBe(200);
    expect(saved.body).toMatchObject({ stageInstructions: input.stageInstructions });
    const reloaded = await request('/api/admin/ai-engine', { headers });
    expect(reloaded.body).toMatchObject({ stageInstructions: input.stageInstructions });
    for (const stageInstructions of [{ ...input.stageInstructions, feedback: '   ' }, { ...input.stageInstructions, indicators: undefined }, { ...input.stageInstructions, extra: 'No permitido' }]) {
      const invalid = await request(path, { method: 'PUT', headers, body: JSON.stringify({ ...input, stageInstructions }) });
      expect(invalid.response.status).toBe(400);
    }
    const afterInvalid = await request('/api/admin/ai-engine', { headers });
    expect(afterInvalid.body).toMatchObject({ stageInstructions: input.stageInstructions });
    const restored = await request(path, { method: 'PUT', headers, body: JSON.stringify({ ...input, stageInstructions: previous.stageInstructions }) });
    expect(restored.response.status).toBe(200);
  });

  it('protege y persiste la configuración Markdown del motor de IA', async () => {
    expect((await request('/api/admin/ai-engine')).response.status).toBe(401);
    for (const cookie of [teacher.sessionCookie, student.sessionCookie]) {
      expect((await request('/api/admin/ai-engine', {
        headers: sessionHeaders(cookie),
      })).response.status).toBe(403);
      expect((await request('/api/admin/ai-engine', {
        method: 'PUT',
        headers: { ...sessionHeaders(cookie), 'Content-Type': 'application/json' },
        body: JSON.stringify({ markdown: '---\nmodel: changed\nenabled: false\n---\nInstrucciones' }),
      })).response.status).toBe(403);
    }
    const headers = { ...sessionHeaders(admin.sessionCookie), 'Content-Type': 'application/json' };
    const original = await request('/api/admin/ai-engine', { headers });
    expect(original.response.status).toBe(200);
    const markdown = '---\nmodel: provider/admin-model\nenabled: false\n---\n# Política\nVerifica las fuentes.';
    const saved = await request('/api/admin/ai-engine', { method: 'PUT', headers, body: JSON.stringify({ markdown }) });
    expect(saved.response.status).toBe(200);
    expect(saved.body).toMatchObject({ effectiveModel: 'provider/admin-model', enabled: false });
    const invalid = await request('/api/admin/ai-engine', { method: 'PUT', headers, body: JSON.stringify({ markdown: '# Incompleto' }) });
    expect(invalid.response.status).toBe(400);
    const reloaded = await request('/api/admin/ai-engine', { headers });
    expect(reloaded.body).toMatchObject({ markdown });
    expect(JSON.stringify(reloaded.body)).not.toContain('AI_API_KEY');
    const restored = await request('/api/admin/ai-engine', { method: 'PUT', headers, body: JSON.stringify({ markdown: (original.body as { markdown: string }).markdown }) });
    expect(restored.response.status).toBe(200);
  });

  it('permite únicamente al administrador listar y crear cuentas docentes', async () => {
    const anonymous = await request('/api/admin/teachers');
    expect(anonymous.response.status).toBe(401);

    const teacherAttempt = await request('/api/admin/teachers', {
      headers: sessionHeaders(teacher.sessionCookie),
    });
    expect(teacherAttempt.response.status).toBe(403);

    const studentAttempt = await request('/api/admin/teachers', {
      headers: sessionHeaders(student.sessionCookie),
    });
    expect(studentAttempt.response.status).toBe(403);

    const listed = await request('/api/admin/teachers', {
      headers: sessionHeaders(admin.sessionCookie),
    });
    expect(listed.response.status).toBe(200);
    expect(listed.body).toEqual(expect.arrayContaining([
      expect.objectContaining({
        email: 'docente@unah.edu.hn',
        active: true,
      }),
    ]));
    expect(JSON.stringify(listed.body)).not.toContain('passwordHash');

    const invalid = await request('/api/admin/teachers', {
      method: 'POST',
      headers: {
        ...sessionHeaders(admin.sessionCookie),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: '   ', email: 'correo-invalido' }),
    });
    expect(invalid.response.status).toBe(400);

    const created = await request('/api/admin/teachers', {
      method: 'POST',
      headers: {
        ...sessionHeaders(admin.sessionCookie),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: '  Docente Administrado  ',
        email: ' DOCENTE.ADMINISTRADO@UNAH.EDU.HN ',
      }),
    });
    expect(created.response.status).toBe(201);
    expect(created.body).toMatchObject({
      name: 'Docente Administrado',
      email: 'docente.administrado@unah.edu.hn',
      active: true,
      mustChangePassword: true,
      invitationEmailSent: false,
    });
    expect(created.body).not.toHaveProperty('temporaryPassword');
    expect(created.body).not.toHaveProperty('passwordHash');

    const savedTeacher = await dataSource.getRepository(User).findOne({
      where: { email: 'docente.administrado@unah.edu.hn' },
    });
    expect(savedTeacher).toMatchObject({
      role: UserRole.TEACHER,
      active: true,
      mustChangePassword: true,
    });

    const duplicate = await request('/api/admin/teachers', {
      method: 'POST',
      headers: {
        ...sessionHeaders(admin.sessionCookie),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Docente repetido',
        email: 'docente.administrado@unah.edu.hn',
      }),
    });
    expect(duplicate.response.status).toBe(409);
  });

  it('expone comprensión, sugerencia porcentual y prompts ordenados solo al docente', async () => {
    const submissions = dataSource.getRepository(Submission);
    let submission = await submissions.findOne({
      where: {
        student: { id: student.user.id },
        activity: { id: activityId },
      },
    });
    if (!submission) {
      const studentEntity = await dataSource
        .getRepository(User)
        .findOneByOrFail({ id: student.user.id });
      const activityEntity = await dataSource
        .getRepository(Activity)
        .findOneByOrFail({ id: activityId });
      submission = await submissions.save(submissions.create({
        student: studentEntity,
        activity: activityEntity,
        status: SubmissionStatus.SUBMITTED,
        evaluationStatus: EvaluationStatus.NOT_REQUESTED,
        submittedAt: new Date(),
        productText: 'Producto para verificar el diagnóstico de comprensión.',
      }));
    }
    submissionId = submission.id;
    const previousAssessment = {
      score: submission.aiUnderstandingScore,
      explanation: submission.aiUnderstandingExplanation,
      outcomes: submission.aiLearningOutcomeAssessments,
      prompts: submission.aiPromptAssessment,
      analyzedAt: submission.aiAnalyzedAt,
    };
    submission.aiUnderstandingScore = 82;
    submission.aiUnderstandingExplanation =
      'Comprende el tema y relaciona la solución con el propósito de la actividad.';
    submission.aiLearningOutcomeAssessments = [{
      learningOutcome: 'Argumenta una solución usando evidencia verificable.',
      score: 82,
      explanation: 'La conclusión está vinculada con evidencia concreta.',
      evidence: ['Contrasta dos casos en el producto final.'],
    }];
    submission.aiPromptAssessment = {
      scorePercentage: 66.67,
      summary: 'Los prompts son pertinentes y requieren mayor verificación.',
      dimensions: {
        relevance: 4,
        clarity: 3,
        refinement: 3,
        verification: 2,
        criticalThinking: 3,
      },
      prompts: [
        {
          sequence: 0,
          content: 'Prompt obligatorio de prueba',
          purpose: 'verification',
          score: 3,
          explanation: 'Solicita una verificación concreta.',
        },
      ],
    };
    submission.aiAnalyzedAt = new Date();
    await submissions.save(submission);

    const activity = await dataSource.getRepository(Activity).findOneOrFail({
      where: { id: activityId },
      relations: { rubric: true },
    });
    const valuationRepository = dataSource.getRepository(Valuation);
    const originalValuations = await valuationRepository.find({
      where: { submission: { id: submission.id } },
    });
    const originalValuationState = new Map(originalValuations.map((valuation) => [
      valuation.id,
      {
        aiValue: valuation.aiValue,
        aiExplanation: valuation.aiExplanation,
        teacherValue: valuation.teacherValue,
        teacherComment: valuation.teacherComment,
        confirmed: valuation.confirmed,
      },
    ]));
    const byCriterion = new Map(originalValuations.map((valuation) => [valuation.criterion, valuation]));
    const createdValuations: Valuation[] = [];
    const testValuations: Valuation[] = [];
    for (const criterion of activity.rubric?.criteria ?? []) {
      let valuation = byCriterion.get(criterion.name);
      if (!valuation) {
        valuation = await valuationRepository.save(valuationRepository.create({
          activity,
          submission,
          dimension: criterion.dimension,
          criterion: criterion.name,
          aiValue: null,
          aiExplanation: '',
          teacherValue: null,
          teacherComment: '',
          confirmed: false,
        }));
        createdValuations.push(valuation);
      }
      valuation.aiValue = 3;
      valuation.aiExplanation = 'Evidencia suficiente para sugerir el nivel 3.';
      valuation.teacherValue = null;
      valuation.teacherComment = '';
      valuation.confirmed = false;
      testValuations.push(valuation);
    }
    expect(testValuations.length).toBeGreaterThan(0);
    await valuationRepository.save(testValuations);

    try {
      const detail = await request(`/api/teacher/submissions/${submissionId}`, {
        headers: sessionHeaders(teacher.sessionCookie),
      });

      expect(detail.response.status).toBe(200);
      expect(detail.body).toMatchObject({
        aiUnderstandingScore: 82,
        aiUnderstandingExplanation:
          'Comprende el tema y relaciona la solución con el propósito de la actividad.',
        aiLearningOutcomeAssessments: [{
          learningOutcome: 'Argumenta una solución usando evidencia verificable.',
          score: 82,
          evidence: ['Contrasta dos casos en el producto final.'],
        }],
        aiSuggestedGradePercentage: 66.67,
        teacherGradePercentage: null,
        aiPromptAssessment: {
          scorePercentage: 66.67,
          dimensions: { relevance: 4, verification: 2 },
          prompts: [{
            sequence: 0,
            content: 'Prompt obligatorio de prueba',
            purpose: 'verification',
            score: 3,
          }],
        },
      });

      const studentResults = await request(`/api/student/activities/${activityId}/results`, {
        headers: sessionHeaders(student.sessionCookie),
      });
      expect(studentResults.response.status).toBe(200);
      expect(studentResults.body).not.toHaveProperty('aiSuggestedGradePercentage');
      expect(studentResults.body).not.toHaveProperty('teacherGradePercentage');
      expect(studentResults.body).not.toHaveProperty('aiPromptAssessment');

      testValuations[0].aiValue = null;
      await valuationRepository.save(testValuations[0]);
      const incomplete = await request(`/api/teacher/submissions/${submissionId}`, {
        headers: sessionHeaders(teacher.sessionCookie),
      });
      expect(incomplete.body).toMatchObject({
        aiSuggestedGradePercentage: null,
        teacherGradePercentage: null,
      });

      for (const valuation of testValuations) {
        valuation.aiValue = 3;
        valuation.teacherValue = 4;
        valuation.teacherComment = 'Decisión final del docente.';
        valuation.confirmed = true;
      }
      await valuationRepository.save(testValuations);
      const confirmed = await request(`/api/teacher/submissions/${submissionId}`, {
        headers: sessionHeaders(teacher.sessionCookie),
      });
      expect(confirmed.body).toMatchObject({
        aiSuggestedGradePercentage: 66.67,
        teacherGradePercentage: 100,
      });
    } finally {
      if (createdValuations.length) await valuationRepository.remove(createdValuations);
      for (const valuation of originalValuations) {
        const original = originalValuationState.get(valuation.id)!;
        Object.assign(valuation, original);
      }
      if (originalValuations.length) await valuationRepository.save(originalValuations);
      submission.aiUnderstandingScore = previousAssessment.score;
      submission.aiUnderstandingExplanation = previousAssessment.explanation;
      submission.aiLearningOutcomeAssessments = previousAssessment.outcomes;
      submission.aiPromptAssessment = previousAssessment.prompts;
      submission.aiAnalyzedAt = previousAssessment.analyzedAt;
      await submissions.save(submission);
    }
  });

  it('R1: persiste la degradación manual cuando el motor todavía no está disponible', async () => {
    // Crear actividad exclusiva para este test (evita contaminación con submissions del seed)
    const exclusiveActivity = await request('/api/teacher/activities', {
      method: 'POST',
      headers: { ...sessionHeaders(teacher.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Actividad R1 motor no disponible',
        classId,
        dueDate: '2026-12-31',
        activityType: 'Ensayo',
        evaluationPhase: 'pilot',
      }),
    });
    const r1ActivityId = (exclusiveActivity.body as { id: number }).id;
    await prepareRequiredEvidence(r1ActivityId);

    // El estudiante entrega
    const form = new FormData();
    form.set('productText', 'Producto R1');
    form.set('productUrl', '');
    form.set('toolName', 'ChatGPT');
    form.set('usageLevel', '2');
    form.set('purpose', 'Probar motor');
    form.set('promptSummary', 'Prompts de prueba R1');
    form.set('file', new Blob(['%PDF-1.7\nr1'], { type: 'application/pdf' }), 'r1.pdf');
    await request(`/api/student/activities/${r1ActivityId}/submission`, {
      method: 'PUT',
      headers: sessionHeaders(student.sessionCookie),
      body: form,
    });

    const evaluation = await request(`/api/entregas/actividad/${r1ActivityId}/evaluar`, {
      method: 'POST',
      headers: sessionHeaders(teacher.sessionCookie),
    });
    expect(evaluation.body).toMatchObject({
      processed: 1,
      valuationsCreated: 0,
      pendingManualReview: 1,
      implemented: false,
    });

    const r1Subs = await dataSource.getRepository(Submission).find({
      where: { activity: { id: r1ActivityId }, student: { id: student.user.id } },
    });
    const r1Sub = r1Subs[0];
    expect(r1Sub.evaluationStatus).toBe(EvaluationStatus.MANUAL_REQUIRED);
    expect(r1Sub.manualReviewRequired).toBe(true);
    const activity = await dataSource.getRepository(Activity).findOneByOrFail({ id: r1ActivityId });
    expect(activity.manualEvaluationRequired).toBe(true);
  });

  it('impide leer la bitácora de otro estudiante incluso conociendo su id', async () => {
    const users = dataSource.getRepository(User);
    const classes = dataSource.getRepository(AcademicClass);
    const enrollments = dataSource.getRepository(Enrollment);
    const logbooks = dataSource.getRepository(Logbook);
    const activities = dataSource.getRepository(Activity);
    const otherStudent = await users.save(
      users.create({
        email: 'otro.estudiante@unah.edu.hn',
        name: 'Otro estudiante',
        passwordHash: 'no-utilizada-en-esta-prueba',
        role: UserRole.STUDENT,
        active: true,
      }),
    );
    const academicClass = await classes.findOneByOrFail({ id: classId });
    await enrollments.save(
      enrollments.create({ student: otherStudent, academicClass, active: true }),
    );
    const activity = await activities.findOneByOrFail({ id: activityId });
    await logbooks.save(
      logbooks.create({
        student: otherStudent,
        activity,
        initialIdeas: 'Contenido secreto de otro estudiante',
        prompts: '',
        validationsAndDecisions: '',
        finalReflection: '',
      }),
    );

    const ownLogbook = await request(`/api/student/activities/${activityId}/logbook`, {
      headers: sessionHeaders(student.sessionCookie),
    });
    expect(ownLogbook.body).toMatchObject({
      initialIdeas: 'Ideas propias del estudiante autenticado',
    });
    expect(JSON.stringify(ownLogbook.body)).not.toContain('Contenido secreto');
  });

  it('R2/R3: conserva separados los valores IA-docente y la referencia de línea base', async () => {
    const activities = dataSource.getRepository(Activity);
    const submissions = dataSource.getRepository(Submission);
    const valuations = dataSource.getRepository(Valuation);
    const indicators = dataSource.getRepository(Indicator);
    const activity = await activities.findOneByOrFail({ id: activityId });
    const submission = await submissions.findOneByOrFail({ id: submissionId });
    let valuation = await valuations.save(
      valuations.create({
        activity,
        submission,
        criterion: 'Calidad de la argumentación',
        dimension: 'Argumentación',
        aiValue: 3,
        aiExplanation: 'Evidencia identificada por la IA',
        teacherValue: null,
        teacherComment: '',
        confirmed: false,
      }),
    );
    valuation.teacherValue = 4;
    valuation.teacherComment = 'Ajuste docente sustentado';
    valuation = await valuations.save(valuation);
    expect(valuation.aiValue).toBe(3);
    expect(valuation.teacherValue).toBe(4);

    const invalidValuation = valuations.create({
      activity,
      submission,
      criterion: 'Otro criterio',
      dimension: 'Comprensión',
      aiValue: 5,
      aiExplanation: 'Inválida',
      teacherValue: null,
      teacherComment: '',
      confirmed: false,
    });
    await expect(valuations.save(invalidValuation)).rejects.toThrow();

    const indicator = await indicators.save(
      indicators.create({
        type: 'trazabilidad_proceso',
        value: 82.5,
        baselineValue: 61.5,
        baselineReference: 'Fase 0 — línea base interna',
      }),
    );
    expect(indicator.baselineValue).toBe(61.5);
    expect(indicator.baselineReference).toContain('línea base');

    const relation = dataSource
      .getMetadata(Activity)
      .relations.find((candidate) => candidate.propertyName === 'academicClass');
    expect(relation?.isNullable).toBe(false);
  });

  it('rechaza en SQLite niveles de IA fuera del rango establecido', async () => {
    const declarations = dataSource.getRepository(AiDeclaration);
    const declaration = await declarations.findOneByOrFail({
      student: { id: student.user.id },
      activity: { id: activityId },
    });
    declaration.usageLevel = 4;
    await expect(declarations.save(declaration)).rejects.toThrow();

    declaration.usageLevel = 2;
    declaration.detectedUsageLevel = 3;
    const saved = await declarations.save(declaration);
    expect(saved.usageDiscrepancy).toBe(true);
  });

  // ─── HU-07 / HU-08: Gestión de criterios, dimensiones y niveles de rúbrica ───

  function buildCriteria(
    overrides: Partial<{ dimension: string; level1: string }>[] = [],
    total = 7,
  ) {
    return Array.from({ length: total }, (_, i) => ({
      name: `Criterio ${i + 1}`,
      dimension: overrides[i]?.dimension ?? `Dimensión ${i + 1}`,
      descriptors: {
        level1: overrides[i]?.level1 ?? 'Descriptor nivel 1',
        level2: 'Descriptor nivel 2',
        level3: 'Descriptor nivel 3',
        level4: 'Descriptor nivel 4',
      },
    }));
  }

  it('HU-07/08: crea una rúbrica con la cantidad de criterios elegida y cuatro niveles', async () => {
    const response = await request('/api/teacher/rubrics', {
      method: 'POST',
      headers: {
        ...sessionHeaders(teacher.sessionCookie),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Rúbrica de prueba HU-07/08',
        criteria: buildCriteria([], 3),
      }),
    });

    expect(response.response.status).toBe(201);
    const rubric = response.body as { id: number; name: string; criteria: unknown[] };
    expect(rubric.name).toBe('Rúbrica de prueba HU-07/08');
    expect(rubric.criteria).toHaveLength(3);
    expect(rubric.id).toBeGreaterThan(0);
  });

  it('HU-07/08: la rúbrica creada aparece en el listado del docente', async () => {
    const response = await request('/api/teacher/rubrics', {
      headers: sessionHeaders(teacher.sessionCookie),
    });

    expect(response.response.status).toBe(200);
    const list = response.body as Array<{ name: string; criteria: unknown[] }>;
    const created = list.find((r) => r.name === 'Rúbrica de prueba HU-07/08');
    expect(created).toBeDefined();
    expect(created?.criteria).toHaveLength(3);
  });

  it('HU-07/08: la rúbrica incluye los descriptores de los cuatro niveles por criterio', async () => {
    const response = await request('/api/teacher/rubrics', {
      headers: sessionHeaders(teacher.sessionCookie),
    });

    const list = response.body as Array<{
      name: string;
      criteria: Array<{
        name: string;
        dimension: string;
        descriptors: { level1: string; level2: string; level3: string; level4: string };
      }>;
    }>;
    const rubric = list.find((r) => r.name === 'Rúbrica de prueba HU-07/08');
    const firstCriterion = rubric?.criteria[0];
    expect(firstCriterion?.descriptors.level1).toBe('Descriptor nivel 1');
    expect(firstCriterion?.descriptors.level2).toBe('Descriptor nivel 2');
    expect(firstCriterion?.descriptors.level3).toBe('Descriptor nivel 3');
    expect(firstCriterion?.descriptors.level4).toBe('Descriptor nivel 4');
  });

  it('HU-07: rechaza una rúbrica sin criterios', async () => {
    const response = await request('/api/teacher/rubrics', {
      method: 'POST',
      headers: {
        ...sessionHeaders(teacher.sessionCookie),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Rúbrica incompleta',
        criteria: [],
      }),
    });

    expect(response.response.status).toBe(400);
  });

  it('HU-07: rechaza una rúbrica con más de veinte criterios', async () => {
    const response = await request('/api/teacher/rubrics', {
      method: 'POST',
      headers: {
        ...sessionHeaders(teacher.sessionCookie),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Rúbrica excedida',
        criteria: buildCriteria([], 21),
      }),
    });

    expect(response.response.status).toBe(400);
  });

  it('HU-07: rechaza una rúbrica con dimensiones duplicadas', async () => {
    const criteriaWithDuplicate = buildCriteria();
    criteriaWithDuplicate[1].dimension = criteriaWithDuplicate[0].dimension;

    const response = await request('/api/teacher/rubrics', {
      method: 'POST',
      headers: {
        ...sessionHeaders(teacher.sessionCookie),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Rúbrica con dimensión duplicada',
        criteria: criteriaWithDuplicate,
      }),
    });

    expect(response.response.status).toBe(400);
  });

  it('HU-08: rechaza descriptores vacíos en cualquier nivel', async () => {
    const criteriaWithEmptyDescriptor = buildCriteria([{ level1: '' }]);

    const response = await request('/api/teacher/rubrics', {
      method: 'POST',
      headers: {
        ...sessionHeaders(teacher.sessionCookie),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Rúbrica con descriptor vacío',
        criteria: criteriaWithEmptyDescriptor,
      }),
    });

    expect(response.response.status).toBe(400);
  });

  it('HU-07/08: requiere autenticación para crear una rúbrica', async () => {
    const response = await request('/api/teacher/rubrics', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Sin sesión', criteria: buildCriteria() }),
    });

    expect(response.response.status).toBe(401);
  });

  it('HU-07/08: impide que un estudiante cree rúbricas', async () => {
    const response = await request('/api/teacher/rubrics', {
      method: 'POST',
      headers: {
        ...sessionHeaders(student.sessionCookie),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Rúbrica de estudiante', criteria: buildCriteria() }),
    });

    expect(response.response.status).toBe(403);
  });

  // ─── HU-18: Resumen de prompts ───────────────────────────────────────────────

  function buildSubmitForm(overrides: Partial<{
    productText: string;
    productUrl: string;
    toolName: string;
    usageLevel: string;
    purpose: string;
    promptSummary: string;
    includeFile: boolean;
  }> = {}) {
    const form = new FormData();
    form.set('productText', overrides.productText ?? 'Producto de prueba HU-18/19');
    form.set('productUrl', overrides.productUrl ?? '');
    form.set('toolName', overrides.toolName ?? 'ChatGPT');
    form.set('usageLevel', overrides.usageLevel ?? '2');
    form.set('purpose', overrides.purpose ?? 'Apoyar la redacción del análisis');
    form.set('promptSummary', overrides.promptSummary ?? 'Resumen de prompts de prueba');
    if (overrides.includeFile !== false) {
      form.set(
        'file',
        new Blob(['%PDF-1.7\nevidencia de prueba'], { type: 'application/pdf' }),
        'evidencia.pdf',
      );
    }
    return form;
  }

  it('HU-18: rechaza promptSummary ausente, vacío o formado por espacios', async () => {
    for (const promptSummary of ['', '   ']) {
      const response = await request(`/api/student/activities/${activityId}/submission`, {
        method: 'PUT',
        headers: sessionHeaders(student.sessionCookie),
        body: buildSubmitForm({ promptSummary }),
      });
      expect(response.response.status).toBe(400);
    }

    const missingSummary = buildSubmitForm();
    missingSummary.delete('promptSummary');
    const missing = await request(`/api/student/activities/${activityId}/submission`, {
      method: 'PUT',
      headers: sessionHeaders(student.sessionCookie),
      body: missingSummary,
    });
    expect(missing.response.status).toBe(400);
  });

  it('HU-18: acepta promptSummary con texto simple', async () => {
    const response = await request(`/api/student/activities/${activityId}/submission`, {
      method: 'PUT',
      headers: sessionHeaders(student.sessionCookie),
      body: buildSubmitForm({ promptSummary: 'Resumir el capítulo 3' }),
    });
    expect(response.response.status).toBe(200);
  });

  it('HU-18: acepta promptSummary con párrafos y saltos de línea', async () => {
    const paragraphs = 'Primer prompt: resumir el texto.\n\nSegundo prompt: contrastar con otra fuente.\n\nTercer prompt: revisar coherencia.';
    const response = await request(`/api/student/activities/${activityId}/submission`, {
      method: 'PUT',
      headers: sessionHeaders(student.sessionCookie),
      body: buildSubmitForm({ promptSummary: paragraphs }),
    });
    expect(response.response.status).toBe(200);
  });

  it('HU-18: acepta promptSummary en el límite de 10 000 caracteres', async () => {
    const atLimit = 'A'.repeat(10000);
    const response = await request(`/api/student/activities/${activityId}/submission`, {
      method: 'PUT',
      headers: sessionHeaders(student.sessionCookie),
      body: buildSubmitForm({ promptSummary: atLimit }),
    });
    expect(response.response.status).toBe(200);
  });

  it('HU-18: rechaza promptSummary que supera los 10 000 caracteres', async () => {
    const overLimit = 'A'.repeat(10001);
    const response = await request(`/api/student/activities/${activityId}/submission`, {
      method: 'PUT',
      headers: sessionHeaders(student.sessionCookie),
      body: buildSubmitForm({ promptSummary: overLimit }),
    });
    expect(response.response.status).toBe(400);
  });

  it('HU-18: persiste el promptSummary y es visible en la consulta del docente', async () => {
    const summary = 'Resumen de prompts para prueba de persistencia';
    // Usar una actividad específica para no mezclar con otras
    const newActivity = await request('/api/teacher/activities', {
      method: 'POST',
      headers: { ...sessionHeaders(teacher.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Actividad persistencia promptSummary',
        classId,
        dueDate: '2027-02-01',
        activityType: 'Ensayo',
        evaluationPhase: 'pilot',
      }),
    });
    const persistActivityId = (newActivity.body as { id: number }).id;
    await prepareRequiredEvidence(persistActivityId);

    await request(`/api/student/activities/${persistActivityId}/submission`, {
      method: 'PUT',
      headers: sessionHeaders(student.sessionCookie),
      body: buildSubmitForm({ promptSummary: summary }),
    });

    const submissions = await request(`/api/teacher/activities/${persistActivityId}/submissions`, {
      headers: sessionHeaders(teacher.sessionCookie),
    });
    const list = submissions.body as Array<{ id: number }>;
    const detail = await request(`/api/teacher/submissions/${list[0].id}`, {
      headers: sessionHeaders(teacher.sessionCookie),
    });
    const body = detail.body as { aiDeclaration: { promptSummary: string } };
    expect(body.aiDeclaration.promptSummary).toBe(summary);
  });

  it('HU-18: mantiene consistencia entre declaración, entrega, permisos y consulta docente', async () => {
    const newActivity = await request('/api/teacher/activities', {
      method: 'POST',
      headers: { ...sessionHeaders(teacher.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Actividad para resumen de prompts',
        classId,
        dueDate: '2027-01-10',
        activityType: 'Investigación',
        evaluationPhase: 'pilot',
      }),
    });
    expect(newActivity.response.status).toBe(201);
    const newActivityId = (newActivity.body as { id: number }).id;
    await prepareRequiredEvidence(newActivityId);
    const endpoint = `/api/student/activities/${newActivityId}/ai-declaration`;
    const declaration = {
      toolName: 'ChatGPT',
      usageLevel: 2,
      purpose: 'Contrastar fuentes académicas',
    };
    const updateSummary = (cookie: string, promptSummary: unknown) =>
      request(endpoint, {
        method: 'PUT',
        headers: { ...sessionHeaders(cookie), 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...declaration, promptSummary }),
      });

    const paragraphs = 'Primer prompt: resumir.\n\nSegundo prompt: contrastar.';
    const created = await updateSummary(
      student.sessionCookie,
      '  Primer prompt: resumir.\r\n\r\nSegundo prompt: contrastar.  ',
    );
    expect(created.response.status).toBe(200);
    expect(created.body).toMatchObject({ promptSummary: paragraphs });

    const consulted = await request(endpoint, {
      headers: sessionHeaders(student.sessionCookie),
    });
    expect(consulted.response.status).toBe(200);
    expect(consulted.body).toMatchObject({ promptSummary: paragraphs });

    const updatedSummary = 'Resumen actualizado durante el desarrollo';
    const updated = await updateSummary(student.sessionCookie, `  ${updatedSummary}  `);
    expect(updated.response.status).toBe(200);
    expect(updated.body).toMatchObject({ promptSummary: updatedSummary });

    const maximum = await updateSummary(student.sessionCookie, 'a'.repeat(10000));
    expect(maximum.response.status).toBe(200);
    expect((maximum.body as { promptSummary: string }).promptSummary).toHaveLength(10000);
    expect(
      (await updateSummary(student.sessionCookie, 'a'.repeat(10001))).response.status,
    ).toBe(400);
    for (const invalidSummary of [undefined, null, '', '   ', 42]) {
      expect((await updateSummary(student.sessionCookie, invalidSummary)).response.status).toBe(
        400,
      );
    }

    expect((await updateSummary(teacher.sessionCookie, paragraphs)).response.status).toBe(403);
    expect((await updateSummary('', paragraphs)).response.status).toBe(401);

    const users = dataSource.getRepository(User);
    const authService = app.get(AuthService);
    await users.save(
      users.create({
        email: 'estudiante.sin.matricula.resumen@unah.edu.hn',
        name: 'Estudiante sin matrícula para resumen',
        passwordHash: await authService.hashPassword('SinMatricula123!'),
        role: UserRole.STUDENT,
        active: true,
      }),
    );
    const unenrolledLogin = await request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'estudiante.sin.matricula.resumen@unah.edu.hn',
        password: 'SinMatricula123!',
      }),
    });
    const unenrolledCookie = readSessionCookie(unenrolledLogin.response);
    expect((await updateSummary(unenrolledCookie, paragraphs)).response.status).toBe(404);

    const beforeSubmission = await updateSummary(student.sessionCookie, updatedSummary);
    expect(beforeSubmission.response.status).toBe(200);
    const storedBeforeSubmission = await dataSource
      .getRepository(AiDeclaration)
      .findOneOrFail({
        where: { student: { id: student.user.id }, activity: { id: newActivityId } },
      });

    const deliveredSummary = 'Prompt para sintetizar.\n\nPrompt para verificar fuentes.';
    const form = buildSubmitForm({
      productText: 'Producto con resumen de prompts',
      promptSummary: `  Prompt para sintetizar.\r\n\r\nPrompt para verificar fuentes.  `,
    });
    const submitted = await request(`/api/student/activities/${newActivityId}/submission`, {
      method: 'PUT',
      headers: sessionHeaders(student.sessionCookie),
      body: form,
    });
    expect(submitted.response.status).toBe(200);

    const storedAfterSubmission = await dataSource
      .getRepository(AiDeclaration)
      .findOneOrFail({
        where: { student: { id: student.user.id }, activity: { id: newActivityId } },
      });
    expect(storedAfterSubmission.id).toBe(storedBeforeSubmission.id);
    expect(storedAfterSubmission.promptSummary).toBe(deliveredSummary);

    const submissions = await request(`/api/teacher/activities/${newActivityId}/submissions`, {
      headers: sessionHeaders(teacher.sessionCookie),
    });
    const teacherSubmissionId = (submissions.body as Array<{ id: number }>)[0].id;
    const detail = await request(`/api/teacher/submissions/${teacherSubmissionId}`, {
      headers: sessionHeaders(teacher.sessionCookie),
    });
    expect(detail.response.status).toBe(200);
    expect(detail.body).toMatchObject({
      aiDeclaration: { promptSummary: deliveredSummary },
    });
  });

  // ─── HU-19: Entrega del producto final ───────────────────────────────────────

  it('HU-19: acepta entrega solamente con archivo, sin texto ni URL', async () => {
    const form = new FormData();
    form.set('productText', '');
    form.set('productUrl', '');
    form.set('toolName', 'ChatGPT');
    form.set('usageLevel', '1');
    form.set('purpose', '');
    form.set('promptSummary', 'Resumen de prompts utilizados para preparar el archivo');
    form.set('file', new Blob(['%PDF-1.7\ncontenido del archivo'], { type: 'application/pdf' }), 'entrega.pdf');

    const response = await request(`/api/student/activities/${activityId}/submission`, {
      method: 'PUT',
      headers: sessionHeaders(student.sessionCookie),
      body: form,
    });
    expect(response.response.status).toBe(200);
    const declaration = await dataSource.getRepository(AiDeclaration).findOneOrFail({
      where: { student: { id: student.user.id }, activity: { id: activityId } },
    });
    expect(declaration.purpose).toBe('');
  });

  it('HU-19: registra un PDF directo de 10 MB enviando solo metadatos a la API', async () => {
    const documents = app.get(DocumentRepositoryService);
    const key = `azure:submissions/${student.user.id}/${activityId}/directo.pdf`;
    const prepare = jest.spyOn(documents, 'prepareUpload').mockResolvedValue({ key, uploadUrl: 'https://storage.example/directo.pdf?sas' });
    const verify = jest.spyOn(documents, 'verifyUpload').mockResolvedValue({ key, size: 10 * 1024 * 1024 });
    const download = jest.spyOn(documents, 'downloadUrl').mockResolvedValue('https://storage.example/directo.pdf?read-only');
    const endpoint = `/api/student/activities/${activityId}/submission-upload`;
    try {
      const unauthorized = await request(endpoint, { method: 'POST' });
      expect(unauthorized.response.status).toBe(401);
      const teacherUpload = await request(endpoint, {
        method: 'POST', headers: { ...sessionHeaders(teacher.sessionCookie), 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileName: 'directo.pdf', fileSize: 10 * 1024 * 1024 }),
      });
      expect(teacherUpload.response.status).toBe(403);
      const tooLarge = await request(endpoint, {
        method: 'POST', headers: { ...sessionHeaders(student.sessionCookie), 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileName: 'directo.pdf', fileSize: 10 * 1024 * 1024 + 1 }),
      });
      expect(tooLarge.response.status).toBe(400);
      expect(prepare).not.toHaveBeenCalled();
      const authorization = await request(endpoint, {
        method: 'POST', headers: { ...sessionHeaders(student.sessionCookie), 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileName: 'directo.pdf', fileSize: 10 * 1024 * 1024 }),
      });
      expect(authorization.response.status).toBe(201);
      expect(authorization.body).toMatchObject({ mode: 'direct', uploadToken: expect.any(String) });
      const submitted = await request(`/api/student/activities/${activityId}/submission`, {
        method: 'PUT', headers: { ...sessionHeaders(student.sessionCookie), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          productText: '', productUrl: '', toolName: 'ChatGPT', usageLevel: 1,
          purpose: '', promptSummary: 'Resumen de prompts',
          uploadToken: (authorization.body as { uploadToken: string }).uploadToken,
        }),
      });
      expect(submitted.response.status).toBe(200);
      expect(submitted.body).toMatchObject({ status: 'submitted', fileName: 'directo.pdf' });
      const stored = await dataSource.getRepository(Submission).findOneOrFail({
        where: { student: { id: student.user.id }, activity: { id: activityId } },
      });
      expect(stored.fileStorageKey).toBe(key);
      expect(stored.fileSize).toBe(10 * 1024 * 1024);
      expect(verify).toHaveBeenCalledWith(key, `submissions/${student.user.id}/${activityId}`, 10 * 1024 * 1024);
      const downloadPath = `/api/teacher/submissions/${stored.id}/file-download`;
      const deniedDownload = await request(downloadPath, { headers: sessionHeaders(student.sessionCookie) });
      expect(deniedDownload.response.status).toBe(403);
      expect(download).not.toHaveBeenCalled();
      const allowedDownload = await request(downloadPath, { headers: sessionHeaders(teacher.sessionCookie) });
      expect(allowedDownload.response.status).toBe(200);
      expect(allowedDownload.body).toEqual({ url: 'https://storage.example/directo.pdf?read-only' });
    } finally {
      prepare.mockRestore();
      verify.mockRestore();
      download.mockRestore();
    }
  });

  it('HU-19: acepta archivo de exactamente 10 MB', async () => {
    const tenMB = new Blob(['%PDF-', new Uint8Array(10 * 1024 * 1024 - 5)], { type: 'application/pdf' });
    const form = buildSubmitForm();
    form.set('file', tenMB, 'archivo-10mb.pdf');

    const response = await request(`/api/student/activities/${activityId}/submission`, {
      method: 'PUT',
      headers: sessionHeaders(student.sessionCookie),
      body: form,
    });
    expect(response.response.status).toBe(200);
  });

  it('HU-19: rechaza archivo que supera 10 MB en un byte', async () => {
    const overLimit = new Blob(['%PDF-', new Uint8Array(10 * 1024 * 1024 - 4)], { type: 'application/pdf' });
    const form = buildSubmitForm();
    form.set('file', overLimit, 'archivo-too-large.pdf');

    const response = await request(`/api/student/activities/${activityId}/submission`, {
      method: 'PUT',
      headers: sessionHeaders(student.sessionCookie),
      body: form,
    });
    expect(response.response.status).toBe(413);
  });

  it('HU-19: rechaza una entrega sin archivo PDF aunque incluya otros datos', async () => {
    // Actividad nueva donde el estudiante nunca ha entregado
    const newActivity = await request('/api/teacher/activities', {
      method: 'POST',
      headers: { ...sessionHeaders(teacher.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Actividad para entrega vacía',
        classId,
        dueDate: '2026-12-31',
        activityType: 'Ensayo',
        evaluationPhase: 'pilot',
      }),
    });
    const newActivityId = (newActivity.body as { id: number }).id;
    await prepareRequiredEvidence(newActivityId);

    const response = await request(`/api/student/activities/${newActivityId}/submission`, {
      method: 'PUT',
      headers: sessionHeaders(student.sessionCookie),
      body: buildSubmitForm({ productText: 'Producto sin PDF', productUrl: '', includeFile: false }),
    });
    expect(response.response.status).toBe(400);
  });

  it('exige bitácora completa, conversación completa y PDF antes de entregar', async () => {
    const activity = await request('/api/teacher/activities', {
      method: 'POST',
      headers: { ...sessionHeaders(teacher.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: `Requisitos de entrega ${Date.now()}`,
        classId,
        dueDate: '2026-12-31',
        activityType: 'Ensayo',
        evaluationPhase: 'pilot',
      }),
    });
    const requiredActivityId = (activity.body as { id: number }).id;
    const endpoint = `/api/student/activities/${requiredActivityId}/submission`;
    const validPdfForm = () => buildSubmitForm();

    const withoutLogbook = await request(endpoint, {
      method: 'PUT',
      headers: sessionHeaders(student.sessionCookie),
      body: validPdfForm(),
    });
    expect(withoutLogbook.response.status).toBe(400);
    expect(withoutLogbook.body).toMatchObject({
      message: expect.stringContaining('Completa la bitácora'),
    });

    await request(`/api/student/activities/${requiredActivityId}/logbook`, {
      method: 'PUT',
      headers: { ...sessionHeaders(student.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        initialIdeas: 'Ideas completas',
        prompts: 'Prompt completo',
        validationsAndDecisions: 'Decisiones completas',
        finalReflection: 'Reflexión completa',
      }),
    });
    const withoutConversation = await request(endpoint, {
      method: 'PUT',
      headers: sessionHeaders(student.sessionCookie),
      body: validPdfForm(),
    });
    expect(withoutConversation.response.status).toBe(400);
    expect(withoutConversation.body).toMatchObject({
      message: expect.stringContaining('un prompt del estudiante y una respuesta de IA'),
    });

    await request(`/api/student/activities/${requiredActivityId}/ai-conversation`, {
      method: 'PUT',
      headers: { ...sessionHeaders(student.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [
          { role: 'student', content: 'Prompt completo' },
          { role: 'ai', content: 'Respuesta completa' },
        ],
      }),
    });
    const withoutPdf = await request(endpoint, {
      method: 'PUT',
      headers: sessionHeaders(student.sessionCookie),
      body: buildSubmitForm({ includeFile: false }),
    });
    expect(withoutPdf.response.status).toBe(400);
    expect(withoutPdf.body).toMatchObject({
      message: expect.stringContaining('archivo PDF'),
    });

    const complete = await request(endpoint, {
      method: 'PUT',
      headers: sessionHeaders(student.sessionCookie),
      body: validPdfForm(),
    });
    expect(complete.response.status).toBe(200);
  });

  it('HU-19: actualizar la entrega no genera duplicados', async () => {
    const submissionRepository = dataSource.getRepository(Submission);

    const firstResponse = await request(`/api/student/activities/${activityId}/submission`, {
      method: 'PUT',
      headers: sessionHeaders(student.sessionCookie),
      body: buildSubmitForm({ productText: 'Primera versión del producto' }),
    });
    expect(firstResponse.response.status).toBe(200);

    const persistedAfterFirstSubmission = await submissionRepository.findOneOrFail({
      where: { student: { id: student.user.id }, activity: { id: activityId } },
    });

    const updateResponse = await request(`/api/student/activities/${activityId}/submission`, {
      method: 'PUT',
      headers: sessionHeaders(student.sessionCookie),
      body: buildSubmitForm({ productText: 'Versión actualizada del producto' }),
    });
    expect(updateResponse.response.status).toBe(200);

    const persistedAfterUpdate = await submissionRepository.findOneOrFail({
      where: { student: { id: student.user.id }, activity: { id: activityId } },
    });
    const persistedCount = await submissionRepository.count({
      where: { student: { id: student.user.id }, activity: { id: activityId } },
    });
    expect(persistedAfterUpdate.id).toBe(persistedAfterFirstSubmission.id);
    expect(persistedAfterUpdate.productText).toBe('Versión actualizada del producto');
    expect(persistedCount).toBe(1);

    const submissions = await request(`/api/teacher/activities/${activityId}/submissions`, {
      headers: sessionHeaders(teacher.sessionCookie),
    });
    expect(submissions.response.status).toBe(200);
    const list = submissions.body as Array<{ id: number; student: { id: number } }>;
    const studentSubmissions = list.filter(
      (submission) => submission.student.id === student.user.id,
    );
    expect(studentSubmissions).toHaveLength(1);
    expect(studentSubmissions[0].id).toBe(persistedAfterFirstSubmission.id);

    const teacherActivities = await request('/api/teacher/activities', {
      headers: sessionHeaders(teacher.sessionCookie),
    });
    const countedActivity = (teacherActivities.body as Array<{
      id: number;
      submissionCount: number;
    }>).find((activity) => activity.id === activityId);
    expect(countedActivity?.submissionCount).toBe(1);

    const detail = await request(`/api/teacher/submissions/${studentSubmissions[0].id}`, {
      headers: sessionHeaders(teacher.sessionCookie),
    });
    const body = detail.body as { productText: string };
    expect(body.productText).toBe('Versión actualizada del producto');
  });

  it('HU-19: normaliza productUrl con espacios antes de validarla', async () => {
    const response = await request(`/api/student/activities/${activityId}/submission`, {
      method: 'PUT',
      headers: sessionHeaders(student.sessionCookie),
      body: buildSubmitForm({ productUrl: '  https://ejemplo.com/entrega  ' }),
    });
    expect(response.response.status).toBe(200);
  });

  it('EP07: crea todas las preferencias activas por defecto', async () => {
    const response = await request('/api/notification-preferences', {
      headers: sessionHeaders(student.sessionCookie),
    });

    expect(response.response.status).toBe(200);
    const preferences = response.body as Array<{
      eventType: NotificationEventType;
      channels: NotificationChannel[];
    }>;
    expect(preferences).toHaveLength(Object.values(NotificationEventType).length);
    for (const eventType of Object.values(NotificationEventType)) {
      expect(preferences).toContainEqual({
        eventType,
        channels: Object.values(NotificationChannel),
      });
    }

    const persistedCount = await dataSource.getRepository(NotificationPreference).count({
      where: { user: { id: student.user.id } },
    });
    expect(persistedCount).toBe(Object.values(NotificationEventType).length);
  });

  it('EP07: guarda preferencias y las aplica inmediatamente al verificar un envío', async () => {
    const preferences = Object.values(NotificationEventType).map((eventType) => ({
      eventType,
      channels:
        eventType === NotificationEventType.NEW_ACTIVITY
          ? [NotificationChannel.PUSH, NotificationChannel.IN_APP]
          : Object.values(NotificationChannel),
    }));
    const updated = await request('/api/notification-preferences', {
      method: 'PUT',
      headers: {
        ...sessionHeaders(student.sessionCookie),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ preferences }),
    });
    expect(updated.response.status).toBe(200);

    const listed = await request('/api/notification-preferences', {
      headers: sessionHeaders(student.sessionCookie),
    });
    expect(listed.body).toContainEqual({
      eventType: NotificationEventType.NEW_ACTIVITY,
      channels: [NotificationChannel.PUSH, NotificationChannel.IN_APP],
    });

    const preferenceService = app.get(NotificationPreferencesService);
    await expect(
      preferenceService.isChannelEnabled(
        student.user.id,
        NotificationEventType.NEW_ACTIVITY,
        NotificationChannel.EMAIL,
      ),
    ).resolves.toBe(false);
    await expect(
      preferenceService.isChannelEnabled(
        student.user.id,
        NotificationEventType.NEW_ACTIVITY,
        NotificationChannel.PUSH,
      ),
    ).resolves.toBe(true);
  });

  it('EP07: exige el canal en plataforma y protege las preferencias', async () => {
    const preferences = Object.values(NotificationEventType).map((eventType) => ({
      eventType,
      channels:
        eventType === NotificationEventType.GRADE_PUBLISHED
          ? [NotificationChannel.EMAIL]
          : Object.values(NotificationChannel),
    }));
    const invalid = await request('/api/notification-preferences', {
      method: 'PUT',
      headers: {
        ...sessionHeaders(student.sessionCookie),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ preferences }),
    });
    expect(invalid.response.status).toBe(400);

    const incomplete = await request('/api/notification-preferences', {
      method: 'PUT',
      headers: {
        ...sessionHeaders(student.sessionCookie),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ preferences: preferences.slice(0, -1) }),
    });
    expect(incomplete.response.status).toBe(400);

    const anonymous = await request('/api/notification-preferences');
    expect(anonymous.response.status).toBe(401);
  });

  it('EP07: persiste el tema del usuario y lo sincroniza mediante su sesión', async () => {
    const users = dataSource.getRepository(User);
    const beforeUpdate = await users.findOneByOrFail({ id: student.user.id });
    expect(beforeUpdate.theme).toBe(UserTheme.SYSTEM);

    const updated = await request('/api/users/me/preferences', {
      method: 'PATCH',
      headers: {
        ...sessionHeaders(student.sessionCookie),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ theme: UserTheme.DARK }),
    });
    expect(updated.response.status).toBe(200);
    expect(updated.body).toEqual({ theme: UserTheme.DARK });

    const persisted = await users.findOneByOrFail({ id: student.user.id });
    expect(persisted.theme).toBe(UserTheme.DARK);

    const sessionUser = await request('/api/auth/me', {
      headers: sessionHeaders(student.sessionCookie),
    });
    expect(sessionUser.response.status).toBe(200);
    expect(sessionUser.body).toMatchObject({ id: student.user.id, theme: UserTheme.DARK });
  });

  it('EP07: rechaza temas inválidos y protege la preferencia de usuario', async () => {
    const invalid = await request('/api/users/me/preferences', {
      method: 'PATCH',
      headers: {
        ...sessionHeaders(student.sessionCookie),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ theme: 'sepia' }),
    });
    expect(invalid.response.status).toBe(400);

    const anonymous = await request('/api/users/me/preferences', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ theme: UserTheme.LIGHT }),
    });
    expect(anonymous.response.status).toBe(401);

    const persisted = await dataSource.getRepository(User).findOneByOrFail({ id: student.user.id });
    expect(persisted.theme).toBe(UserTheme.DARK);
  });

  it('HU-41: persiste la configuracion de accesibilidad y la sincroniza con la sesion', async () => {
    const users = dataSource.getRepository(User);
    const beforeUpdate = await users.findOneByOrFail({ id: student.user.id });
    expect(beforeUpdate.accessibilitySettings).toEqual(DEFAULT_ACCESSIBILITY_SETTINGS);

    const accessibilitySettings = {
      fontSize: 135,
      highContrast: true,
      reducedMotion: true,
    };
    const updated = await request('/api/users/me/preferences', {
      method: 'PATCH',
      headers: {
        ...sessionHeaders(student.sessionCookie),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ accessibilitySettings }),
    });

    expect(updated.response.status).toBe(200);
    expect(updated.body).toEqual({ accessibilitySettings });
    const persisted = await users.findOneByOrFail({ id: student.user.id });
    expect(persisted.accessibilitySettings).toEqual(accessibilitySettings);

    const sessionUser = await request('/api/auth/me', {
      headers: sessionHeaders(student.sessionCookie),
    });
    expect(sessionUser.response.status).toBe(200);
    expect(sessionUser.body).toMatchObject({ accessibilitySettings });
  });

  it('HU-41: rechaza configuraciones de accesibilidad incompletas o fuera de rango', async () => {
    const invalidSettings = [
      { fontSize: 99, highContrast: false, reducedMotion: false },
      { fontSize: 151, highContrast: false, reducedMotion: false },
      { fontSize: 125.5, highContrast: false, reducedMotion: false },
      { fontSize: '125', highContrast: false, reducedMotion: false },
      { fontSize: 125, highContrast: 'yes', reducedMotion: false },
      { fontSize: 125, highContrast: false },
      { fontSize: 125, highContrast: false, reducedMotion: false, unknown: true },
    ];

    for (const accessibilitySettings of invalidSettings) {
      const response = await request('/api/users/me/preferences', {
        method: 'PATCH',
        headers: {
          ...sessionHeaders(student.sessionCookie),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ accessibilitySettings }),
      });
      expect(response.response.status).toBe(400);
    }

    const anonymous = await request('/api/users/me/preferences', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accessibilitySettings: DEFAULT_ACCESSIBILITY_SETTINGS }),
    });
    expect(anonymous.response.status).toBe(401);
  });

  // ─── HU-34: Notificaciones push cuando el docente publica calificación ────────

  async function createEvaluatedSubmission() {
    // Crear actividad nueva para cada test (evita contaminación de estado)
    const activity = await request('/api/teacher/activities', {
      method: 'POST',
      headers: { ...sessionHeaders(teacher.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: `Actividad HU-34 ${Date.now()}`,
        classId,
        dueDate: '2026-12-31',
        activityType: 'Ensayo',
        evaluationPhase: 'pilot',
      }),
    });
    const newActivityId = (activity.body as { id: number }).id;
    await prepareRequiredEvidence(newActivityId);

    // El estudiante entrega
    const form = buildSubmitForm({ productText: 'Producto para HU-34' });
    await request(`/api/student/activities/${newActivityId}/submission`, {
      method: 'PUT',
      headers: sessionHeaders(student.sessionCookie),
      body: form,
    });

    // Obtener submissionId
    const subs = await request(`/api/teacher/activities/${newActivityId}/submissions`, {
      headers: sessionHeaders(teacher.sessionCookie),
    });
    const submId = (subs.body as Array<{ id: number }>)[0].id;

    return { newActivityId, submId, activityTitle: `Actividad HU-34 ${Date.now()}` };
  }

  it('permite al docente corregir una nota publicada y la actualiza para el estudiante sin reabrir la entrega', async () => {
    const { newActivityId, submId } = await createEvaluatedSubmission();
    const beforePublication = await request(`/api/teacher/submissions/${submId}/published-grade`, {
      method: 'PUT', headers: { ...sessionHeaders(teacher.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({ gradePercentage: 90 }),
    });
    expect(beforePublication.response.status).toBe(200);
    // Exercise legacy rubric-based correction independently from the new saved draft override.
    await dataSource.getRepository(Submission).update(submId, { publishedGradePercentage: null });
    const rubric = await request('/api/teacher/rubrics', {
      method: 'POST', headers: { ...sessionHeaders(teacher.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Rúbrica para corregir nota publicada', criteria: buildCriteria() }),
    });
    expect(rubric.response.status).toBe(201);
    expect((await request(`/api/teacher/activities/${newActivityId}/rubric`, {
      method: 'PUT', headers: { ...sessionHeaders(teacher.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({ rubricId: (rubric.body as { id: number }).id }),
    })).response.status).toBe(200);
    expect((await request(`/api/teacher/activities/${newActivityId}/evaluation`, { method: 'POST', headers: sessionHeaders(teacher.sessionCookie) })).response.status).toBe(201);
    const detail = await request(`/api/teacher/submissions/${submId}`, { headers: sessionHeaders(teacher.sessionCookie) });
    const valuations = (detail.body as { valuations: Array<{ id: number }> }).valuations;
    expect(valuations.length).toBeGreaterThan(0);
    for (const valuation of valuations) {
      expect((await request(`/api/teacher/submissions/${submId}/valuations/${valuation.id}`, {
        method: 'PUT', headers: { ...sessionHeaders(teacher.sessionCookie), 'Content-Type': 'application/json' },
        body: JSON.stringify({ teacherValue: 3, teacherComment: 'Valoración publicada' }),
      })).response.status).toBe(200);
    }
    expect((await request(`/api/teacher/submissions/${submId}/close`, { method: 'PUT', headers: sessionHeaders(teacher.sessionCookie) })).response.status).toBe(200);
    const before = await dataSource.getRepository(Submission).findOneByOrFail({ id: submId });
    const notifications = await dataSource.getRepository(Notification).count({ where: { user: { id: student.user.id }, activityId: newActivityId, type: NotificationType.GRADE_PUBLISHED } });
    const endpoint = `/api/teacher/submissions/${submId}/valuations/${valuations[0].id}`;
    const save = (body: unknown, cookie = teacher.sessionCookie) => request(endpoint, {
      method: 'PUT', headers: { ...sessionHeaders(cookie), 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    expect((await save({ teacherValue: 4, teacherComment: 'Corrección docente posterior a publicación' })).response.status).toBe(200);
    const expectedLevel = 3 + 1 / valuations.length;
    const results = await request(`/api/student/activities/${newActivityId}/results`, { headers: sessionHeaders(student.sessionCookie) });
    expect(results.response.status).toBe(200);
    expect((results.body as { finalScore: number }).finalScore).toBeCloseTo(expectedLevel);
    expect(results.body).toMatchObject({ status: 'evaluated', valuations: expect.arrayContaining([expect.objectContaining({ id: valuations[0].id, teacherValue: 4, confirmed: true, teacherComment: 'Corrección docente posterior a publicación' })]) });
    const teacherDetail = await request(`/api/teacher/submissions/${submId}`, { headers: sessionHeaders(teacher.sessionCookie) });
    expect(teacherDetail.body).toMatchObject({ status: 'evaluated', teacherGradePercentage: Math.round(((expectedLevel - 1) / 3) * 10_000) / 100 });
    const activityList = await request('/api/student/activities?filter=all', { headers: sessionHeaders(student.sessionCookie) });
    expect((activityList.body as Array<{ id: number; finalScore: number }>).find((item) => item.id === newActivityId)?.finalScore).toBeCloseTo(expectedLevel);
    expect((await save({ teacherValue: 1 }, student.sessionCookie)).response.status).toBe(403);
    const users = dataSource.getRepository(User);
    const otherEmail = 'otro.docente.correccion@unah.edu.hn';
    await users.save(users.create({ email: otherEmail, name: 'Otro docente', passwordHash: await app.get(AuthService).hashPassword('OtroDocente123!'), role: UserRole.TEACHER, active: true }));
    const otherLogin = await request('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: otherEmail, password: 'OtroDocente123!' }) });
    expect((await save({ teacherValue: 1 }, readSessionCookie(otherLogin.response))).response.status).toBe(404);
    for (const invalid of [{ teacherValue: 0 }, { teacherValue: 5 }, { teacherValue: 2.5 }, { teacherValue: 4, status: 'submitted' }]) {
      expect((await save(invalid)).response.status).toBe(400);
    }
    const gradeEndpoint = `/api/teacher/submissions/${submId}/published-grade`;
    const setGrade = (body: unknown, cookie = teacher.sessionCookie) => request(gradeEndpoint, {
      method: 'PUT', headers: { ...sessionHeaders(cookie), 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const criteriaBefore = await dataSource.getRepository(Valuation).find({ where: { submission: { id: submId } } });
    for (const gradePercentage of [0, 100, 90.48, 83.25]) {
      const changed = await setGrade({ gradePercentage });
      expect(changed.response.status).toBe(200);
      expect(changed.body).toEqual({ submissionId: submId, gradePercentage });
      const published = await request(`/api/student/activities/${newActivityId}/results`, { headers: sessionHeaders(student.sessionCookie) });
      expect(published.body).toMatchObject({ gradePercentage, status: 'evaluated' });
      const ownDetail = await request(`/api/teacher/submissions/${submId}`, { headers: sessionHeaders(teacher.sessionCookie) });
      expect(ownDetail.body).toMatchObject({ teacherGradePercentage: gradePercentage });
    }
    for (const invalid of [{ gradePercentage: -1 }, { gradePercentage: 101 }, { gradePercentage: 90.481 }, { gradePercentage: '90' }, { gradePercentage: null }, {}, { gradePercentage: 75, status: 'submitted' }]) {
      expect((await setGrade(invalid)).response.status).toBe(400);
    }
    expect((await setGrade({ gradePercentage: 10 }, student.sessionCookie)).response.status).toBe(403);
    expect((await setGrade({ gradePercentage: 10 }, readSessionCookie(otherLogin.response))).response.status).toBe(404);
    const revisedActivities = await request('/api/student/activities?filter=all', { headers: sessionHeaders(student.sessionCookie) });
    expect((revisedActivities.body as Array<{ id: number; finalScore: number }>).find((item) => item.id === newActivityId)?.finalScore).toBeCloseTo(1 + 83.25 * 3 / 100);
    const projection = await request(`/api/student/classes/${classId}/projection`, { headers: sessionHeaders(student.sessionCookie) });
    expect((projection.body as { activities: Array<{ id: number; percentage: number }> }).activities.find((item) => item.id === newActivityId)?.percentage).toBe(83.25);
    const chart = await request(`/api/student/performance-chart?classId=${classId}`, { headers: sessionHeaders(student.sessionCookie) });
    const chartData = chart.body as { activities: Array<{ id: number }>; myGrades: number[] };
    expect(chartData.myGrades[chartData.activities.findIndex((item) => item.id === newActivityId)]).toBe(83.25);
    const criteriaAfter = await dataSource.getRepository(Valuation).find({ where: { submission: { id: submId } } });
    const values = (rows: Valuation[]) => rows.map(({ id, teacherValue, teacherComment, aiValue, aiExplanation, confirmed, updatedAt }) => ({ id, teacherValue, teacherComment, aiValue, aiExplanation, confirmed, updatedAt }));
    expect(values(criteriaAfter)).toEqual(values(criteriaBefore));
    expect(await dataSource.getRepository(Submission).findOneByOrFail({ id: submId })).toEqual({ ...before, publishedGradePercentage: 83.25 });
    expect(await dataSource.getRepository(Notification).count({ where: { user: { id: student.user.id }, activityId: newActivityId, type: NotificationType.GRADE_PUBLISHED } })).toBe(notifications);
    expect((await request(`/api/student/activities/${newActivityId}/submission`, { method: 'PUT', headers: sessionHeaders(student.sessionCookie), body: buildSubmitForm() })).response.status).toBe(409);
  });

  it('bloquea toda modificacion del estudiante despues de publicar la evaluacion', async () => {
    const { newActivityId, submId } = await createEvaluatedSubmission();
    const feedback = 'Retroalimentacion publicada e inmutable';
    const feedbackResponse = await request(`/api/teacher/submissions/${submId}/feedback`, {
      method: 'PUT',
      headers: { ...sessionHeaders(teacher.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({ feedback }),
    });
    expect(feedbackResponse.response.status).toBe(200);

    const closeResponse = await request(`/api/teacher/submissions/${submId}/close`, {
      method: 'PUT',
      headers: sessionHeaders(teacher.sessionCookie),
    });
    expect(closeResponse.response.status).toBe(200);

    const submissionRepository = dataSource.getRepository(Submission);
    const before = await submissionRepository.findOneByOrFail({ id: submId });
    expect(before.status).toBe(SubmissionStatus.EVALUATED);

    const attempts = await Promise.all([
      request(`/api/student/activities/${newActivityId}/submission`, {
        method: 'PUT',
        headers: sessionHeaders(student.sessionCookie),
        body: buildSubmitForm({ productText: 'Intento de reemplazar el producto evaluado' }),
      }),
      request(`/api/student/activities/${newActivityId}/logbook`, {
        method: 'PUT',
        headers: { ...sessionHeaders(student.sessionCookie), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          initialIdeas: 'Ideas modificadas',
          prompts: 'Prompts modificados',
          validationsAndDecisions: 'Decisiones modificadas',
          finalReflection: 'Reflexion modificada',
        }),
      }),
      request(`/api/student/activities/${newActivityId}/ai-conversation`, {
        method: 'PUT',
        headers: { ...sessionHeaders(student.sessionCookie), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: [
            { role: 'student', content: 'Prompt modificado' },
            { role: 'ai', content: 'Respuesta modificada' },
          ],
        }),
      }),
      request(`/api/student/activities/${newActivityId}/ai-declaration`, {
        method: 'PUT',
        headers: { ...sessionHeaders(student.sessionCookie), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          toolName: 'Otra herramienta',
          usageLevel: 3,
          purpose: 'Cambiar la declaracion evaluada',
          promptSummary: 'Cambiar los prompts evaluados',
        }),
      }),
    ]);

    for (const attempt of attempts) {
      expect(attempt.response.status).toBe(409);
      expect(attempt.body).toMatchObject({
        message: 'La entrega ya fue evaluada y su evidencia no puede modificarse',
      });
    }

    const after = await submissionRepository.findOneByOrFail({ id: submId });
    expect(after).toMatchObject({
      status: SubmissionStatus.EVALUATED,
      evaluationStatus: EvaluationStatus.VALIDATED,
      productText: before.productText,
      feedback,
    });
    expect(after.submittedAt?.getTime()).toBe(before.submittedAt?.getTime());

    const persistedLogbook = await request(`/api/student/activities/${newActivityId}/logbook`, {
      headers: sessionHeaders(student.sessionCookie),
    });
    expect(persistedLogbook.body).toMatchObject({
      initialIdeas: 'Ideas iniciales de prueba',
      prompts: 'Prompt registrado para la entrega',
      validationsAndDecisions: 'Validaciones y decisiones documentadas',
      finalReflection: 'Reflexión final documentada',
    });

    const persistedConversation = await request(
      `/api/student/activities/${newActivityId}/ai-conversation`,
      { headers: sessionHeaders(student.sessionCookie) },
    );
    expect(persistedConversation.body).toMatchObject({
      messages: [
        expect.objectContaining({ role: 'student', content: 'Prompt obligatorio de prueba' }),
        expect.objectContaining({ role: 'ai', content: 'Respuesta obligatoria de prueba' }),
      ],
    });
  });

  it('HU-34: crea una notificación al publicar la calificación', async () => {
    const { submId } = await createEvaluatedSubmission();

    const countBefore = await dataSource.getRepository(Notification).count({
      where: { user: { id: student.user.id }, type: NotificationType.GRADE_PUBLISHED },
    });

    await request(`/api/teacher/submissions/${submId}/close`, {
      method: 'PUT',
      headers: sessionHeaders(teacher.sessionCookie),
    });

    const countAfter = await dataSource.getRepository(Notification).count({
      where: { user: { id: student.user.id }, type: NotificationType.GRADE_PUBLISHED },
    });
    expect(countAfter).toBe(countBefore + 1);
  });

  it('HU-34: el título de la notificación contiene el nombre de la actividad', async () => {
    const activity = await request('/api/teacher/activities', {
      method: 'POST',
      headers: { ...sessionHeaders(teacher.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Actividad con título verificable',
        classId,
        dueDate: '2026-12-31',
        activityType: 'Proyecto',
        evaluationPhase: 'pilot',
      }),
    });
    const newActivityId = (activity.body as { id: number }).id;
    await prepareRequiredEvidence(newActivityId);
    const form = buildSubmitForm({ productText: 'Producto verificable' });
    await request(`/api/student/activities/${newActivityId}/submission`, {
      method: 'PUT',
      headers: sessionHeaders(student.sessionCookie),
      body: form,
    });
    const subs = await request(`/api/teacher/activities/${newActivityId}/submissions`, {
      headers: sessionHeaders(teacher.sessionCookie),
    });
    const submId = (subs.body as Array<{ id: number }>)[0].id;

    await request(`/api/teacher/submissions/${submId}/close`, {
      method: 'PUT',
      headers: sessionHeaders(teacher.sessionCookie),
    });

    // Buscar la notificación específica para esta actividad
    const notif = await dataSource.getRepository(Notification).findOne({
      where: {
        user: { id: student.user.id },
        type: NotificationType.GRADE_PUBLISHED,
        activityId: newActivityId,
      },
    });
    expect(notif).not.toBeNull();
    expect(notif!.title).toContain('Actividad con título verificable');
  });

  it('HU-34: una sola notificación aunque se repita el cierre', async () => {
    const { submId } = await createEvaluatedSubmission();

    await request(`/api/teacher/submissions/${submId}/close`, {
      method: 'PUT',
      headers: sessionHeaders(teacher.sessionCookie),
    });
    // Segundo cierre — debe ser idempotente
    await request(`/api/teacher/submissions/${submId}/close`, {
      method: 'PUT',
      headers: sessionHeaders(teacher.sessionCookie),
    });

    const submission = await dataSource.getRepository(Submission).findOneByOrFail({ id: submId });
    // El campo notificationSentAt debe seguir siendo la misma fecha (no nulo, no duplicado)
    expect(submission.notificationSentAt).not.toBeNull();

    const notifications = await dataSource.getRepository(Notification).find({
      where: {
        user: { id: student.user.id },
        type: NotificationType.GRADE_PUBLISHED,
      },
      order: { createdAt: 'DESC' },
    });
    // Solo debe existir UNA notificación para este submId
    const forThisActivity = notifications.filter((n) =>
      n.activityId === submission.activity.id,
    );
    expect(forThisActivity).toHaveLength(1);
  });

  it('HU-34: respeta la preferencia Push desactivada — no envía push pero sí notificación in-app', async () => {
    // Desactivar PUSH para GRADE_PUBLISHED
    const preferences = Object.values(NotificationEventType).map((eventType) => ({
      eventType,
      channels:
        eventType === NotificationEventType.GRADE_PUBLISHED
          ? [NotificationChannel.IN_APP]
          : Object.values(NotificationChannel),
    }));
    await request('/api/notification-preferences', {
      method: 'PUT',
      headers: { ...sessionHeaders(student.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({ preferences }),
    });

    const { submId } = await createEvaluatedSubmission();
    const countBefore = await dataSource.getRepository(Notification).count({
      where: { user: { id: student.user.id }, type: NotificationType.GRADE_PUBLISHED },
    });

    await request(`/api/teacher/submissions/${submId}/close`, {
      method: 'PUT',
      headers: sessionHeaders(teacher.sessionCookie),
    });

    // Notificación in-app sí debe crearse
    const countAfter = await dataSource.getRepository(Notification).count({
      where: { user: { id: student.user.id }, type: NotificationType.GRADE_PUBLISHED },
    });
    expect(countAfter).toBe(countBefore + 1);

    // Restaurar preferencias
    const allChannels = Object.values(NotificationEventType).map((eventType) => ({
      eventType,
      channels: Object.values(NotificationChannel),
    }));
    await request('/api/notification-preferences', {
      method: 'PUT',
      headers: { ...sessionHeaders(student.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({ preferences: allChannels }),
    });
  });

  it('HU-34: GET /notifications devuelve solo no leídas de los últimos 30 días', async () => {
    // Marcar todas como leídas primero
    await request('/api/notifications/read-all', {
      method: 'PUT',
      headers: sessionHeaders(student.sessionCookie),
    });

    // Crear una notificación nueva
    const { submId } = await createEvaluatedSubmission();
    await request(`/api/teacher/submissions/${submId}/close`, {
      method: 'PUT',
      headers: sessionHeaders(teacher.sessionCookie),
    });

    const response = await request('/api/notifications', {
      headers: sessionHeaders(student.sessionCookie),
    });
    expect(response.response.status).toBe(200);
    const list = response.body as Array<{ read: boolean; createdAt: string }>;

    // Todas deben ser no leídas
    expect(list.every((n) => !n.read)).toBe(true);

    // Todas deben estar dentro de los últimos 30 días
    const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
    expect(list.every((n) => new Date(n.createdAt).getTime() >= cutoff)).toBe(true);
  });

  it('HU-34: conteo del badge devuelve solo no leídas', async () => {
    // Marcar todas como leídas
    await request('/api/notifications/read-all', {
      method: 'PUT',
      headers: sessionHeaders(student.sessionCookie),
    });

    const countZero = await request('/api/notifications/unread-count', {
      headers: sessionHeaders(student.sessionCookie),
    });
    expect((countZero.body as { count: number }).count).toBe(0);

    // Crear una nueva
    const { submId } = await createEvaluatedSubmission();
    await request(`/api/teacher/submissions/${submId}/close`, {
      method: 'PUT',
      headers: sessionHeaders(teacher.sessionCookie),
    });

    const countOne = await request('/api/notifications/unread-count', {
      headers: sessionHeaders(student.sessionCookie),
    });
    expect((countOne.body as { count: number }).count).toBeGreaterThanOrEqual(1);
  });

  it('HU-34: marcar una notificación como leída la elimina del listado', async () => {
    const { submId } = await createEvaluatedSubmission();
    await request(`/api/teacher/submissions/${submId}/close`, {
      method: 'PUT',
      headers: sessionHeaders(teacher.sessionCookie),
    });

    const listBefore = await request('/api/notifications', {
      headers: sessionHeaders(student.sessionCookie),
    });
    const notifications = listBefore.body as Array<{ id: number }>;
    expect(notifications.length).toBeGreaterThan(0);

    const notifId = notifications[0].id;
    const markRead = await request(`/api/notifications/${notifId}/read`, {
      method: 'PUT',
      headers: sessionHeaders(student.sessionCookie),
    });
    expect(markRead.response.status).toBe(200);

    // Ya no debe aparecer en el listado (solo no leídas)
    const listAfter = await request('/api/notifications', {
      headers: sessionHeaders(student.sessionCookie),
    });
    const ids = (listAfter.body as Array<{ id: number }>).map((n) => n.id);
    expect(ids).not.toContain(notifId);
  });

  it('HU-34: marcar todas como leídas vacía el listado', async () => {
    const { submId } = await createEvaluatedSubmission();
    await request(`/api/teacher/submissions/${submId}/close`, {
      method: 'PUT',
      headers: sessionHeaders(teacher.sessionCookie),
    });

    const markAll = await request('/api/notifications/read-all', {
      method: 'PUT',
      headers: sessionHeaders(student.sessionCookie),
    });
    expect(markAll.response.status).toBe(200);

    const listAfter = await request('/api/notifications', {
      headers: sessionHeaders(student.sessionCookie),
    });
    expect((listAfter.body as Array<unknown>)).toHaveLength(0);

    const count = await request('/api/notifications/unread-count', {
      headers: sessionHeaders(student.sessionCookie),
    });
    expect((count.body as { count: number }).count).toBe(0);
  });

  it('HU-34: aislamiento entre estudiantes — uno no ve las notificaciones del otro', async () => {
    // Crear segundo estudiante
    const users = dataSource.getRepository(User);
    const authService = app.get(AuthService);
    await users.save(users.create({
      email: 'estudiante.aislado@unah.edu.hn',
      name: 'Estudiante aislado',
      passwordHash: await authService.hashPassword('Aislado123!'),
      role: UserRole.STUDENT,
      active: true,
    }));
    const login2 = await request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'estudiante.aislado@unah.edu.hn', password: 'Aislado123!' }),
    });
    const cookie2 = readSessionCookie(login2.response);

    const { submId } = await createEvaluatedSubmission();
    await request(`/api/teacher/submissions/${submId}/close`, {
      method: 'PUT',
      headers: sessionHeaders(teacher.sessionCookie),
    });

    // El segundo estudiante no debe ver notificaciones del primero
    const list2 = await request('/api/notifications', {
      headers: sessionHeaders(cookie2),
    });
    // Puede fallar con 403 (no es estudiante de clase) o devolver lista vacía — ambos son correctos
    const status = list2.response.status;
    expect(status === 200 || status === 403).toBe(true);
    if (status === 200) {
      expect((list2.body as Array<unknown>)).toHaveLength(0);
    }
  });

  it('HU-34/HU-30: cada usuario autenticado consulta sus avisos y el anónimo no accede', async () => {
    const teacherAttempt = await request('/api/notifications', {
      headers: sessionHeaders(teacher.sessionCookie),
    });
    expect(teacherAttempt.response.status).toBe(200);
    expect(Array.isArray(teacherAttempt.body)).toBe(true);

    const anonAttempt = await request('/api/notifications');
    expect(anonAttempt.response.status).toBe(401);
  });

  it('HU-34: registrar y eliminar suscripción push', async () => {
    const endpoint = 'https://fcm.googleapis.com/fcm/send/test-endpoint-hu34';

    const save = await request('/api/notifications/push-subscriptions', {
      method: 'POST',
      headers: { ...sessionHeaders(student.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint, p256dh: 'clave-publica-test', auth: 'auth-test' }),
    });
    expect(save.response.status).toBe(201);

    const saved = await dataSource.getRepository(PushSubscriptionEntity).findOne({
      where: { endpoint },
    });
    expect(saved).not.toBeNull();
    expect(saved?.user.id).toBe(student.user.id);

    const del = await request('/api/notifications/push-subscriptions', {
      method: 'DELETE',
      headers: { ...sessionHeaders(student.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint }),
    });
    expect(del.response.status).toBe(200);

    const deleted = await dataSource.getRepository(PushSubscriptionEntity).findOne({
      where: { endpoint },
    });
    expect(deleted).toBeNull();
  });

  it('HU-34: suscripción de dispositivo compartido se reasigna al nuevo usuario', async () => {
    const endpoint = 'https://fcm.googleapis.com/fcm/send/shared-device-hu34';

    // Primer usuario registra el endpoint
    await request('/api/notifications/push-subscriptions', {
      method: 'POST',
      headers: { ...sessionHeaders(student.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint, p256dh: 'clave-publica-shared', auth: 'auth-shared' }),
    });

    // Segundo usuario registra el mismo endpoint (dispositivo compartido)
    const users = dataSource.getRepository(User);
    const authService = app.get(AuthService);
    await users.save(users.create({
      email: 'estudiante.shared@unah.edu.hn',
      name: 'Estudiante shared',
      passwordHash: await authService.hashPassword('Shared123!'),
      role: UserRole.STUDENT,
      active: true,
    }));
    const loginShared = await request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'estudiante.shared@unah.edu.hn', password: 'Shared123!' }),
    });
    const cookieShared = readSessionCookie(loginShared.response);
    const sharedUser = (loginShared.body as { user: { id: number } }).user;

    await request('/api/notifications/push-subscriptions', {
      method: 'POST',
      headers: { ...sessionHeaders(cookieShared), 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint, p256dh: 'clave-publica-shared-2', auth: 'auth-shared-2' }),
    });

    const sub = await dataSource.getRepository(PushSubscriptionEntity).findOne({
      where: { endpoint },
    });
    // Debe estar reasignado al nuevo usuario
    expect(sub?.user.id).toBe(sharedUser.id);
  });

  it('HU-34: GET /student/activities/:id/results oculta datos antes de evaluated', async () => {
    const activity = await request('/api/teacher/activities', {
      method: 'POST',
      headers: { ...sessionHeaders(teacher.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Actividad resultados ocultos',
        classId,
        dueDate: '2026-12-31',
        activityType: 'Ensayo',
        evaluationPhase: 'pilot',
      }),
    });
    const newActivityId = (activity.body as { id: number }).id;
    await prepareRequiredEvidence(newActivityId);
    const form = buildSubmitForm({ productText: 'Producto para resultados' });
    await request(`/api/student/activities/${newActivityId}/submission`, {
      method: 'PUT',
      headers: sessionHeaders(student.sessionCookie),
      body: form,
    });

    // Antes de evaluated: valuations debe estar vacío
    const subs = await request(`/api/teacher/activities/${newActivityId}/submissions`, {
      headers: sessionHeaders(teacher.sessionCookie),
    });
    const submId = (subs.body as Array<{ id: number }>)[0].id;
    await request(`/api/teacher/submissions/${submId}/feedback`, {
      method: 'PUT',
      headers: { ...sessionHeaders(teacher.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({ feedback: 'Retroalimentación todavía no publicada' }),
    });

    const resultsBefore = await request(`/api/student/activities/${newActivityId}/results`, {
      headers: sessionHeaders(student.sessionCookie),
    });
    expect(resultsBefore.response.status).toBe(200);
    const body = resultsBefore.body as {
      status: string;
      valuations: unknown[];
      finalScore: null;
      feedback: string;
    };
    expect(body.status).toBe(SubmissionStatus.SUBMITTED);
    expect(body.valuations).toHaveLength(0);
    expect(body.finalScore).toBeNull();
    expect(body.feedback).toBe('');

    // Publicar la evaluación
    await request(`/api/teacher/submissions/${submId}/close`, {
      method: 'PUT',
      headers: sessionHeaders(teacher.sessionCookie),
    });

    // Después de evaluated: status debe ser evaluated
    const resultsAfter = await request(`/api/student/activities/${newActivityId}/results`, {
      headers: sessionHeaders(student.sessionCookie),
    });
    expect(resultsAfter.response.status).toBe(200);
    expect(resultsAfter.body).toMatchObject({
      status: SubmissionStatus.EVALUATED,
      feedback: 'Retroalimentación todavía no publicada',
    });
  });

  it('HU-34: GET /notifications/badge-stream existe y requiere autenticación', async () => {
    // Anónimo debe recibir 401
    const anonSse = await request('/api/notifications/badge-stream');
    expect(anonSse.response.status).toBe(401);

    // El docente tambiÃ©n tiene bandeja de notificaciones. Comprobamos que el
    // stream estÃ¡ autenticado y cerramos la conexiÃ³n permanente del SSE.
    const controller = new AbortController();
    const teacherSse = await fetch(`${baseUrl}/api/notifications/badge-stream`, {
      headers: sessionHeaders(teacher.sessionCookie),
      signal: controller.signal,
    });
    expect(teacherSse.status).toBe(200);
    expect(teacherSse.headers.get('content-type')).toContain('text/event-stream');
    await teacherSse.body?.cancel();
    controller.abort();
  });

  it('HU-34: el stream autenticado emite el nuevo conteo al publicar una calificación', async () => {
    const { submId } = await createEvaluatedSubmission();
    const abortController = new AbortController();
    const response = await fetch(`${baseUrl}/api/notifications/badge-stream`, {
      headers: {
        ...sessionHeaders(student.sessionCookie),
        Origin: 'http://localhost:5173',
      },
      signal: abortController.signal,
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(response.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    expect(response.headers.get('access-control-allow-credentials')).toBe('true');
    expect(response.body).not.toBeNull();

    const reader = response.body!.getReader();
    try {
      await request(`/api/teacher/submissions/${submId}/close`, {
        method: 'PUT',
        headers: sessionHeaders(teacher.sessionCookie),
      });

      const decoder = new TextDecoder();
      let received = '';
      for (let attempt = 0; attempt < 5 && !received.includes('"count"'); attempt += 1) {
        let timeout: ReturnType<typeof setTimeout> | undefined;
        const chunk = await Promise.race([
          reader.read(),
          new Promise<never>((_resolve, reject) => {
            timeout = setTimeout(() => reject(new Error('El evento SSE no fue recibido')), 3000);
          }),
        ]).finally(() => {
          if (timeout) clearTimeout(timeout);
        });

        if (chunk.done) break;
        received += decoder.decode(chunk.value, { stream: true });
      }

      expect(received).toMatch(/data:\s*\{\s*"count":\d+\s*\}/);
    } finally {
      await reader.cancel().catch(() => undefined);
      abortController.abort();
    }
  });

  let hu33FixturePromise: Promise<{
    classId: number;
    submittedDates: [string, string];
  }> | null = null;

  function createHu33Fixture() {
    if (hu33FixturePromise) return hu33FixturePromise;

    hu33FixturePromise = (async () => {
      const suffix = Date.now();
      const users = dataSource.getRepository(User);
      const classes = dataSource.getRepository(AcademicClass);
      const enrollments = dataSource.getRepository(Enrollment);
      const activities = dataSource.getRepository(Activity);
      const submissions = dataSource.getRepository(Submission);
      const valuations = dataSource.getRepository(Valuation);
      const teacherEntity = await users.findOneByOrFail({ id: teacher.user.id });
      const studentEntity = await users.findOneByOrFail({ id: student.user.id });
      const peer = await users.save(users.create({
        email: `hu33.peer.${suffix}@unah.edu.hn`,
        name: 'Compañero HU-33',
        passwordHash: 'sin-inicio-de-sesion',
        role: UserRole.STUDENT,
        active: true,
      }));
      const studentWithoutSubmission = await users.save(users.create({
        email: `hu33.no-submission.${suffix}@unah.edu.hn`,
        name: 'Estudiante sin entrega HU-33',
        passwordHash: 'sin-inicio-de-sesion',
        role: UserRole.STUDENT,
        active: true,
      }));
      const academicClass = await classes.save(classes.create({
        name: 'Clase exclusiva HU-33',
        legacySubject: 'Clase exclusiva HU-33',
        section: '1600',
        code: `HU33-${suffix}`,
        period: 'III PAC 2026',
        teacher: teacherEntity,
      }));

      await enrollments.save([
        enrollments.create({ student: studentEntity, academicClass, active: true }),
        enrollments.create({ student: peer, academicClass, active: true }),
        enrollments.create({ student: studentWithoutSubmission, academicClass, active: true }),
      ]);

      const activityDefinitions = [
        {
          title: 'Actividad posterior HU-33',
          dueDate: '2026-04-20',
          submittedAt: '2026-04-19T16:30:00.000Z',
          studentValue: 2,
          peerValue: 4,
          status: SubmissionStatus.EVALUATED,
        },
        {
          title: 'Actividad inicial HU-33',
          dueDate: '2026-03-10',
          submittedAt: '2026-03-08T14:00:00.000Z',
          studentValue: 1,
          peerValue: 3,
          status: SubmissionStatus.EVALUATED,
        },
        {
          title: 'Actividad pendiente HU-33',
          dueDate: '2026-05-15',
          submittedAt: '2026-05-14T12:00:00.000Z',
          studentValue: 4,
          peerValue: null,
          status: SubmissionStatus.SUBMITTED,
        },
      ] as const;

      const saveSubmission = async (
        activity: Activity,
        owner: User,
        status: SubmissionStatus,
        submittedAt: string,
        teacherValue: number | null,
      ) => {
        const submission = await submissions.save(submissions.create({
          student: owner,
          activity,
          status,
          evaluationStatus:
            status === SubmissionStatus.EVALUATED
              ? EvaluationStatus.VALIDATED
              : EvaluationStatus.ANALYZED,
          manualReviewRequired: false,
          submittedAt: new Date(submittedAt),
          productText: 'Evidencia para HU-33',
          productUrl: '',
          fileName: null,
          fileMimeType: null,
          fileBase64: null,
          notificationSentAt: null,
        }));

        if (teacherValue !== null) {
          await valuations.save(valuations.create({
            activity,
            submission,
            dimension: 'Análisis',
            criterion: 'Criterio HU-33',
            aiValue: null,
            aiExplanation: '',
            teacherValue,
            teacherComment: 'Calificación para la gráfica',
            confirmed: true,
          }));
        }
      };

      for (const definition of activityDefinitions) {
        const activity = await activities.save(activities.create({
          title: definition.title,
          subject: academicClass.name,
          dueDate: definition.dueDate,
          activityType: 'Proyecto',
          evaluationPhase: ActivityPhase.PILOT,
          learningOutcomes: [],
          teacher: teacherEntity,
          academicClass,
          manualEvaluationRequired: false,
          published: true,
          weight: 1,
          rubric: null,
        }));
        await saveSubmission(
          activity,
          studentEntity,
          definition.status,
          definition.submittedAt,
          definition.studentValue,
        );
        if (definition.peerValue !== null) {
          await saveSubmission(
            activity,
            peer,
            SubmissionStatus.EVALUATED,
            definition.submittedAt,
            definition.peerValue,
          );
        }
      }

      return {
        classId: academicClass.id,
        submittedDates: [
          activityDefinitions[1].submittedAt,
          activityDefinitions[0].submittedAt,
        ],
      };
    })();

    return hu33FixturePromise;
  }

  it('HU-33: devuelve notas y promedio cronológicos con tendencia y fecha real de entrega', async () => {
    const fixture = await createHu33Fixture();
    const response = await request(
      `/api/student/performance-chart?classId=${fixture.classId}`,
      { headers: sessionHeaders(student.sessionCookie) },
    );

    expect(response.response.status).toBe(200);
    expect(response.body).toMatchObject({
      labels: ['2026-03-10', '2026-04-20', '2026-05-15'],
      myGrades: [0, 33, null],
      classAverage: [34, 67, null],
      trendLine: [0, 33, null],
    });

    const body = response.body as {
      labels: string[];
      activities: Array<{ title: string; dueDate: string; submittedAt: string | null }>;
    };
    expect(body.activities).toHaveLength(body.labels.length);
    expect(body.activities[0]).toMatchObject({
      title: 'Actividad inicial HU-33',
      dueDate: '2026-03-10',
      submittedAt: fixture.submittedDates[0],
    });
    expect(body.activities[1].submittedAt).toBe(fixture.submittedDates[1]);
  });

  it('HU-33: filtra por clase, valida classId y protege el endpoint por rol', async () => {
    const fixture = await createHu33Fixture();
    const filtered = await request(
      `/api/student/performance-chart?classId=${fixture.classId}`,
      { headers: sessionHeaders(student.sessionCookie) },
    );
    expect(filtered.response.status).toBe(200);
    expect((filtered.body as { labels: string[] }).labels).toHaveLength(3);

    const notEnrolled = await request('/api/student/performance-chart?classId=999999', {
      headers: sessionHeaders(student.sessionCookie),
    });
    expect(notEnrolled.response.status).toBe(200);
    expect(notEnrolled.body).toEqual({
      labels: [],
      myGrades: [],
      classAverage: [],
      trendLine: [],
      activities: [],
    });

    for (const classIdValue of ['abc', '0', '1.5']) {
      const invalid = await request(
        `/api/student/performance-chart?classId=${classIdValue}`,
        { headers: sessionHeaders(student.sessionCookie) },
      );
      expect(invalid.response.status).toBe(400);
    }

    const teacherAttempt = await request('/api/student/performance-chart', {
      headers: sessionHeaders(teacher.sessionCookie),
    });
    expect(teacherAttempt.response.status).toBe(403);

    const anonymousAttempt = await request('/api/student/performance-chart');
    expect(anonymousAttempt.response.status).toBe(401);
  });
  it('HU-22 a HU-24: filtra actividades, calcula progreso y registra la primera vista', async () => {
    const beforeCount = await request('/api/student/activities/new-count', {
      headers: sessionHeaders(student.sessionCookie),
    });
    const dueDate = new Date();
    dueDate.setDate(dueDate.getDate() + 2);
    const dueDateText = [
      dueDate.getFullYear(),
      String(dueDate.getMonth() + 1).padStart(2, '0'),
      String(dueDate.getDate()).padStart(2, '0'),
    ].join('-');
    const created = await request('/api/teacher/activities', {
      method: 'POST',
      headers: {
        ...sessionHeaders(teacher.sessionCookie),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        title: 'Actividad de dashboard',
        classId,
        dueDate: dueDateText,
        activityType: 'Proyecto',
        evaluationPhase: ActivityPhase.PILOT,
      }),
    });
    expect(created.response.status).toBe(201);
    const createdId = (created.body as { id: number }).id;

    const week = await request('/api/student/activities?filter=week', {
      headers: sessionHeaders(student.sessionCookie),
    });
    const initialActivity = (week.body as Array<Record<string, unknown>>).find(
      (item) => item.id === createdId,
    );
    expect(initialActivity).toMatchObject({
      completionPercentage: 0,
      logbookStatus: 'not_started',
      isNew: true,
      missingSections: [
        'ideas iniciales',
        'interacción con IA',
        'validaciones y decisiones',
        'reflexión final',
        'entrega final',
      ],
    });

    const afterCreateCount = await request('/api/student/activities/new-count', {
      headers: sessionHeaders(student.sessionCookie),
    });
    expect((afterCreateCount.body as { count: number }).count).toBe(
      (beforeCount.body as { count: number }).count + 1,
    );

    const marked = await request(`/api/student/activities/${createdId}/mark-viewed`, {
      method: 'PATCH',
      headers: sessionHeaders(student.sessionCookie),
    });
    expect(marked.response.status).toBe(200);
    await request(`/api/student/activities/${createdId}/mark-viewed`, {
      method: 'PATCH',
      headers: sessionHeaders(student.sessionCookie),
    });
    const views = await dataSource.getRepository(Activity).findOneByOrFail({ id: createdId });
    expect(views.viewedByStudents).toHaveLength(1);

    await request(`/api/student/activities/${createdId}/logbook`, {
      method: 'PUT',
      headers: {
        ...sessionHeaders(student.sessionCookie),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        initialIdeas: 'Idea inicial',
        prompts: 'Prompt utilizado',
        validationsAndDecisions: 'Validación y decisión',
        finalReflection: 'Reflexión final',
      }),
    });
    await request(`/api/student/activities/${createdId}/ai-declaration`, {
      method: 'PUT',
      headers: {
        ...sessionHeaders(student.sessionCookie),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        toolName: 'ChatGPT',
        usageLevel: 2,
        purpose: 'Revisar estructura',
        promptSummary: 'Solicité retroalimentación',
      }),
    });
    const beforeConversation = await request('/api/student/activities?filter=all', {
      headers: sessionHeaders(student.sessionCookie),
    });
    expect(
      (beforeConversation.body as Array<Record<string, unknown>>).find(
        (item) => item.id === createdId,
      ),
    ).toMatchObject({
      completionPercentage: 60,
      missingSections: ['interacción con IA', 'entrega final'],
    });

    await request(`/api/student/activities/${createdId}/ai-conversation`, {
      method: 'PUT',
      headers: { ...sessionHeaders(student.sessionCookie), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [
          { role: 'student', content: 'Prompt para completar la actividad' },
          { role: 'ai', content: 'Respuesta registrada para la actividad' },
        ],
      }),
    });

    const beforeSubmission = await request('/api/student/activities?filter=all', {
      headers: sessionHeaders(student.sessionCookie),
    });
    expect(
      (beforeSubmission.body as Array<Record<string, unknown>>).find(
        (item) => item.id === createdId,
      ),
    ).toMatchObject({ completionPercentage: 80, missingSections: ['entrega final'] });

    const form = new FormData();
    form.set('productText', 'Producto final de prueba');
    form.set('toolName', 'ChatGPT');
    form.set('usageLevel', '2');
    form.set('purpose', 'Revisar estructura');
    form.set('promptSummary', 'Solicité retroalimentación');
    form.set('file', new Blob(['%PDF-1.7\nproducto final'], { type: 'application/pdf' }), 'producto.pdf');
    const submitted = await request(`/api/student/activities/${createdId}/submission`, {
      method: 'PUT',
      headers: sessionHeaders(student.sessionCookie),
      body: form,
    });
    expect(submitted.response.status).toBe(200);
    const complete = await request('/api/student/activities?filter=all', {
      headers: sessionHeaders(student.sessionCookie),
    });
    expect(
      (complete.body as Array<Record<string, unknown>>).find((item) => item.id === createdId),
    ).toMatchObject({ completionPercentage: 100, missingSections: [], isNew: false });

    const invalidFilter = await request('/api/student/activities?filter=year', {
      headers: sessionHeaders(student.sessionCookie),
    });
    expect(invalidFilter.response.status).toBe(400);
  });

  it('mantiene competencias y rúbricas por niveles, bloquea puntos nuevos y conserva notas históricas', async () => {
    const headers = { ...sessionHeaders(teacher.sessionCookie), 'Content-Type': 'application/json' };
    const newClass = await requestRaw('/api/teacher/classes', { method: 'POST', headers, body: JSON.stringify({ name: 'Clase con competencias', section: '1400', code: 'RUB-NIV', period: 'III-2026', competencies: ['  Argumenta sus decisiones  ', 'Valida mediante pruebas'] }) });
    expect(newClass.response.status).toBe(201);
    const targetClassId = (newClass.body as { id: number }).id;
    const classRecord = await dataSource.getRepository(AcademicClass).findOneByOrFail({ id: targetClassId });
    expect(classRecord.competencies).toEqual(['Argumenta sus decisiones', 'Valida mediante pruebas']);
    const catalogEndpoint = `/api/teacher/classes/${targetClassId}/competencies`;
    expect((await requestRaw(catalogEndpoint, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ competencies: [] }) })).response.status).toBe(401);
    expect((await requestRaw(catalogEndpoint, { method: 'PUT', headers: { ...sessionHeaders(student.sessionCookie), 'Content-Type': 'application/json' }, body: JSON.stringify({ competencies: [] }) })).response.status).toBe(403);
    expect((await requestRaw(catalogEndpoint, { method: 'PUT', headers, body: JSON.stringify({ competencies: [' ', 'Duplicada', 'Duplicada'] }) })).response.status).toBe(400);
    const rubricResponse = await requestRaw('/api/teacher/rubrics', { method: 'POST', headers, body: JSON.stringify({ name: 'Rúbrica por niveles', criteria: ['Argumenta la solución', 'Pruebas verificables'].map((name, index) => ({ name, dimension: 'Dimensión ' + (index + 1), descriptors: { level1: 'Inicial', level2: 'Básico', level3: 'Competente', level4: 'Avanzado' } })) }) });
    expect(rubricResponse.response.status).toBe(201);
    const rubricId = (rubricResponse.body as { id: number }).id;
    const input = { title: 'Actividad con competencias', classId: targetClassId, dueDate: '2027-01-15', activityType: 'Proyecto', learningOutcomes: ['Argumenta sus decisiones'], rubricId };
    const countBefore = await dataSource.getRepository(Activity).count();
    for (const invalid of [
      { ...input, rubric: { rows: [{ description: 'Criterio con puntos', points: 100 }] } },
      { ...input, rubric: { rows: [{ description: 'No suma cien', points: 99.99 }] } },
      { ...input, learningOutcomes: ['Competencia de otra clase'] },
      { ...input, classId: 999999 },
      { ...input, rubric: { rows: [{ description: 123, points: 100 }] } },
    ]) expect([400, 404]).toContain((await requestRaw('/api/teacher/activities', { method: 'POST', headers, body: JSON.stringify(invalid) })).response.status);
    expect(await dataSource.getRepository(Activity).count()).toBe(countBefore);
    const created = await requestRaw('/api/teacher/activities', { method: 'POST', headers, body: JSON.stringify(input) });
    expect(created.response.status).toBe(201);
    const id = (created.body as { id: number }).id;
    const activity = await dataSource.getRepository(Activity).findOneOrFail({ where: { id }, relations: { rubric: true } });
    expect(activity.academicClass.id).toBe(targetClassId);
    expect(activity.rubric?.criteria.map((criterion) => criterion.maxPoints)).toEqual([undefined, undefined]);
    expect(activity.rubric?.criteria[0].name).toBe('Argumenta la solución');
    // Updating the class catalog must not rewrite existing activity evidence.
    expect((await requestRaw(catalogEndpoint, { method: 'PUT', headers, body: JSON.stringify({ competencies: ['Nueva competencia'] }) })).response.status).toBe(200);
    expect((await dataSource.getRepository(Activity).findOneByOrFail({ id })).learningOutcomes).toEqual(['Argumenta sus decisiones']);
    expect((await requestRaw(`/api/teacher/classes/${targetClassId}/enrollments`, { method: 'POST', headers, body: JSON.stringify({ email: 'estudiante@unah.edu.hn' }) })).response.status).toBe(201);
    expect((await requestRaw(`/api/teacher/activities/${id}/publish`, { method: 'PUT', headers })).response.status).toBe(200);
    // Simulate a rubric saved before this deferral, without using a now-disabled API.
    const historicalCriteria = activity.rubric!.criteria.map((criterion, index) => ({ ...criterion, maxPoints: index === 0 ? 70 : 30 }));
    await dataSource.getRepository(Rubric).update(rubricId, { criteria: historicalCriteria });
    const historicalFree = await dataSource.getRepository(Rubric).save(dataSource.getRepository(Rubric).create({ name: 'Histórica por puntos', criteria: historicalCriteria, teacher: { id: teacher.user.id }, activity: null }));
    const deniedNew = await requestRaw('/api/teacher/activities', { method: 'POST', headers, body: JSON.stringify({ ...input, learningOutcomes: ['Nueva competencia'], rubricId: historicalFree.id }) });
    expect(deniedNew.response.status).toBe(400);
    expect(deniedNew.body).toMatchObject({ message: expect.stringContaining('temporalmente deshabilitada') });
    expect((await requestRaw(`/api/teacher/activities/${id}/rubric`, { method: 'PUT', headers, body: JSON.stringify({ rubricId: historicalFree.id }) })).response.status).toBe(400);
    expect((await requestRaw(`/api/teacher/activities/${id}/rubric`, { method: 'PUT', headers, body: JSON.stringify({ rubricId }) })).response.status).toBe(200);
    await prepareRequiredEvidence(id);
    const form = new FormData();
    for (const [key, value] of Object.entries({ productText: 'Producto final con argumentos verificables.', toolName: 'ChatGPT', usageLevel: '2', purpose: 'Verificar argumentos', promptSummary: 'Contrasté la solución' })) form.set(key, value);
    form.set('file', new Blob(['%PDF-1.7\nproducto de prueba'], { type: 'application/pdf' }), 'producto.pdf');
    expect((await requestRaw(`/api/student/activities/${id}/submission`, { method: 'PUT', headers: sessionHeaders(student.sessionCookie), body: form })).response.status).toBe(200);
    expect((await requestRaw(`/api/teacher/activities/${id}/evaluation`, { method: 'POST', headers })).response.status).toBe(201);
    const submission = await dataSource.getRepository(Submission).findOneByOrFail({ activity: { id }, student: { id: student.user.id } });
    const valuations = await dataSource.getRepository(Valuation).find({ where: { submission: { id: submission.id } } });
    for (const valuation of valuations) expect((await requestRaw(`/api/teacher/submissions/${submission.id}/valuations/${valuation.id}`, { method: 'PUT', headers, body: JSON.stringify({ teacherValue: valuation.criterion === 'Argumenta la solución' ? 4 : 1 }) })).response.status).toBe(200);
    const teacherView = await requestRaw(`/api/teacher/submissions/${submission.id}`, { headers });
    expect(teacherView.body).toMatchObject({ teacherGradePercentage: 70 });
    expect((await requestRaw(`/api/teacher/submissions/${submission.id}/close`, { method: 'PUT', headers })).response.status).toBe(200);
    const studentView = await requestRaw(`/api/student/activities/${id}/results`, { headers: sessionHeaders(student.sessionCookie) });
    expect(studentView.body).toMatchObject({ gradePercentage: 70 });
    const chart = await requestRaw(`/api/student/performance-chart?classId=${targetClassId}`, { headers: sessionHeaders(student.sessionCookie) });
    expect(chart.body).toMatchObject({ myGrades: [70], classAverage: [70] });
  });

  it('guarda una nota privada antes de publicar, publica la nota elegida y permite editarla después', async () => {
    const { newActivityId, submId } = await createEvaluatedSubmission();
    const headers = { ...sessionHeaders(teacher.sessionCookie), 'Content-Type': 'application/json' };
    const gradePath = `/api/teacher/submissions/${submId}/published-grade`;
    const closePath = `/api/teacher/submissions/${submId}/close`;
    const studentHeaders = sessionHeaders(student.sessionCookie);
    const gradeNotifications = () => dataSource.getRepository(Notification).count({ where: { activityId: newActivityId, type: NotificationType.GRADE_PUBLISHED } });
    const beforeNotifications = await gradeNotifications();
    for (const gradePercentage of [0, 90.48]) {
      const saved = await requestRaw(gradePath, { method: 'PUT', headers, body: JSON.stringify({ gradePercentage }) });
      expect(saved.response.status).toBe(200);
      const detail = await requestRaw(`/api/teacher/submissions/${submId}`, { headers });
      expect(detail.body).toMatchObject({ manualGradePercentage: gradePercentage, teacherGradePercentage: gradePercentage, publishedGradePercentage: null });
      const results = await requestRaw(`/api/student/activities/${newActivityId}/results`, { headers: studentHeaders });
      expect(results.body).toMatchObject({ gradePercentage: null, valuations: [] });
      const record = await dataSource.getRepository(Submission).findOneByOrFail({ id: submId });
      expect(record.status).not.toBe(SubmissionStatus.EVALUATED);
      expect(await gradeNotifications()).toBe(beforeNotifications);
    }
    expect((await requestRaw(gradePath, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ gradePercentage: 70 }) })).response.status).toBe(401);
    expect((await requestRaw(gradePath, { method: 'PUT', headers: { ...studentHeaders, 'Content-Type': 'application/json' }, body: JSON.stringify({ gradePercentage: 70 }) })).response.status).toBe(403);
    // A student's replacement submission invalidates the previously saved private grade.
    expect((await requestRaw(`/api/student/activities/${newActivityId}/submission`, { method: 'PUT', headers: studentHeaders, body: buildSubmitForm() })).response.status).toBe(200);
    expect((await dataSource.getRepository(Submission).findOneByOrFail({ id: submId })).publishedGradePercentage).toBeNull();
    expect((await requestRaw(gradePath, { method: 'PUT', headers, body: JSON.stringify({ gradePercentage: 88 }) })).response.status).toBe(200);
    const rubric = await requestRaw('/api/teacher/rubrics', { method: 'POST', headers, body: JSON.stringify({ name: 'Rúbrica de nota inicial', criteria: buildCriteria() }) });
    expect(rubric.response.status).toBe(201);
    expect((await requestRaw(`/api/teacher/activities/${newActivityId}/rubric`, { method: 'PUT', headers, body: JSON.stringify({ rubricId: (rubric.body as { id: number }).id }) })).response.status).toBe(200);
    expect((await requestRaw(`/api/teacher/activities/${newActivityId}/evaluation`, { method: 'POST', headers })).response.status).toBe(201);
    expect((await requestRaw(closePath, { method: 'PUT', headers, body: JSON.stringify({ gradePercentage: 73.25 }) })).response.status).toBe(400);
    expect((await dataSource.getRepository(Submission).findOneByOrFail({ id: submId })).publishedGradePercentage).toBe(88);
    const valuations = await dataSource.getRepository(Valuation).find({ where: { submission: { id: submId } } });
    for (const valuation of valuations) expect((await requestRaw(`/api/teacher/submissions/${submId}/valuations/${valuation.id}`, { method: 'PUT', headers, body: JSON.stringify({ teacherValue: 3 }) })).response.status).toBe(200);
    for (const gradePercentage of [-1, 101, 90.481, '90', null]) {
      expect((await requestRaw(closePath, { method: 'PUT', headers, body: JSON.stringify({ gradePercentage }) })).response.status).toBe(400);
    }
    expect(await gradeNotifications()).toBe(beforeNotifications);
    expect((await requestRaw(closePath, { method: 'PUT', headers: { ...studentHeaders, 'Content-Type': 'application/json' }, body: JSON.stringify({ gradePercentage: 73.25 }) })).response.status).toBe(403);
    expect((await requestRaw(closePath, { method: 'PUT', headers, body: JSON.stringify({ gradePercentage: 73.25 }) })).response.status).toBe(200);
    const published = await requestRaw(`/api/student/activities/${newActivityId}/results`, { headers: studentHeaders });
    expect(published.body).toMatchObject({ status: 'evaluated', gradePercentage: 73.25 });
    expect((await dataSource.getRepository(Submission).findOneByOrFail({ id: submId })).publishedGradePercentage).toBe(73.25);
    const afterNotifications = await gradeNotifications();
    expect(afterNotifications).toBeGreaterThan(beforeNotifications);
    expect((await requestRaw(gradePath, { method: 'PUT', headers, body: JSON.stringify({ gradePercentage: 0 }) })).response.status).toBe(200);
    expect((await requestRaw(`/api/student/activities/${newActivityId}/results`, { headers: studentHeaders })).body).toMatchObject({ status: 'evaluated', gradePercentage: 0 });
    expect(await gradeNotifications()).toBe(afterNotifications);
    expect((await requestRaw(closePath, { method: 'PUT', headers, body: JSON.stringify({ gradePercentage: 90 }) })).response.status).toBe(400);
  });

});
