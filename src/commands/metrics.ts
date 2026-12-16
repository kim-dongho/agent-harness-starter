/**
 * @fileoverview `harness metrics` 명령어
 *
 * .harness/metrics.jsonl을 읽어서 메트릭을 집계한다.
 */
import path from 'node:path';
import fs from 'fs-extra';
import pc from 'picocolors';

export interface MetricEvent {
  ts: string;
  hook: string;
  event: string;
  file?: string;
  codes?: string[];
}

export interface MetricsSummary {
  days: number;
  scopeBlocks: number;
  scaffoldBlocks: number;
  postWriteErrors: number;
  healSuccess: number;
  healTotal: number;
  firstPassSuccess: number;
  firstPassTotal: number;
  topCodes: Array<[string, number]>;
}

/** 메트릭 이벤트 배열을 집계한다 (타임스탬프 순 정렬 + 연속 error 시퀀스 처리) */
export function aggregateMetrics(events: MetricEvent[], days: number): MetricsSummary {
  const sorted = [...events].sort((a, b) => new Date(a.ts).getTime() - new Date(b.ts).getTime());

  const scopeBlocks = sorted.filter((e) => e.hook === 'scope-guard' && e.event === 'block').length;
  const scaffoldBlocks = sorted.filter((e) => e.hook === 'scaffold-guard' && e.event === 'block').length;
  const postWriteEvents = sorted.filter((e) => e.hook === 'post-write' && Boolean(e.file));
  const postWriteErrors = postWriteEvents.filter((e) => e.event === 'error');

  // first-pass: 파일별 첫 post-write 이벤트가 clean이면 성공
  const firstByFile = new Map<string, string>();
  for (const evt of postWriteEvents) {
    if (evt.file && !firstByFile.has(evt.file)) firstByFile.set(evt.file, evt.event);
  }
  const firstPassSuccess = [...firstByFile.values()].filter((e) => e === 'clean').length;
  const firstPassTotal = firstByFile.size;

  // self-heal: 파일별 error 시퀀스가 이후 clean으로 전환되었는지 추적
  const fileTimeline = new Map<string, string[]>();
  for (const evt of postWriteEvents) {
    if (!evt.file) continue;
    const arr = fileTimeline.get(evt.file) ?? [];
    arr.push(evt.event);
    fileTimeline.set(evt.file, arr);
  }
  let healSuccess = 0;
  let healTotal = 0;
  for (const [, timeline] of fileTimeline) {
    let inError = false;
    for (const state of timeline) {
      if (state === 'error' && !inError) {
        inError = true;
        healTotal++;
      } else if (state === 'clean' && inError) {
        inError = false;
        healSuccess++;
      }
    }
  }

  // 에러 코드 빈도
  const codeCounts = new Map<string, number>();
  for (const evt of postWriteErrors) {
    for (const code of evt.codes ?? []) {
      codeCounts.set(code, (codeCounts.get(code) ?? 0) + 1);
    }
  }
  const topCodes = [...codeCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5);

  return {
    days,
    scopeBlocks,
    scaffoldBlocks,
    postWriteErrors: postWriteErrors.length,
    healSuccess,
    healTotal,
    firstPassSuccess,
    firstPassTotal,
    topCodes,
  };
}

export async function showMetrics(projectDir?: string, days = 7, opts?: { json?: boolean }): Promise<void> {
  const root = path.resolve(projectDir ?? process.cwd());
  const metricsPath = path.join(root, '.harness', 'metrics.jsonl');

  if (!(await fs.pathExists(metricsPath))) {
    if (opts?.json) {
      console.log(JSON.stringify(aggregateMetrics([], days), null, 2));
    } else {
      console.log('메트릭 데이터가 없습니다. 하네스를 사용하면 자동으로 수집됩니다.');
    }
    return;
  }

  const content = await fs.readFile(metricsPath, 'utf-8');
  const lines = content.trim().split('\n').filter(Boolean);

  // 기간 필터 — Date 객체로 파싱 (KST/UTC 혼재 대응)
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - days);
  const cutoffMs = cutoff.getTime();

  const events: MetricEvent[] = [];
  for (const line of lines) {
    try {
      const evt = JSON.parse(line) as MetricEvent;
      const evtTime = new Date(evt.ts).getTime();
      if (!isNaN(evtTime) && evtTime >= cutoffMs) events.push(evt);
    } catch { /* 파싱 실패 무시 */ }
  }

  if (events.length === 0) {
    if (opts?.json) {
      console.log(JSON.stringify(aggregateMetrics([], days), null, 2));
    } else {
      console.log(`최근 ${days}일간 메트릭 데이터가 없습니다.`);
    }
    return;
  }

  const summary = aggregateMetrics(events, days);

  if (opts?.json) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  console.log('');
  console.log(pc.bold(`📊 Harness Metrics (최근 ${days}일)`));
  console.log('─────────────────────────');
  console.log(`scope-guard 차단:    ${pc.red(String(summary.scopeBlocks))}회`);
  console.log(`scaffold-guard 차단:  ${pc.red(String(summary.scaffoldBlocks))}회`);
  console.log(`post-write 에러 감지: ${pc.yellow(String(summary.postWriteErrors))}회`);
  if (summary.healTotal > 0) {
    const healPct = Math.round((summary.healSuccess / summary.healTotal) * 100);
    console.log(`self-heal 성공:      ${pc.green(`${summary.healSuccess}/${summary.healTotal}`)} (${healPct}%)`);
  }
  if (summary.firstPassTotal > 0) {
    const fpPct = Math.round((summary.firstPassSuccess / summary.firstPassTotal) * 100);
    console.log(`first-pass 성공:     ${pc.green(`${summary.firstPassSuccess}/${summary.firstPassTotal}`)} (${fpPct}%)`);
  }

  if (summary.topCodes.length > 0) {
    console.log('');
    console.log(pc.bold('🔥 가장 많은 에러:'));
    for (const [code, count] of summary.topCodes) {
      console.log(`  ${code}: ${count}회`);
    }
  }
  console.log('');
}
