import type { ProviderAdapterDescriptor, ProviderDescriptor } from './descriptors.js'

/** Typed authoring helper for provider adapter plugins. Validation occurs at registration time. */
export function defineProviderAdapter<T extends ProviderAdapterDescriptor>(descriptor: T): T {
  return descriptor
}

/** Typed authoring helper for provider descriptor plugins. Validation occurs at registration time. */
export function defineProviderDescriptor<T extends ProviderDescriptor>(descriptor: T): T {
  return descriptor
}
