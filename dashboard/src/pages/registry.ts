import type { ComponentType } from 'react';
import type { PageProps } from '../nav';
import { SegmentsPage } from './Segments';
import { InsightsPage } from './Insights';
import { TeamPage } from './Team';
import { ExperimentsPage } from './Experiments';
import { AccessPage, ApprovalsPage } from './Access';
import { IntegrationsPage } from './Integrations';
import { ReleasesPage } from './Release';

// Sections added by later phases register here: [route key, label].
export const extraNav: [string, string][] = [['segments', 'Segments'], ['insights', 'Insights'], ['experiments', 'Experiments'], ['releases', 'Releases'], ['approvals', 'Approvals'], ['team', 'Team and API'], ['access', 'Roles and teams'], ['integrations', 'Integrations']];
export const extraRoutes: Record<string, ComponentType<PageProps>> = { segments: SegmentsPage, insights: InsightsPage, experiments: ExperimentsPage, team: TeamPage, approvals: ApprovalsPage, access: AccessPage, integrations: IntegrationsPage, releases: ReleasesPage };
