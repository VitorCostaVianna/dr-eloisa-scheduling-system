type ModuleImport = { name?: string; module?: { name: string } };

// Só lê os metadados do módulo (sem subir a app nem banco). O AppModule decide os imports ao
// ser carregado, então cada caso carrega uma cópia nova.
function appImports(schedulerEnabled: string): string[] {
  process.env.SCHEDULER_ENABLED = schedulerEnabled;
  let names: string[] = [];
  jest.isolateModules(() => {
    const { AppModule } =
      jest.requireActual<typeof import('./app.module')>('./app.module');
    const imports = Reflect.getMetadata('imports', AppModule) as ModuleImport[];
    names = imports.map((i) => i.module?.name ?? i.name ?? '');
  });
  return names;
}

describe('AppModule × SCHEDULER_ENABLED', () => {
  const original = process.env.SCHEDULER_ENABLED;
  const originalJwtSecret = process.env.JWT_SECRET;
  // O AuthModule exige o segredo já na carga; o job de unit do CI não tem `.env`.
  beforeAll(() => {
    process.env.JWT_SECRET ||= 'segredo-so-para-carregar-o-modulo';
  });
  afterAll(() => {
    if (original === undefined) delete process.env.SCHEDULER_ENABLED;
    else process.env.SCHEDULER_ENABLED = original;
    if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalJwtSecret;
  });

  it('com "false" não importa o ScheduleModule', () => {
    expect(appImports('false')).not.toContain('ScheduleModule');
  });

  it('com "true" importa o ScheduleModule', () => {
    expect(appImports('true')).toContain('ScheduleModule');
  });
});
