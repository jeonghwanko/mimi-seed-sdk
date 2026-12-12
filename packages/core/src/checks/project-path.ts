import path from 'node:path';

export function isWithin(scope: string, target: string): boolean {
  const relative = path.relative(scope, target);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

export function displayPath(root: string, file: string): string {
  return path.relative(root, file).replace(/\\/g, '/');
}
