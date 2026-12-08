import { Controller, HttpCode, Post, Req, Res } from '@nestjs/common';
import { TechnicalError } from '../../platform/common/app-errors';
import { SepayWebhookService } from './sepay-webhook.service';

interface RawRequest {
  readonly rawBody?: Buffer;
  readonly headers: Record<string, unknown>;
}

interface StatusResponse {
  status(code: number): unknown;
}

@Controller('integrations/sepay')
export class SepayWebhookController {
  constructor(private readonly webhook: SepayWebhookService) {}

  @Post('transaction')
  @HttpCode(200)
  async transaction(@Req() request: RawRequest, @Res({ passthrough: true }) response: StatusResponse) {
    if (!Buffer.isBuffer(request.rawBody)) {
      throw new TechnicalError('internal', 'SePay raw body was not captured');
    }
    const result = await this.webhook.receive({
      rawBody: request.rawBody,
      timestampHeader: request.headers['x-sepay-timestamp'],
      signatureHeader: request.headers['x-sepay-signature'],
      nowSeconds: Math.floor(Date.now() / 1000),
      env: process.env,
    });
    response.status(result.status);
    return result.body;
  }
}
