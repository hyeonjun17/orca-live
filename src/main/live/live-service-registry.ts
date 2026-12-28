import type { LiveSessionService } from './live-session-service'

// Keyed by runtime, so RPC handlers reach the service without a new field on the runtime class.
const services = new WeakMap<object, LiveSessionService>()

export function registerLiveSessionService(runtime: object, service: LiveSessionService): void {
  services.set(runtime, service)
}

export function liveSessionServiceOf(runtime: object): LiveSessionService | null {
  return services.get(runtime) ?? null
}
