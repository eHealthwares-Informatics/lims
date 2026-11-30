import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/**
 * Identity's people registry.
 *
 * A LIS patient is a person wearing the "patient" hat: claiming links the row to
 * the same identity the EMR uses, so one phone is one person across modules.
 */
@Injectable()
export class IdentityRegistryClient {
  private readonly logger = new Logger(IdentityRegistryClient.name);

  constructor(private readonly config: ConfigService) {}

  private get baseUrl(): string {
    return (
      this.config.get<string>('IDENTITY_SERVICE_URL') ?? 'http://localhost:8092'
    ).replace(/\/+$/, '');
  }

  private get apiKey(): string {
    return this.config.get<string>('INTERNAL_API_KEY') ?? 'rxsoft-internal-key';
  }

  async claim(input: {
    organizationId: string | null;
    name: string;
    phone?: string | null;
    email?: string | null;
    artifactId: string;
  }): Promise<string> {
    const response = await fetch(`${this.baseUrl}/internal/identities/claim`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': this.apiKey },
      body: JSON.stringify({
        organizationId: input.organizationId,
        name: input.name,
        phone: input.phone ?? null,
        email: input.email ?? null,
        module: 'lis',
        artifactType: 'patient',
        artifactId: input.artifactId,
      }),
    });

    const body = (await response.json().catch(() => ({}))) as Record<string, any>;
    if (response.status === 409) {
      throw new ConflictException({
        message:
          'This phone/email already belongs to another person in this organisation',
        conflict: body.conflict ?? null,
      });
    }
    if (!response.ok || !body.userId) {
      this.logger.warn(`[registry] claim rejected (${response.status})`);
      throw new Error(`Identity registry rejected the claim (${response.status})`);
    }
    return String(body.userId);
  }
}
