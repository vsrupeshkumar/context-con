import { describe, expect, it } from 'vitest';
import { serverOfRun } from '../../benchmarks/contextcon/server';
import { STAND_IN_NAME } from '../../src/meko/standIn';

describe('what a recorded run says it ran against', () => {
  it('never calls a stand-in Meko, wherever it runs', () => {
    for (const url of ['http://127.0.0.1:7777/mcp', 'https://mcp.example.com/mcp'])
      expect(serverOfRun(url, { name: STAND_IN_NAME }).kind).toBe('stand-in server (not Meko)');
  });
  it('tells a local server from Meko Cloud, and keeps the version', () => {
    expect(serverOfRun('http://localhost:7777/mcp', { name: 'meko', version: '1.2' })).toEqual({
      kind: 'local Meko server',
      name: 'meko',
      version: '1.2',
    });
    expect(serverOfRun('https://mcp.example.com/mcp', undefined).kind).toBe('Meko Cloud');
  });
});
