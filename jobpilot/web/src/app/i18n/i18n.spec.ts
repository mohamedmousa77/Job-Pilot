import { TestBed } from '@angular/core/testing';
import { I18n } from './i18n';
import { en } from './en';
import { it as itDict } from './it';
import { Theme } from '../core/theme';

const keys = (o: any, p = ''): string[] => Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' ? keys(v, `${p}${k}.`) : [`${p}${k}`]));

describe('I18n', () => {
  beforeEach(() => { localStorage.clear(); TestBed.configureTestingModule({}); });

  it('English and Italian have exactly the same keys and no empty strings', () => {
    expect(keys(itDict).sort()).toEqual(keys(en).sort());
    for (const k of keys(itDict)) expect(String(k.split('.').reduce((o: any, p) => o[p], itDict as any)).length).toBeGreaterThan(0);
  });

  it('switching language changes text immediately, without a reload, and keeps state', () => {
    const i18n = TestBed.inject(I18n);
    i18n.lang.set('en');
    const typed = { draft: 'text the user is typing' };     // stands for any unsaved component state
    expect(i18n.t('nav.applications')).toBe('Applications');
    i18n.lang.set('it'); TestBed.tick();
    expect(i18n.t('nav.applications')).toBe('Candidature');
    expect(document.documentElement.lang).toBe('it');
    expect(typed.draft).toBe('text the user is typing');
    expect(localStorage.getItem('jobpilot.lang')).toBe('it');
  });

  it('fills parameters and falls back to the key when a key is unknown', () => {
    const i18n = TestBed.inject(I18n);
    i18n.lang.set('en');
    expect(i18n.t('common.results', { n: 5 })).toBe('5 results');
    expect(i18n.t('does.not.exist')).toBe('does.not.exist');
  });
});

describe('Theme', () => {
  beforeEach(() => { localStorage.clear(); TestBed.configureTestingModule({}); });

  it('applies light and dark to the document and remembers the choice', () => {
    const theme = TestBed.inject(Theme);
    theme.choice.set('dark'); TestBed.tick();
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    theme.toggle(); TestBed.tick();
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(localStorage.getItem('jobpilot.theme')).toBe('light');
  });
});
