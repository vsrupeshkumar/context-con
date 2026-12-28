import { readFileSync } from 'node:fs';
import { LiveReview } from './runtime.mjs';
import { MekoClient } from '../../src/meko/client.ts';
import { findDatapack } from '../../src/meko/desk.ts';
import { checkTools, usageOf } from '../../src/meko/preflight.ts';
import { STAND_IN_NAME } from '../../src/meko/standIn.ts';
import { transport } from '../transport.mjs';

// Derive argument shapes from the existing receipt adapter. This recorder
// has no connection, no credentials and no access to the journal.
async function receiptUsage() {
  const calls = [];
  const recorder = {
    async call(tool, args) {
      calls.push({ tool, args });
      if (tool === 'conversation_create') return { id: 'conversation' };
      if (tool === 'conversation_get') return { messages: [], message_count: 0 };
      if (tool === 'datapack_list') return [];
      if (tool === 'conversation_add_message') return {};
      throw Error('Unexpected tool');
    },
  };
  await findDatapack(recorder, 'datapack');
  const adapter = transport(recorder, 'datapack');
  await adapter.lookup('');
  await adapter.send({ effect: '', verdict: '' });
  return usageOf(calls);
}

const blocked = (issue) => ({ ok: false, issues: [issue] });

export async function inspectMeko(expectedId, env) {
  const url = env.MEKO_MCP_URL?.trim();
  const token = env.MEKO_TOKEN?.trim();
  const name = env.MEKO_DATAPACK?.trim();
  if (!url || !token || !name || !expectedId) return blocked('meko_configuration');
  if (!URL.canParse(url)) return blocked('meko_endpoint');
  const endpoint = new URL(url);
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname);
  if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
      !(endpoint.protocol === 'https:' || (local && endpoint.protocol === 'http:')))
    return blocked('meko_endpoint');

  try {
    const deadline = AbortSignal.timeout(15000);
    const client = new MekoClient({
      url, token, timeoutMs: 6000,
      fetchImpl: (input, init) => fetch(input, {
        ...init, redirect: 'error', signal: AbortSignal.any([deadline, init.signal]),
      }),
    });
    const init = await client.initialize();
    const identity = init.serverInfo?.name;
    if (identity !== 'Meko' && identity !== STAND_IN_NAME) return blocked('unexpected_server');
    const standIn = identity === STAND_IN_NAME;
    const issues = standIn ? ['stand_in'] : [];
    const tools = await client.listTools();
    const checks = checkTools(await receiptUsage(), tools);
    const incompatible = checks.filter((c) =>
      !c.ok || c.unlisted || tools.filter((tool) => tool.name === c.tool).length !== 1,
    ).map((c) => c.tool);
    if (incompatible.length) issues.push('receipt_schema');

    // A receipt lookup opens a conversation. Only allow the datapack listing
    // to cross this boundary, even if a helper changes in a later release.
    if (!incompatible.includes('datapack_list')) {
      const listing = {
        call(tool, args) {
          if (tool !== 'datapack_list') throw Error('Read-only probe');
          return client.call(tool, args);
        },
      };
      const actual = await findDatapack(listing, name);
      if (!actual) issues.push('datapack_missing');
      else if (actual !== expectedId) issues.push('datapack_mismatch');
    }
    return { ok: issues.length === 0, server: standIn ? 'stand-in' : 'Meko',
      checkedTools: checks.length, incompatible, issues };
  } catch (error) {
    // Provider error strings can contain response bodies or account details.
    if (['http_401', 'http_403'].includes(error?.code)) return blocked('meko_access_denied');
    if (error?.name === 'TimeoutError') return blocked('meko_timeout');
    return blocked('meko_unavailable');
  }
}

export async function readiness(args, env) {
  const [file, flag, ...extra] = args;
  if (!file || file.startsWith('--') || (flag !== undefined && flag !== '--meko') || extra.length)
    return blocked('usage');
  let host, journal;
  try {
    host = JSON.parse(readFileSync(file, 'utf8'));
    journal = LiveReview.inspect(host);
  } catch {
    return blocked('host_or_journal_unavailable');
  }
  if (!flag) return { ok: journal.ok, journal, meko: { checked: false } };
  if (!journal.ok) return { ok: false, journal, meko: { checked: false } };
  const meko = await inspectMeko(host.scope.datapack, env);
  return { ok: meko.ok, journal, meko: { checked: true, ...meko } };
}
