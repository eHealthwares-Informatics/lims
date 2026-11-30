import { Logger } from '@nestjs/common';

export class ActivityHttpError extends Error {
  constructor(
    readonly method: string,
    readonly url: string,
    readonly status: number,
    readonly body: unknown,
  ) {
    super(
      `HTTP ${method} ${url} -> ${status}: ${
        typeof body === 'string' ? body : JSON.stringify(body)
      }`,
    );
    this.name = 'ActivityHttpError';
  }
}

export type ActivityAuthOptions = {
  identityUrl: string;
  username: string;
  password: string;
};

/** Fetch-based client for the demo-activity generator (identity login + reuse). */
export class ActivityHttp {
  private token: string | null = null;
  private readonly logger = new Logger('ActivityHttp');

  constructor(private readonly options: ActivityAuthOptions) {}

  async getToken(force = false): Promise<string> {
    if (!force && this.token) return this.token;
    const base = this.options.identityUrl.replace(/\/+$/, '');
    const response = await fetch(`${base}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: this.options.username,
        password: this.options.password,
      }),
    });
    if (!response.ok) {
      throw new ActivityHttpError(
        'POST',
        `${base}/auth/login`,
        response.status,
        await this.safeText(response),
      );
    }
    const body = (await response.json()) as { accessToken?: string };
    if (!body.accessToken) throw new Error('Activity login returned no accessToken');
    this.token = body.accessToken;
    this.logger.log(
      `Authenticated as ${this.options.username} at ${this.options.identityUrl}`,
    );
    return this.token;
  }

  async request(
    method: string,
    url: string,
    body?: unknown,
    retry = true,
  ): Promise<any> {
    const token = await this.getToken();
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (response.status === 401 && retry) {
      this.token = null;
      return this.request(method, url, body, false);
    }
    const text = await response.text();
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    if (!response.ok) {
      throw new ActivityHttpError(method, url, response.status, data);
    }
    return data;
  }

  get(url: string): Promise<any> {
    return this.request('GET', url);
  }

  post(url: string, body?: unknown): Promise<any> {
    return this.request('POST', url, body ?? {});
  }

  patch(url: string, body?: unknown): Promise<any> {
    return this.request('PATCH', url, body ?? {});
  }

  private async safeText(response: any): Promise<string> {
    try {
      return await response.text();
    } catch {
      return '';
    }
  }
}
