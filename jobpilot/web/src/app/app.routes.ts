import { Routes, CanActivateFn, Router } from '@angular/router';
import { inject } from '@angular/core';
import { Auth } from './core/auth';
import { Shell } from './shell/shell';

const signedIn: CanActivateFn = async (_r, state) => {
  const auth = inject(Auth); const router = inject(Router);
  try { const s = await auth.refresh(); if (s.authenticated) return true; } catch { /* server unreachable: show login */ }
  return router.createUrlTree(['/login'], { queryParams: { next: state.url } });
};

export const routes: Routes = [
  { path: 'login', loadComponent: () => import('./pages/login').then((m) => m.LoginPage) },
  {
    path: '', component: Shell, canActivate: [signedIn], canActivateChild: [signedIn],
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'command' },
      { path: 'command', loadComponent: () => import('./pages/command-center').then((m) => m.CommandCenterPage) },
      { path: 'applications', loadComponent: () => import('./pages/applications').then((m) => m.ApplicationsPage) },
      { path: 'applications/:id', loadComponent: () => import('./pages/application-detail').then((m) => m.ApplicationDetailPage) },
      { path: 'emails', loadComponent: () => import('./pages/applications').then((m) => m.ApplicationsPage), data: { mode: 'emails' } },
      { path: 'emails/:id', loadComponent: () => import('./pages/email-detail').then((m) => m.EmailDetailPage) },
      { path: 'research/:id', loadComponent: () => import('./pages/research-detail').then((m) => m.ResearchDetailPage) },
      { path: 'discovery', loadComponent: () => import('./pages/discovery').then((m) => m.DiscoveryPage) },
      { path: 'agents', loadComponent: () => import('./pages/agents').then((m) => m.AgentsPage) },
      { path: 'statistics', loadComponent: () => import('./pages/statistics').then((m) => m.StatisticsPage) },
      { path: 'settings', pathMatch: 'full', redirectTo: 'settings/general' },
      { path: 'settings/:section', loadComponent: () => import('./pages/settings').then((m) => m.SettingsPage) },
    ],
  },
  { path: '**', redirectTo: '' },
];
