// A problem the user can fix in the command line or the config file.
// The CLI prints its message and exits with code 2.
export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UsageError';
  }
}
