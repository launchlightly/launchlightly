import type { Project } from './api';

export interface User { id: string; email: string; name: string; role: 'admin' | 'writer' | 'reader' }

export interface PageProps {
  project: Project;
  envKey: string;
  setEnvKey: (k: string) => void;
  user: User;
  reloadProjects: () => void;
  params: string[];
}

export const go = (path: string) => { location.hash = path; };
export const canWrite = (u: User) => u.role !== 'reader';
