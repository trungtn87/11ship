import { Controller, Get, Param, Res, StreamableFile } from '@nestjs/common';
import { ShopLogo } from '../shop/shop-logo';
import { ShopLogoService } from './shop-logo-service';

type HeaderResponse = { setHeader(name: string, value: string): unknown };

function imageResponse(image: ShopLogo, response: HeaderResponse): StreamableFile {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  return new StreamableFile(Buffer.from(image.data_base64, 'base64'), { type: image.content_type });
}

@Controller('shops')
export class ShopLogoController {
  constructor(private readonly logos: ShopLogoService) {}

  @Get(':shopId/logo')
  async read(@Param('shopId') shopId: string, @Res({ passthrough: true }) response: HeaderResponse) {
    return imageResponse(await this.logos.read(shopId), response);
  }

  @Get(':shopId/banner')
  async readBanner(@Param('shopId') shopId: string, @Res({ passthrough: true }) response: HeaderResponse) {
    return imageResponse(await this.logos.readBanner(shopId), response);
  }
}
