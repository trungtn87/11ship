import { Injectable } from '@nestjs/common';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { SessionRepository } from './session-repository';

@Injectable()
export class AdminSessionRevocationParticipant {
  constructor(private readonly sessions: SessionRepository = new SessionRepository()) {}

  async revokeAllForUser(context: TransactionContext, userId: string): Promise<number> {
    return this.sessions.revokeAllForUser(context, userId);
  }
}
