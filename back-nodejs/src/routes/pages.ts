import { readFileSync } from 'node:fs';
import type { Application, Request, Response } from 'express';
import type { AppContext } from '../context.js';
import { route } from '../openapi.js';

/**
 * The public pages Google's OAuth branding asks for: a home page that says what the service
 * is, and the privacy policy. Both are plain HTML; `{{base}}` becomes the API prefix so the
 * links work when the whole service lives under one (`/disc`).
 */
export function registerPageRoutes(app: Application, ctx: AppContext): void {
  const page = (name: string): string =>
    readFileSync(new URL(`../../public/${name}`, import.meta.url), 'utf8').replaceAll('{{base}}', ctx.config.apiPrefix);
  const send = (html: string) => (_req: Request, res: Response): void => {
    res.status(200).type('html').send(html);
  };
  route(app, 'get', '/', {
    summary: 'Home page',
    description: 'Public HTML page: what the service is, how Google accounts are connected, '
      + 'and a link to the privacy policy. Needs no key.',
  }, send(page('index.html')));
  route(app, 'get', '/privacy', {
    summary: 'Privacy policy',
    description: 'Public HTML page: what the service stores, why, for how long, and how it is protected. Needs no key.',
  }, send(page('privacy.html')));
}
