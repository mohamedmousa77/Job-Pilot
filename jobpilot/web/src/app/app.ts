import { Component, inject } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { Theme } from './core/theme';
import { I18n } from './i18n/i18n';

@Component({ selector: 'app-root', imports: [RouterOutlet], template: '<router-outlet />' })
export class App {
  // created at start-up so the theme and language apply to every page, including sign-in
  private theme = inject(Theme);
  private i18n = inject(I18n);
}
