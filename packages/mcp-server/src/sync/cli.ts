#!/usr/bin/env node
import { z } from 'zod';
import { catalog } from '#core/lang.js';
import { extractHttpStatus } from '../lib/google-errors.js';
import { SyncError } from './files.js';
import { runSync, SyncFailure } from './run.js';

const M = catalog({
  usage: 'mimi-seed sync --help에서 명령과 mimi-sync.json 설정을 확인하세요.',
  retry: '일부 변경이 반영됐을 수 있습니다. 다시 diff로 확인하세요.',
  provider: '대상, 연결 상태, 계정과 API 권한을 확인하세요.',
}, {
  usage: 'See mimi-seed sync --help and check mimi-sync.json.',
  retry: 'Changes may have been applied. Run diff again before retrying.',
  provider: 'Check the target, connectivity, account and API permissions.',
});

runSync(process.argv.slice(2)).then(result => {
  console.log(JSON.stringify(result,null,2));
  if (result.status === 'blocked') process.exitCode = 2;
}).catch((err: unknown) => {
  const failure = err instanceof SyncFailure ? err : undefined;
  const cause = failure?.cause ?? err;
  const validation = cause instanceof z.ZodError;
  // Never serialize raw provider responses, local file contents or credentials.
  console.error(JSON.stringify({
    error: cause instanceof SyncError ? cause.message : validation ? 'invalid_schema' : 'sync_failed',
    target: failure?.target, completed: failure?.completed,
    paths: validation ? cause.issues.map(issue => issue.path.join('.')) : undefined,
    httpStatus: extractHttpStatus(cause),
    hint: failure?.mayHaveWritten ? M().retry : validation || cause instanceof SyncError ? M().usage : M().provider,
  }));
  process.exitCode = 1;
});
