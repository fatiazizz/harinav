import request from 'supertest';
import type { Express } from 'express';
import { env } from '../../src/config/env.js';

/** A tiny cookie jar for integration tests: keeps the latest value of each cookie. */
export class Browser {
  cookies = new Map<string, string>();
  constructor(private readonly app: Express) {}
  private header() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  private keep(res: request.Response) {
    const raw = (res.headers['set-cookie'] as unknown as string[] | undefined) ?? [];
    for (const c of raw) {
      const [pair] = c.split(';');
      const [name, value] = pair!.split('=');
      if (!value || /Expires=Thu, 01 Jan 1970/.test(c)) this.cookies.delete(name!);
      else this.cookies.set(name!, value);
    }
    return res;
  }
  async get(path: string) {
    return this.keep(await request(this.app).get(path).set('Cookie', this.header()));
  }
  async send(method: 'post' | 'patch' | 'put' | 'delete', path: string, body?: object) {
    const r = request(this.app)
      [method](path)
      .set('Cookie', this.header())
      .set('Origin', env.APP_ORIGIN);
    return this.keep(await (body ? r.send(body) : r));
  }
  register(email: string, privacy = { saveTripHistory: false, savePreferences: false }) {
    return this.send('post', '/api/auth/register', {
      email,
      password: 'correct horse battery',
      ...privacy,
    });
  }
  login(email: string) {
    return this.send('post', '/api/auth/login', { email, password: 'correct horse battery' });
  }
}
