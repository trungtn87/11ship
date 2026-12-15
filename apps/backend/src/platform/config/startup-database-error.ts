export class StartupDatabaseError extends Error {
  constructor(problem: string) {
    super(`Startup failed: ${problem}`);
    this.name = 'StartupDatabaseError';
  }
}
