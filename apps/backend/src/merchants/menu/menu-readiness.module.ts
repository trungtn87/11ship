import { Module } from '@nestjs/common';
import { MenuReadinessReader } from './menu-readiness-reader';

@Module({ providers: [MenuReadinessReader], exports: [MenuReadinessReader] })
export class MenuReadinessModule {}
