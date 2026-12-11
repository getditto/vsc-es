export const SUBSCRIPTION_PRIORITIES = ['High', 'Normal', 'Low', 'Bulk'] as const;
export type SubscriptionPriority = (typeof SUBSCRIPTION_PRIORITIES)[number];

export const DEFAULT_SUBSCRIPTION_PRIORITY = 'Normal';

export function isSubscriptionPriority(value: unknown): value is SubscriptionPriority {
  return SUBSCRIPTION_PRIORITIES.some(priority => priority === value);
}
