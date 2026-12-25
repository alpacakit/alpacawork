import { beforeEach as beforeSendCase } from 'vitest';
import { allowFixtureWrites } from './read-fixtures';
beforeSendCase(allowFixtureWrites);
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { i18n, startI18n } from "@alpacawork/i18n";
import { z } from "zod";
import { apiError, ApiError, createApi, errorText } from "../src/data/client";
import { describeProblem, issueText } from "../src/features/forms/problem-text";
import { readCoordinator } from "../src/data/coordinator";
import { admitAttachmentRemoval, removeAttachment, uploadAttachment, type AttachmentDestination } from "../src/data/attachments";
import { workspaceWriteBasis } from '../src/data/connection';
import { problemText } from '../src/features/forms/problem-text';

beforeAll(() => startI18n());
afterEach(() => { vi.unstubAllGlobals(); });
const diagnostic = "SERVER DIAGNOSTIC MUST NOT APPEAR";
const refusal = { code: "question_closed" as const, retry: "reread" as const, message: diagnostic,
  detail: { question: "L1" }, issues: [{ path: "title", code: "blank", message: diagnostic }] };

for (const method of ['GET', 'POST'])
  for (const body of ['empty', 'html', 'object', 'origin'] as const)
    test(`403 ${body} ${method} states refusal and preserves retry and structured reason`, async () => {
      await i18n.changeLanguage('ja');
      const reason = { kind: 'cross_origin_request_rejected' as const };
      const text = body === 'empty' ? '' : body === 'html' ? '<html>Forbidden</html>' : body === 'object' ? '{}'
        : JSON.stringify({ error: { code: 'forbidden', message: diagnostic, retry: 'fix', reason } });
      const fetcher = vi.fn(async () => new Response(text, { status: 403 }));
      vi.stubGlobal('fetch', fetcher);
      const error = await createApi().request('test', z.object({}), undefined,
        method === 'POST' ? {} : undefined, 'kept-op-id', workspaceWriteBasis()).catch(error => error);
      expect(error).toBeInstanceOf(ApiError);
      const title = i18n.t('problem.code.forbidden');
      const detail = body !== 'origin' ? '' : i18n.t('problem.reason.cross_origin_request_rejected');
      const retry = body === 'origin' ? 'fix' : method === 'GET' ? 'later' : 'check';
      expect(error.code).toBe('forbidden'); expect(error.retry).toBe(retry);
      expect(error.reason).toEqual(body === 'origin' ? reason : undefined);
      expect(describeProblem(error)).toEqual({ title, detail, refusal: retry !== 'check' });
      expect(problemText(error)).toBe(detail ? `${title} ${detail}` : title);
      const sent = fetcher.mock.calls as unknown as [string, RequestInit][];
      expect(sent).toHaveLength(1); expect(sent[0]![1].method).toBe(method);
      if (method === 'POST') expect(new Headers(sent[0]![1].headers).get('X-Alpacawork-Op-Id')).toBe('kept-op-id');
    });

test("all HTTP adapters keep machine refusal facts and translate diagnostics at the display boundary", async () => {
  await i18n.changeLanguage("ja");
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: refusal }, { status: 409 })));
  const destination: AttachmentDestination = { kind: "task", taskId: "T1" };
  for (const operation of [() => createApi().request("test", z.object({})), readCoordinator,
    () => removeAttachment(destination, "r", "f", admitAttachmentRemoval(destination))]) {
    const error = await operation().catch(error => error);
    expect(error).toBeInstanceOf(ApiError);
    expect(errorText(error)).toBe("問いはすでに閉じています");
    expect(describeProblem(error)).toEqual({ title: "問いはすでに閉じています", detail: "", refusal: true });
    expect(error.detail).toEqual(refusal.detail);
    expect(error.issues).toEqual(refusal.issues);
    expect(error.retry).toBe("reread");
    expect(error.message).toBe(diagnostic);
  }
  class Upload {
    status = 409; responseText = JSON.stringify({ error: refusal }); upload = {};
    onload?: () => void; open() {} setRequestHeader() {} abort() {} send() { this.onload?.(); }
  }
  vi.stubGlobal("XMLHttpRequest", Upload);
  const error = await uploadAttachment(destination, "r", new File(["x"], "f"), "f", () => {}, new AbortController().signal, "op").catch(error => error);
  expect(errorText(error)).toBe("問いはすでに閉じています");
  expect(error.detail).toEqual(refusal.detail);
  expect(error.issues).toEqual(refusal.issues);
});

test("an error is never worded from diagnostic prose, and follows a later language change", async () => {
  const error = apiError({ code: "voice_empty", message: diagnostic, retry: "fix" });
  await i18n.changeLanguage("en");
  expect(errorText(error)).toBe("No recorded audio was provided");
  await i18n.changeLanguage("ja");
  expect(errorText(error)).toBe("録音した音声がありません");
  expect(errorText(new ApiError(diagnostic, "new_unknown_code"))).not.toContain(diagnostic);
  expect(errorText(new Error(diagnostic))).not.toContain(diagnostic);
  expect(issueText({ code: "unknown", path: "x", message: diagnostic })).toBe("形式を確認してください。");
});

