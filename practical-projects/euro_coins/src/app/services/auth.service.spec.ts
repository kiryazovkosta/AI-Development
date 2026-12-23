import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { createClient } from '@supabase/supabase-js';
import { AuthService } from './auth.service';
import { SupabaseService } from './supabase.service';

/** Uses the real supabase-js client, so the test covers what is sent to the server */
describe('AuthService', () => {
  let stored: Map<string, string>;
  let logoutRequests: string[];
  let requests: { path: string; body: unknown }[];
  let reply: (path: string) => Response | undefined;
  let online: boolean;
  let navigate: jasmine.Spy;
  let service: AuthService;

  beforeEach(async () => {
    const expiresAt = Math.floor(Date.now() / 1000) + 3600;
    const encode = (value: object) => btoa(JSON.stringify(value)).replace(/=+$/, '');
    const session = {
      access_token: `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: 'u', exp: expiresAt })}.x`,
      refresh_token: 'r',
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: expiresAt,
      user: { id: 'u', email: 'collector@example.com' },
    };
    stored = new Map([['session', JSON.stringify(session)]]);
    logoutRequests = [];
    requests = [];
    reply = () => undefined;
    online = true;
    navigate = jasmine.createSpy('navigate');

    const client = createClient('https://example.supabase.co', 'anon', {
      auth: {
        storageKey: 'session',
        autoRefreshToken: false,
        storage: {
          getItem: (key) => stored.get(key) ?? null,
          setItem: (key, value) => void stored.set(key, value),
          removeItem: (key) => void stored.delete(key),
        },
      },
      global: {
        fetch: async (input, init) => {
          const url = String(input);
          if (url.includes('/logout')) logoutRequests.push(url);
          const { pathname, search } = new URL(url);
          if (pathname.startsWith('/auth/')) {
            requests.push({
              path: pathname.replace('/auth/v1', '') + search,
              body: init?.body ? JSON.parse(String(init.body)) : null,
            });
          }
          if (!online) throw new TypeError('Failed to fetch');
          const custom = reply(pathname);
          if (custom) return custom;
          return url.includes('/logout')
            ? new Response(null, { status: 204 })
            : new Response('[]', { headers: { 'content-type': 'application/json' } });
        },
      },
    });

    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: SupabaseService, useValue: { client } },
        { provide: Router, useValue: { navigate } },
      ],
    });
    service = TestBed.inject(AuthService);
    await client.auth.getSession();
    while (service.isLoading()) await new Promise((resolve) => setTimeout(resolve));
  });

  it('ends only the session of this device', async () => {
    expect(service.isAuthenticated()).toBeTrue();
    await service.logout();
    expect(logoutRequests.length).toBe(1);
    expect(new URL(logoutRequests[0]).searchParams.get('scope')).toBe('local');
    expect(service.isAuthenticated()).toBeFalse();
    expect(stored.has('session')).toBeFalse();
    expect(navigate).toHaveBeenCalledWith(['/login']);
  });

  it('signs out on this device without a network', async () => {
    online = false;
    await service.logout();
    expect(service.isAuthenticated()).toBeFalse();
    expect(stored.has('session')).toBeFalse();
  });

  describe('changePassword', () => {
    const answer = (body: object, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        // supabase-js reads error codes from "code" only for this API version
        headers: { 'content-type': 'application/json', 'x-supabase-api-version': '2024-01-01' },
      });
    const signedIn = () => answer(JSON.parse(stored.get('session')!));
    const user = { id: 'u', email: 'collector@example.com' };

    it('checks the current password, changes it and signs out the other devices', async () => {
      reply = (path) =>
        path.endsWith('/token') ? signedIn() : path.endsWith('/user') ? answer(user) : undefined;

      expect(await service.changePassword('old', 'Coins-24')).toBeNull();

      expect(requests.map((request) => request.path.split('&')[0])).toEqual([
        '/token?grant_type=password',
        '/user',
        '/logout?scope=others',
      ]);
      expect(requests[0].body).toEqual(
        jasmine.objectContaining({ email: 'collector@example.com', password: 'old' })
      );
      expect(requests[1].body).toEqual(
        jasmine.objectContaining({ password: 'Coins-24', current_password: 'old' })
      );
      expect(service.isAuthenticated()).toBeTrue();
      expect(stored.has('session')).toBeTrue();
    });

    it('changes nothing when the current password is wrong, and stays signed in', async () => {
      reply = () => answer({ code: 'invalid_credentials', message: 'Invalid' }, 400);

      const error = await service.changePassword('bad', 'Coins-24');

      expect(error?.message).toBe('Your current password is not correct.');
      expect(requests.length).toBe(1);
      expect(service.isAuthenticated()).toBeTrue();
    });

    it('explains why Supabase refused the new password', async () => {
      reply = (path) =>
        path.endsWith('/token')
          ? signedIn()
          : answer({ code: 'same_password', message: 'Same' }, 422);

      const error = await service.changePassword('Coins-24', 'Coins-24');

      expect(error?.message).toContain('must be different');
      expect(logoutRequests).toEqual([]);
    });
  });
});
