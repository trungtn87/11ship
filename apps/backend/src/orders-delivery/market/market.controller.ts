import { Body, Controller, Get, Header, HttpCode, Param, Post, Query, Req, StreamableFile, UseGuards } from '@nestjs/common';
import { AuthenticatedRequest } from '../../accounts/auth/auth-principal';
import { SessionAuthGuard } from '../../accounts/auth/session-auth.guard';
import { MarketService } from './market-service';

@Controller('market')
export class MarketController {
  constructor(private readonly service: MarketService) {}

  @Get('config')
  async config() {
    return { data: await this.service.config() };
  }

  @Get('listings')
  async feed(@Query() query: unknown) {
    return { data: await this.service.feed(query) };
  }

  @Get('images/:id')
  @Header('Cache-Control', 'public, max-age=60, must-revalidate')
  @Header('Content-Type', 'image/png')
  async image(@Param('id') id: string) {
    return new StreamableFile(await this.service.image(id), { type: 'image/png' });
  }

  @Get('browse')
  @UseGuards(SessionAuthGuard)
  async browse(@Req() req: AuthenticatedRequest, @Query() query: unknown) {
    return { data: await this.service.feed(query, req) };
  }

  @Get('history')
  @UseGuards(SessionAuthGuard)
  async history(@Req() req: AuthenticatedRequest) {
    return { data: await this.service.history(req) };
  }

  @Get('mine')
  @UseGuards(SessionAuthGuard)
  async mine(@Req() req: AuthenticatedRequest) {
    return { data: await this.service.mine(req) };
  }

  @Post('listings')
  @UseGuards(SessionAuthGuard)
  @HttpCode(200)
  async publish(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    return { data: await this.service.publish(req, body) };
  }

  @Post('listings/:id')
  @UseGuards(SessionAuthGuard)
  @HttpCode(200)
  async modify(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Body() body: unknown) {
    return { data: await this.service.modify(req, id, body) };
  }

  @Post('quotes')
  @UseGuards(SessionAuthGuard)
  @HttpCode(200)
  async quote(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    return { data: await this.service.quote(req, body) };
  }

  @Post('orders')
  @UseGuards(SessionAuthGuard)
  @HttpCode(200)
  async order(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    return { data: await this.service.order(req, body) };
  }

  @Get('orders')
  @UseGuards(SessionAuthGuard)
  async orders(@Req() req: AuthenticatedRequest, @Query() query: unknown) {
    return { data: await this.service.orders(req, query) };
  }

  @Post('orders/:id')
  @UseGuards(SessionAuthGuard)
  @HttpCode(200)
  async transition(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Body() body: unknown) {
    return { data: await this.service.transition(req, id, body) };
  }
}
