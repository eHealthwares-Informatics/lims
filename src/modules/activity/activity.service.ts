import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ActivityHttp } from './activity.http';

export type ActivityRunResult = {
  date: string;
  patientId?: string;
  orders?: number;
  results?: number;
  skipped?: boolean;
  reason?: string;
  error?: string;
};

/**
 * Daily demo-activity generator for the LIS.
 *
 * Creates lab orders (direct path) and a result for every order item through
 * the LIS HTTP API, reusing one anchor patient (the same MRN the EMR sends).
 * Idempotent per calendar day.
 */
@Injectable()
export class ActivityService {
  private readonly logger = new Logger(ActivityService.name);
  private readonly http: ActivityHttp;

  constructor(private readonly config: ConfigService) {
    this.http = new ActivityHttp({
      identityUrl: this.identityUrl,
      username: this.config.get<string>('ACTIVITY_SERVICE_USERNAME') ?? 'admin',
      password: this.config.get<string>('ACTIVITY_SERVICE_PASSWORD') ?? 'password',
    });
  }

  async run(): Promise<ActivityRunResult> {
    const today = todayIso();
    if (!this.enabled) {
      return { date: today, skipped: true, reason: 'ACTIVITY_ENABLED is false' };
    }

    const result: ActivityRunResult = { date: today };
    try {
      await this.http.getToken();
      const patient = await this.ensurePatient();
      result.patientId = patient.patientId;

      const test = await this.firstTestDefinition();
      if (!test?.id) {
        result.reason = 'no LIS test definition found';
        this.logger.warn(result.reason);
        return result;
      }

      result.orders = await this.ensureOrders(patient.patientId, test, today);
      result.results = await this.ensureResults(today);
      this.logger.log(`demo activity complete: ${JSON.stringify(result)}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`demo activity failed: ${message}`);
      result.error = message;
    }
    return result;
  }

  // ── Config ────────────────────────────────────────────────────

  private get identityUrl(): string {
    return (
      this.config.get<string>('ACTIVITY_IDENTITY_URL') ??
      this.config.get<string>('IDENTITY_SERVICE_URL') ??
      'http://localhost:8000'
    ).replace(/\/+$/, '');
  }

  private get base(): string {
    return (
      this.config.get<string>('ACTIVITY_LIS_URL') ??
      `http://localhost:${this.config.get<string>('PORT') ?? '8003'}`
    ).replace(/\/+$/, '');
  }

  private get enabled(): boolean {
    const raw = this.config.get<string>('ACTIVITY_ENABLED');
    if (raw !== undefined && raw !== '') return raw === 'true';
    return (this.config.get<string>('NODE_ENV') ?? 'development') !== 'production';
  }

  private get target(): number {
    const value = Number(this.config.get<string>('ACTIVITY_TARGET') ?? 3);
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : 3;
  }

  private get demoMrn(): string {
    return this.config.get<string>('ACTIVITY_DEMO_MRN') ?? 'DEMO-PATIENT';
  }

  // ── Anchors ───────────────────────────────────────────────────

  private async ensurePatient(): Promise<any> {
    const response = await this.http.get(
      `${this.base}/lis/patients?search=${encodeURIComponent(this.demoMrn)}&limit=20`,
    );
    const existing = asRows(response).find(
      (row: any) => row.patientId === this.demoMrn,
    );
    if (existing) return existing;

    this.logger.log(`creating anchor LIS patient ${this.demoMrn}`);
    return this.http.post(`${this.base}/lis/patients`, {
      patientId: this.demoMrn,
      firstName: this.config.get<string>('ACTIVITY_DEMO_FIRST_NAME') ?? 'Demo',
      lastName: this.config.get<string>('ACTIVITY_DEMO_LAST_NAME') ?? 'Patient',
      gender: 'FEMALE',
      dateOfBirth: '1990-01-01',
      phone: this.config.get<string>('ACTIVITY_DEMO_PHONE') ?? '+2349000000001',
      email: this.config.get<string>('ACTIVITY_DEMO_EMAIL') ?? 'demo.patient@example.com',
    });
  }

  private async firstTestDefinition(): Promise<any | null> {
    try {
      const response = await this.http.get(
        `${this.base}/lis/test-definitions?limit=20`,
      );
      const rows = asRows(response);
      return rows.find((row: any) => row.id) ?? null;
    } catch (error) {
      this.logger.warn(`could not load test definitions: ${error}`);
      return null;
    }
  }

  // ── Generators ────────────────────────────────────────────────

  private async ensureOrders(
    patientId: string,
    test: any,
    today: string,
  ): Promise<number> {
    const prefix = `DEMO-LAB-${today}`;
    const response = await this.http.get(
      `${this.base}/lis/orders?search=${encodeURIComponent(this.demoMrn)}&limit=100`,
    );
    const existing = asRows(response).filter((row: any) =>
      String(row.referenceCode ?? '').startsWith(prefix),
    ).length;

    let created = 0;
    for (let index = existing; index < this.target; index += 1) {
      try {
        await this.http.post(`${this.base}/lis/orders`, {
          patientId,
          patientNumber: this.demoMrn,
          patientName: `Demo Patient`,
          source: 'MANUAL',
          referenceCode: `${prefix}-${index + 1}`,
          clinicalNotes: 'Generated by daily demo activity',
          items: [
            {
              testDefinitionId: test.id,
              referenceCode: `${prefix}-${index + 1}-1`,
              notes: 'Demo sample',
            },
          ],
        });
        created += 1;
      } catch (error) {
        this.logger.warn(`lab order ${prefix}-${index + 1} failed: ${error}`);
      }
    }
    return created;
  }

  private async ensureResults(today: string): Promise<number> {
    const prefix = `DEMO-LAB-${today}`;

    const ordersResponse = await this.http.get(
      `${this.base}/lis/orders?search=${encodeURIComponent(this.demoMrn)}&limit=100`,
    );
    const todaysOrders = asRows(ordersResponse).filter((row: any) =>
      String(row.referenceCode ?? '').startsWith(prefix),
    );
    if (!todaysOrders.length) return 0;

    const resultsResponse = await this.http.get(
      `${this.base}/lis/results?limit=200`,
    );
    const withResult = new Set<string>(
      asRows(resultsResponse)
        .map((row: any) => row.orderItemId)
        .filter(Boolean),
    );

    let created = 0;
    for (const order of todaysOrders) {
      for (const item of order.items ?? []) {
        if (!item?.id || withResult.has(item.id)) continue;
        try {
          await this.http.post(`${this.base}/lis/results`, {
            orderItemId: item.id,
            value: demoValue(created),
            notes: 'Generated by daily demo activity',
          });
          created += 1;
        } catch (error) {
          this.logger.warn(`result for order item ${item.id} failed: ${error}`);
        }
      }
    }
    return created;
  }
}

function asRows(response: any): any[] {
  if (Array.isArray(response)) return response;
  if (Array.isArray(response?.data)) return response.data;
  return [];
}

/** `YYYY-MM-DD` in server-local terms. */
function todayIso(date = new Date()): string {
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 10);
}

function demoValue(seed: number): string {
  const values = ['14.5', '7.2', '5.1', '36.6', '120', '98', '4.8', '2.1'];
  return values[seed % values.length];
}
