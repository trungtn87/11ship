import { OnModuleInit } from '@nestjs/common';
import * as argon2 from 'argon2';
import { randomBytes } from 'node:crypto';

export const ARGON2_MEMORY_COST_KIB = 19_456;
export const ARGON2_TIME_COST = 2;
export const ARGON2_PARALLELISM = 1;

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(passwordHash: string, password: string): Promise<boolean>;
  verifyAgainstDummy(password: string): Promise<void>;
}

const OPTIONS = {
  type: argon2.argon2id,
  memoryCost: ARGON2_MEMORY_COST_KIB,
  timeCost: ARGON2_TIME_COST,
  parallelism: ARGON2_PARALLELISM,
} as const;

export class Argon2idPasswordHasher implements PasswordHasher, OnModuleInit {
  readonly #dummy: Promise<string> = argon2.hash(randomBytes(32).toString('base64url'), OPTIONS);

  constructor() {
    this.#dummy.catch(() => undefined);
  }

  async onModuleInit(): Promise<void> {
    await this.#dummy;
  }

  hash(password: string): Promise<string> {
    return argon2.hash(password, OPTIONS);
  }

  verify(passwordHash: string, password: string): Promise<boolean> {
    return argon2.verify(passwordHash, password);
  }

  async verifyAgainstDummy(password: string): Promise<void> {
    await argon2.verify(await this.#dummy, password);
  }
}

export const PASSWORD_HASHER = Symbol('PASSWORD_HASHER');
