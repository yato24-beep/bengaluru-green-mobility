export function log(message: string): void {
  process.stderr.write(`[data-pipeline] ${message}\n`);
}
