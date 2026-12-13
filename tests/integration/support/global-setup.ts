import { assertTestTarget } from './assert-test-target';

export default async function globalSetup(): Promise<void> {
  await assertTestTarget(process.env);
}
