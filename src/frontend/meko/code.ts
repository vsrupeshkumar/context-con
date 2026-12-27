/**
 * The recorded code run, read from the file it wrote (`npm run demo:code`):
 * one function, approved, then out of date once its decision changed, then
 * repaired. Nothing in it is edited here.
 */
import recorded from '../../../docs/contextcon/code.json';
import type { Proof } from '../../code/prove';

interface Raw {
  server: { kind: string };
  ranAt: string;
  steps: Array<{ title: string; command: string; exit: number; out: string }>;
  before: Proof;
  after: Proof;
  repaired: Proof;
  test: { source: string; red: number; green: number };
  race: { processes: number; stopped: number; shared: number; unshared: number };
}
export const CODE = recorded as unknown as Raw;
