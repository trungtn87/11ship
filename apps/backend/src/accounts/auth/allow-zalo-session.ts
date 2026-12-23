import { SetMetadata } from '@nestjs/common';

export const ALLOW_ZALO_SESSION = 'auth:allow-zalo-session';
export const AllowZaloSession = (): MethodDecorator & ClassDecorator => SetMetadata(ALLOW_ZALO_SESSION, true);
