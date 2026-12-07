import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AppError, TechnicalError } from '../../platform/common/app-errors';
import { DriverRepository } from '../../orders-delivery/driver/driver-repository';
import { TransactionContext } from '../../platform/transaction/transaction-context';
import { WalletRepository } from './wallet-repository';
import { HoldStatus, HoldSummary, unprovisionedView, viewOfRow, WalletHoldRow, WalletView } from './wallet-types';

@Injectable()
export class WalletService {
  constructor(
    private readonly wallets: WalletRepository,
    private readonly drivers: DriverRepository,
  ) {}

  async readWallet(context: TransactionContext, driverId: string): Promise<WalletView> {
    const row = await this.wallets.findByDriverId(context, driverId);
    return row === undefined ? unprovisionedView(driverId) : viewOfRow(row);
  }

  async commissionHoldStatus(context: TransactionContext, assignmentId: string): Promise<HoldStatus | null> {
    return (await this.wallets.findHoldBySource(context, assignmentId))?.status ?? null;
  }

  async listHolds(context: TransactionContext, driverId: string, status?: HoldStatus): Promise<WalletHoldRow[]> {
    const wallet = await this.wallets.findByDriverId(context, driverId);
    return wallet === undefined ? [] : this.wallets.listHolds(context, wallet.walletId, status);
  }

  async holdSummary(context: TransactionContext, driverId: string): Promise<HoldSummary> {
    const wallet = await this.wallets.findByDriverId(context, driverId);
    if (wallet === undefined) {
      return { provisioned: false, driverId, heldVnd: 0n, activeHoldCount: 0, activeHoldTotalVnd: 0n, consistent: true };
    }
    const totals = await this.wallets.activeTotals(context, wallet.walletId);
    return {
      provisioned: true,
      driverId,
      heldVnd: wallet.heldVnd,
      activeHoldCount: totals.count,
      activeHoldTotalVnd: totals.totalVnd,
      consistent: wallet.heldVnd === totals.totalVnd,
    };
  }

  async ensureZeroWallet(context: TransactionContext, driverId: string): Promise<{ readonly wallet: Extract<WalletView, { provisioned: true }>; readonly created: boolean }> {
    const driver = await this.drivers.lockById(context, driverId);
    if (driver === undefined) {
      throw new AppError('DRIVER_NOT_FOUND');
    }
    const inserted = await this.wallets.insertZero(context, randomUUID(), driverId);
    if (inserted !== undefined) {
      return { wallet: provisioned(viewOfRow(inserted)), created: true };
    }
    const existing = await this.wallets.findByDriverId(context, driverId);
    if (existing === undefined) {
      throw new TechnicalError('internal', 'Wallet vanished between the conflict and the read');
    }
    return { wallet: provisioned(viewOfRow(existing)), created: false };
  }
}

function provisioned(view: WalletView): Extract<WalletView, { provisioned: true }> {
  if (!view.provisioned) {
    throw new TechnicalError('internal', 'A stored wallet was reported as not provisioned');
  }
  return view;
}
