export class StartupDatabaseError extends Error {
  constructor(cause: string) {
    super(`Startup failed: database unavailable (${cause}).`);
    this.name = 'StartupDatabaseError';
  }
}
