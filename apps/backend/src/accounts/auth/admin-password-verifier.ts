import { Inject, Injectable } from '@nestjs/common';
import { PASSWORD_HASHER, PasswordHasher } from './password-hasher';

@Injectable()
export class AdminPasswordVerifier {
  constructor(@Inject(PASSWORD_HASHER) private readonly hasher: PasswordHasher) {}

  verify(passwordHash: string, password: string): Promise<boolean> {
    return this.hasher.verify(passwordHash, password);
  }

  verifyAgainstDummy(password: string): Promise<void> {
    return this.hasher.verifyAgainstDummy(password);
  }

  hash(password: string): Promise<string> {
    return this.hasher.hash(password);
  }
}