test('read context supplies a precise fallback and preserves a more specific server reason through every HTTP adapter', async () => {
  const { readWithReason } = await import('../src/data/client');
  await i18n.changeLanguage('en');
  const failure = { ...refusal, reason: { kind: 'voice_key_missing' as const, env: 'KEEP_THIS_KEY' } };
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: failure }, { status: 409 })));
  const destination: AttachmentDestination = { kind: 'task', taskId: 'T1' };
  for (const operation of [() => createApi().request('test', z.object({})), readCoordinator,
    () => removeAttachment(destination, 'r', 'f', admitAttachmentRemoval(destination))]) {
    const error = await readWithReason<unknown>(operation, { kind: 'scope_lookup_unavailable' }).catch(error => error);
    if (!(error instanceof ApiError)) throw error;
    expect(error.reason).toEqual(failure.reason);
    expect(errorText(error)).toBe('KEEP_THIS_KEY is not set');
    expect(error.retry).toBe('reread');
    expect(error.detail).toEqual(refusal.detail);
  }
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: { code: 'io_failure', message: diagnostic, retry: 'later' } }, { status: 503 })));
  const error = await readWithReason(() => createApi().request('test', z.object({})), { kind: 'scope_lookup_unavailable' }).catch(error => error);
  expect(errorText(error)).toBe('Could not read the view scope');
  expect(error.message).toBe(diagnostic);
  expect(error.retry).toBe('later');
});

test('dynamic OS and YAML facts stay separate from translated application wording and technical details', async () => {
  const { problemReasonText } = await import('../src/data/client');
  const reason = { kind: 'host_failure' as const, operation: 'record' as const, cause: {
    kind: 'system_error' as const, code: 'EACCES', syscall: 'open', path: '/tmp/host.sqlite', diagnostic: 'OS supplied diagnostic' } };
  await i18n.changeLanguage('ja');
  const text = problemReasonText(reason);
  for (const fact of ['ホストの記録に失敗しました', 'EACCES', 'open', '/tmp/host.sqlite', '技術的な詳細: OS supplied diagnostic']) expect(text).toContain(fact);
  const yaml = problemReasonText({ kind: 'config_invalid', path: 'config.yaml', issues: [
    { code: 'FLOW_END', line: 3, column: 4, diagnostic: 'parser diagnostic' }] });
  for (const fact of ['config.yaml', '3行4列', 'FLOW_END', '技術的な詳細: parser diagnostic']) expect(yaml).toContain(fact);
  expect(problemReasonText({ kind: 'file_missing', path: 'config.yaml' })).toBe('config.yaml がありません');
});

test('technical causes cannot replace the established Japanese wording of an application refusal', async () => {
  const { Problem, errorBody } = await import('@alpacawork/core');
  await i18n.changeLanguage('ja');
  const cause = Object.assign(new Error('SQLite diagnostic'), { code: 'ERR_SQLITE_ERROR', errcode: 5 });
  expect(errorText(apiError(errorBody(new Problem('question_closed', 'Question already closed', undefined, { cause })).error)))
    .toBe('問いはすでに閉じています');
  const { problemReasonText } = await import('../src/data/client');
  expect(problemReasonText({ kind: 'run_store_unavailable', cause: { kind: 'database_migration_required' } }))
    .toContain('データベース');
});

test('a condition that opens with a full-width bracket follows its seat without a space', async () => {
  const { problemReasonText } = await import('../src/data/client');
  await i18n.changeLanguage('zh-CN');
  const text = problemReasonText({ kind: 'authorization_required', action: 'task report', grants: [['own', 'held']] });
  expect(text).toContain(`${i18n.t('problem.authorization.seat.own')}${i18n.t('problem.authorization.condition.held')}`);
  await i18n.changeLanguage('en');
  expect(problemReasonText({ kind: 'authorization_required', action: 'task report', grants: [['own', 'held']] }))
    .toContain(`${i18n.t('problem.authorization.seat.own')} ${i18n.t('problem.authorization.condition.held')}`);
});

test("a read asked for ahead answers the first read once; one that failed is asked again", async () => {
  let sent = 0;
  vi.stubGlobal("fetch", vi.fn(async () => ++sent === 2 ? new Response("", { status: 503 }) : Response.json({ sent })));
  const api = createApi(), schema = z.object({ sent: z.number() });
  api.askAhead("held", schema, () => true);
  expect(await api.request("held", schema)).toEqual({ sent: 1 });
  api.askAhead("failed", schema, () => true);
  expect(await api.request("failed", schema)).toEqual({ sent: 3 });
  // The first read asked another window of it: what was asked ahead is not kept for a later one.
  api.askAhead("held?task=T1&mode=latest", schema, () => true);
  expect(await api.request("held?task=T1&mode=since", schema)).toEqual({ sent: 5 });
  expect(await api.request("held?task=T1&mode=latest", schema)).toEqual({ sent: 6 });
  // A read of another shape is another read: it asks for itself and leaves what was asked ahead.
  api.askAhead("held", schema, () => true);
  expect(await api.request("held", z.object({ sent: z.number() }))).toEqual({ sent: 8 });
  expect(await api.request("held", schema)).toEqual({ sent: 7 });
});
