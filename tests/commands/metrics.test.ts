import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import path from 'node:path';
import os from 'node:os';
import fs from 'fs-extra';
import { aggregateMetrics, showMetrics, type MetricEvent } from '../../src/commands/metrics.js';

describe('aggregateMetrics', () => {
  it('연속 error → error → clean 시퀀스를 1회 self-heal 성공으로 집계한다', () => {
    const events: MetricEvent[] = [
      { ts: '2026-12-16T01:00:00Z', hook: 'post-write', event: 'error', file: 'src/a.ts', codes: ['TS2322'] },
      { ts: '2026-12-16T01:01:00Z', hook: 'post-write', event: 'error', file: 'src/a.ts', codes: ['TS2322'] },
      { ts: '2026-12-16T01:02:00Z', hook: 'post-write', event: 'clean', file: 'src/a.ts' },
      { ts: '2026-12-16T01:03:00Z', hook: 'post-write', event: 'clean', file: 'src/b.ts' },
      { ts: '2026-12-16T01:04:00Z', hook: 'scope-guard', event: 'block', file: '/etc/passwd' },
      { ts: '2026-12-16T01:05:00Z', hook: 'scaffold-guard', event: 'block', file: 'src/components/X.tsx' },
    ];

    const summary = aggregateMetrics(events, 7);
    expect(summary.scopeBlocks).toBe(1);
    expect(summary.scaffoldBlocks).toBe(1);
    expect(summary.postWriteErrors).toBe(2);
    expect(summary.healTotal).toBe(1);
    expect(summary.healSuccess).toBe(1);
    expect(summary.firstPassTotal).toBe(2);
    expect(summary.firstPassSuccess).toBe(1);
    expect(summary.topCodes).toEqual([['TS2322', 2]]);
  });

  it('순서가 뒤바뀐 타임스탬프 이벤트도 시간순으로 정렬해 정확히 계산한다', () => {
    const events: MetricEvent[] = [
      { ts: '2026-12-16T02:00:00Z', hook: 'post-write', event: 'clean', file: 'src/x.ts' },
      { ts: '2026-12-16T01:00:00Z', hook: 'post-write', event: 'error', file: 'src/x.ts', codes: ['TS7006'] },
    ];

    const summary = aggregateMetrics(events, 7);
    expect(summary.firstPassSuccess).toBe(0);
    expect(summary.healSuccess).toBe(1);
    expect(summary.healTotal).toBe(1);
  });
});

describe('showMetrics --json', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ahs-metrics-'));
  });

  afterEach(async () => {
    await fs.remove(tmpDir);
    vi.restoreAllMocks();
  });

  it('JSON 모드로 최근 기간 메트릭을 출력한다', async () => {
    const now = new Date().toISOString();
    await fs.ensureDir(path.join(tmpDir, '.harness'));
    await fs.writeFile(
      path.join(tmpDir, '.harness/metrics.jsonl'),
      JSON.stringify({ ts: now, hook: 'scope-guard', event: 'block', file: 'secret.txt' }) + '\n',
    );

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await showMetrics(tmpDir, 7, { json: true });

    expect(logSpy).toHaveBeenCalledTimes(1);
    const parsed = JSON.parse(logSpy.mock.calls[0][0] as string);
    expect(parsed.scopeBlocks).toBe(1);
    expect(parsed.days).toBe(7);
  });
});
