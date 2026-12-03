import { randomUUID } from "node:crypto";

export function newReceiptNumber(): string {
  return `RCT-${Date.now()}-${randomUUID().slice(0, 8).toUpperCase()}`;
}
