import type { ComponentType } from 'react';
import type { PageProps } from '../nav';
import { SegmentsPage } from './Segments';
import { InsightsPage } from './Insights';
import { TeamPage } from './Team';
import { ExperimentsPage } from './Experiments';

// Sections added by later phases register here: [route key, label].
export const extraNav: [string, string][] = [['segments', 'Segments'], ['insights', 'Insights'], ['experiments', 'Experiments'], ['team', 'Team and API']];
export const extraRoutes: Record<string, ComponentType<PageProps>> = { segments: SegmentsPage, insights: InsightsPage, experiments: ExperimentsPage, team: TeamPage };
