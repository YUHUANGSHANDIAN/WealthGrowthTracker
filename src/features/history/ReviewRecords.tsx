import { useMemo, useState } from 'react';
import { Badge, Button, Card } from '../../components/ui/primitives';
import { TextField } from '../../components/ui/form';
import { indexHistoryObservations } from '../../domain/analysis/assetTrends';
import { projectReportEvidence } from '../reports/normalize';
import { reportDates, reportSourceLabel } from '../reports/reportDates';
import { estimatedComposition } from '../reports/evidence';
import { useAppStore } from '../../store/appStore';
import { useNavigationStore, type Route } from '../../store/navigationStore';
import { historyCoverage, historySource } from './historyView';

const typeLabels = { snapshot: '每日快照', weekly: '周报', monthly: '月报', yearly: '年报' } as const;
type ReviewType = keyof typeof typeLabels;

interface ReviewRow {
  id: string;
  type: ReviewType;
  startDate: string;
  endDate: string;
  title: string;
  source: string;
  status: string;
  route: Partial<Route>;
}

export function ReviewRecords() {
  const history = useAppStore((state) => state.history);
  const reports = useAppStore((state) => state.reports);
  const navigate = useNavigationStore((state) => state.navigate);
  const [type, setType] = useState('');
  const [source, setSource] = useState('');
  const [status, setStatus] = useState('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const rows = useMemo(() => {
    const conflictingDates = new Set(indexHistoryObservations(history).conflicts.map((item) => item.date));
    const periodCounts = new Map<string, number>();
    for (const report of reports) {
      const key = report.periodKey ?? `${report.reportType}:${report.startDate}:${report.endDate}`;
      periodCounts.set(key, (periodCounts.get(key) ?? 0) + 1);
    }
    const observations: ReviewRow[] = history.map((point, index) => ({
      id: `snapshot:${point.id ?? point.date}:${index}`, type: 'snapshot',
      startDate: point.date, endDate: point.date, title: point.date,
      source: estimatedComposition(point) && point.channels?.length ? '历史补全 · 渠道估算' : historySource(point.source).label,
      status: conflictingDates.has(point.date) ? '同日冲突' : historyCoverage(point).label,
      route: { tab: 'history', historyDate: point.date },
    }));
    const periods: ReviewRow[] = reports.map((report) => {
      const key = report.periodKey ?? `${report.reportType}:${report.startDate}:${report.endDate}`;
      const projected = projectReportEvidence(report, history);
      return {
        id: `report:${report.id}`, type: report.reportType, startDate: report.startDate, endDate: report.endDate,
        title: report.title, source: reportSourceLabel(projected) || report.generationSource || '来源未记录',
        status: (periodCounts.get(key) ?? 0) > 1 ? '同周期冲突' : reportDates(projected).integrity,
        route: { tab: 'reports', reportId: report.id, reportMode: 'read' },
      };
    });
    return [...observations, ...periods].sort((a, b) => b.endDate.localeCompare(a.endDate) || a.id.localeCompare(b.id));
  }, [history, reports]);
  const visible = rows.filter((row) => (!type || row.type === type)
    && (!source || row.source === source) && (!status || row.status === status)
    && (!start || row.endDate >= start) && (!end || row.startDate <= end));
  const sources = [...new Set(rows.map((row) => row.source))].sort();
  const statuses = [...new Set(rows.map((row) => row.status))].sort();
  const invalidRange = Boolean(start && end && start > end);

  return <Card className="space-y-3 p-4">
    <h2 className="font-semibold">复盘记录</h2>
    <div className="flex flex-wrap items-end gap-3">
      <label className="trend-field">类型
        <select value={type} onChange={(event) => setType(event.target.value)}>
          <option value="">全部类型</option>
          {Object.entries(typeLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <label className="trend-field">来源
        <select value={source} onChange={(event) => setSource(event.target.value)}>
          <option value="">全部来源</option>
          {sources.map((value) => <option key={value}>{value}</option>)}
        </select>
      </label>
      <label className="trend-field">状态
        <select value={status} onChange={(event) => setStatus(event.target.value)}>
          <option value="">全部状态</option>
          {statuses.map((value) => <option key={value}>{value}</option>)}
        </select>
      </label>
      <TextField label="复盘开始日期" type="date" value={start} onChange={(event) => setStart(event.target.value)} />
      <TextField label="复盘结束日期" type="date" value={end} onChange={(event) => setEnd(event.target.value)} />
    </div>
    {invalidRange ? <p role="alert">结束日期须等于或晚于开始日期。</p>
      : visible.length === 0 ? <p className="text-sm text-slate-500">没有符合条件的复盘记录。</p>
        : <ul className="max-h-96 divide-y overflow-auto">
          {visible.map((row) => <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <span className="min-w-0">
              <span className="block break-words text-sm font-medium">{row.title}</span>
              <span className="text-xs text-slate-500">{typeLabels[row.type]} · {row.source}{row.startDate !== row.endDate ? ` · ${row.startDate} ～ ${row.endDate}` : ''}</span>
            </span>
            <span className="flex items-center gap-2">
              <Badge tone={row.status.includes('冲突') ? 'amber' : 'slate'}>{row.status}</Badge>
              <Button size="sm" variant="outline" onClick={() => navigate(row.route)}>查看记录</Button>
            </span>
          </li>)}
        </ul>}
  </Card>;
}
