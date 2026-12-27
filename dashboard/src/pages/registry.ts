import type { ComponentType } from 'react';
import type { PageProps } from '../nav';

// Sections added by later phases register here: [route key, label].
export const extraNav: [string, string][] = [];
export const extraRoutes: Record<string, ComponentType<PageProps>> = {};
