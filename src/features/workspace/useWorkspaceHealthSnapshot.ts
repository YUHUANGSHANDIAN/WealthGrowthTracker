import { useEffect, useMemo, useState } from 'react';
import { useAppStore } from '../../store/appStore';
import { buildMaintenanceActions, type MaintenanceAction } from '../../utils/maintenance';
import { scanAllHealth } from '../../utils/healthScan';
import type { DataIssue } from '../../utils/dataHealth';
import { verifyAttachments } from '../../services/monthlyPlanning/attachments';

export interface WorkspaceHealthSnapshot {
  issues: DataIssue[];
  maintenanceActions: MaintenanceAction[];
  attachmentStatus: Array<{ key: string; ok: boolean; reason?: string }>;
}

/**
 * One shared projection for the overview and data-maintenance screen.
 * Components may render different subsets, but issue identity and fingerprints
 * come from the same deterministic scan.
 */
export function useWorkspaceHealthSnapshot(options: { hasCustomStorage?: boolean } = {}): WorkspaceHealthSnapshot {
  const channels = useAppStore((state) => state.channels);
  const history = useAppStore((state) => state.history);
  const reports = useAppStore((state) => state.reports);
  const goals = useAppStore((state) => state.goals);
  const primaryGoalId = useAppStore((state) => state.primaryGoalId);
  const levelAchievements = useAppStore((state) => state.levelAchievements);
  const lottery = useAppStore((state) => state.lottery);
  const monthlyPlanning = useAppStore((state) => state.monthlyPlanning);
  const assetClassification = useAppStore((state) => state.assetClassification);
  const [attachmentStatus, setAttachmentStatus] = useState<Array<{ key: string; ok: boolean; reason?: string }>>([]);

  useEffect(() => {
    let active = true;
    const refs = monthlyPlanning.sessions.flatMap((task) =>
      task.documents.map((document) => ({ key: document.relativePath, sha256: document.sha256 })));
    if (!refs.length) {
      setAttachmentStatus([]);
      return () => { active = false; };
    }
    void verifyAttachments(refs).then((status) => {
      if (active) setAttachmentStatus(status);
    });
    return () => { active = false; };
  }, [monthlyPlanning.sessions]);

  const issues = useMemo(() => scanAllHealth({
    channels,
    history,
    reports,
    goals,
    primaryGoalId,
    levelAchievements,
    lottery,
    monthlyPlanning,
    assetClassification,
    attachmentStatus,
  }), [
    channels, history, reports, goals, primaryGoalId, levelAchievements, lottery,
    monthlyPlanning, assetClassification, attachmentStatus,
  ]);
  const maintenanceActions = useMemo(() => buildMaintenanceActions({
    reports,
    history,
    channels,
    hasCustomStorage: options.hasCustomStorage,
    issues,
  }), [reports, history, channels, options.hasCustomStorage, issues]);

  return { issues, maintenanceActions, attachmentStatus };
}
