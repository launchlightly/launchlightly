import type { ComponentType } from 'react';
import type { PageProps } from '../nav';
import { SegmentsPage } from './Segments';

// Sections added by later phases register here: [route key, label].
export const extraNav: [string, string][] = [['segments', 'Segments']];
export const extraRoutes: Record<string, ComponentType<PageProps>> = { segments: SegmentsPage };
