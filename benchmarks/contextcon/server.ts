/** What answered a recorded run, said plainly: a stand-in is not Meko, and a local Meko is not Meko Cloud. */
import type { Json } from '../../src/meko/client';
import { STAND_IN_NAME } from '../../src/meko/standIn';

export interface ServerOfRun {
  kind: 'stand-in server (not Meko)' | 'local Meko server' | 'Meko Cloud';
  name: string | null;
  version: string | null;
}
export function serverOfRun(endpoint: string, info: unknown): ServerOfRun {
  const i = (info && typeof info === 'object' ? info : {}) as Json;
  const name = typeof i.name === 'string' ? i.name : null;
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(endpoint).hostname);
  return {
    kind: name === STAND_IN_NAME ? 'stand-in server (not Meko)' : local ? 'local Meko server' : 'Meko Cloud',
    name,
    version: typeof i.version === 'string' ? i.version : null,
  };
}
