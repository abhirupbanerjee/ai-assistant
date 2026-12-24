import { mkdirSync } from 'node:fs';
import path from 'node:path';

/** Generated files live on runtime storage and are never build inputs. */
export function getOutputDirectory(): string {
  const dir = process.env.DOC_OUTPUT_DIR || path.join(process.cwd(), 'data', 'outputs');
  mkdirSync(dir, { recursive: true });
  return dir;
}
