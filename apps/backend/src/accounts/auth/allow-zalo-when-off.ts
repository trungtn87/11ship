import { SetMetadata } from '@nestjs/common';

export const ALLOW_ZALO_WHEN_OFF = 'auth:allow-zalo-when-off';
export const AllowZaloWhenOff = (): MethodDecorator => SetMetadata(ALLOW_ZALO_WHEN_OFF, true);
