import { SetMetadata } from '@nestjs/common';

export const ALLOW_ZALO_SESSION = 'auth:allow-zalo-session';
export const AllowZaloSession = (): MethodDecorator => SetMetadata(ALLOW_ZALO_SESSION, true);
