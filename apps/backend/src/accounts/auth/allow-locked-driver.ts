import { SetMetadata } from '@nestjs/common';

export const ALLOW_LOCKED_DRIVER = 'auth:allow-locked-driver';
export const AllowLockedDriver = (): MethodDecorator & ClassDecorator => SetMetadata(ALLOW_LOCKED_DRIVER, true);
