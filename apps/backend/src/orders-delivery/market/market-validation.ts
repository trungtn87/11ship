import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { parseImageUploadBody } from '../../merchants/menu/menu-validation';
import { MAX_COD_VND, parseDeliveryId, shaped, text } from '../delivery/delivery-validation';

export function integer(value: unknown, min = 1, max = 2147483647): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw new BadRequestException();
  return value;
}

export function choice<T extends string>(v: unknown, options: readonly T[]): T {
  if (typeof v !== 'string' || !options.includes(v as T)) throw new BadRequestException();
  return v as T;
}

export function listingInput(value: unknown) {
  const b = shaped(
    value,
    ['address_id', 'title', 'description', 'price', 'unit', 'category', 'hours'],
    ['image', 'copy_id', 'use_by'],
  );
  const hours = integer(b.hours);
  if (![2, 6, 24, 72, 168].includes(hours) || (b.image === undefined) === (b.copy_id === undefined)) throw new BadRequestException();
  const image = b.image === undefined ? null : listingPhoto(b.image);
  if (b.use_by !== undefined && (typeof b.use_by !== 'string' || !Number.isFinite(Date.parse(b.use_by)))) throw new BadRequestException();
  return {
    image,
    values: {
      address: parseDeliveryId(b.address_id),
      title: text(b.title, 1, 60),
      description: text(b.description, 1, 400),
      price: integer(b.price, 1, MAX_COD_VND),
      unit: text(b.unit, 1, 16),
      category: choice(b.category, ['produce', 'food', 'household']),
      hours,
      useBy: typeof b.use_by === 'string' ? new Date(b.use_by).toISOString() : null,
      copy: b.copy_id === undefined ? null : parseDeliveryId(b.copy_id),
      digest: image ? createHash('sha256').update(image).digest('hex') : null,
    },
  };
}

export function listingPhoto(value: unknown): Buffer {
  const { bytes, contentType } = parseImageUploadBody(value);
  if (
    contentType !== 'image/png' ||
    bytes.length < 57 ||
    bytes.length > 2400000 ||
    bytes.toString('ascii', 12, 16) !== 'IHDR' ||
    bytes.readUInt32BE(8) !== 13 ||
    bytes.readUInt32BE(16) === 0 ||
    bytes.readUInt32BE(20) === 0 ||
    bytes.readUInt32BE(16) > 1280 ||
    bytes.readUInt32BE(20) > 1280
  )
    throw new BadRequestException();
  const parts = [bytes.subarray(0, 8)];
  let offset = 8;
  let data = false;
  while (offset + 12 <= bytes.length) {
    const end = offset + bytes.readUInt32BE(offset) + 12;
    if (end > bytes.length) throw new BadRequestException();
    const kind = bytes.toString('latin1', offset + 4, offset + 8);
    if (kind === 'IHDR' && offset !== 8) throw new BadRequestException();
    if (['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND'].includes(kind)) parts.push(bytes.subarray(offset, end));
    if (kind === 'IDAT') data = true;
    if (kind === 'IEND' && data && end === bytes.length) return Buffer.concat(parts);
    offset = end;
  }
  throw new BadRequestException();
}

export function purchaseInput(value: unknown, commit: boolean) {
  const keys = ['listing_id', 'quantity', 'address_id'];
  const b = shaped(value, commit ? [...keys, 'version', 'fee', 'address_version', 'authorize_shipping'] : keys, commit ? ['note'] : []);
  if (commit && b.authorize_shipping !== true) throw new BadRequestException();
  return {
    id: parseDeliveryId(b.listing_id),
    quantity: integer(b.quantity, 1, 999),
    address: parseDeliveryId(b.address_id),
    version: commit ? integer(b.version) : null,
    fee: commit ? integer(b.fee, 0) : null,
    addressVersion: commit ? integer(b.address_version) : null,
    note: b.note === undefined ? '' : text(b.note, 0, 160),
  };
}
