import { Injectable } from '@nestjs/common';
import { TransactionContext } from '../../platform/transaction/transaction-context';

export type WalletReadiness = { readonly ready: true } | { readonly ready: false; readonly reason: 'WALLET_NOT_AVAILABLE' | 'BALANCE_TOO_LOW' | 'FUNDING_TOO_LOW' };
export type WalletSettlement = { readonly settled: true } | { readonly settled: false; readonly reason: 'WALLET_NOT_AVAILABLE' | 'BALANCE_REMAINING' };

export type WalletFunding = { readonly funded: true } | { readonly funded: false; readonly reason: 'WALLET_NOT_AVAILABLE' | 'FUNDING_TOO_LOW' };

export interface DriverWalletPort {
  fundingForActivation(context: TransactionContext, driverId: string): Promise<WalletFunding>;
  readinessForOrders(context: TransactionContext, driverId: string): Promise<WalletReadiness>;
  settlementForClosure(context: TransactionContext, driverId: string): Promise<WalletSettlement>;
}

export const DRIVER_WALLET_PORT = Symbol('DRIVER_WALLET_PORT');

export class NotIntegratedDriverWalletPort implements DriverWalletPort {
  fundingForActivation(): Promise<WalletFunding> {
    return Promise.resolve({ funded: false, reason: 'WALLET_NOT_AVAILABLE' });
  }

  readinessForOrders(): Promise<WalletReadiness> {
    return Promise.resolve({ ready: false, reason: 'WALLET_NOT_AVAILABLE' });
  }

  settlementForClosure(): Promise<WalletSettlement> {
    return Promise.resolve({ settled: false, reason: 'WALLET_NOT_AVAILABLE' });
  }
}

@Injectable()
export class DelegatingDriverWalletPort implements DriverWalletPort {
  #target: DriverWalletPort = new NotIntegratedDriverWalletPort();
  #bound = false;

  bind(target: DriverWalletPort): void {
    if (this.#bound) {
      throw new Error('The driver wallet port is already bound');
    }
    this.#target = target;
    this.#bound = true;
  }

  fundingForActivation(context: TransactionContext, driverId: string): Promise<WalletFunding> {
    return this.#target.fundingForActivation(context, driverId);
  }

  readinessForOrders(context: TransactionContext, driverId: string): Promise<WalletReadiness> {
    return this.#target.readinessForOrders(context, driverId);
  }

  settlementForClosure(context: TransactionContext, driverId: string): Promise<WalletSettlement> {
    return this.#target.settlementForClosure(context, driverId);
  }
}
