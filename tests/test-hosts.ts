import { afterEach } from "vitest";
import {
  createPluginRuntimeTestHost,
  createPluginTestHost,
  type PluginRuntimeTestHost,
  type PluginRuntimeTestHostOptions,
  type PluginTestHost,
} from "@emdash-cms/plugin-test";

/**
 * Sandbox test hosts that belong to one test and are disposed after it.
 *
 * A test that times out keeps running in the background while the next test starts. Every host
 * shares one D1 database, and `dispose()` deletes every Durable Object. A late host from the
 * ended test must therefore not be handed to the next test, write to the database, or be
 * disposed. Hosts made here stop working once their test has ended: their next call throws
 * instead. Call this once at the top level of a test file.
 */
export function hostsPerTest() {
  let generation = 0;
  const live = new Set<{ dispose(): Promise<void> }>();
  afterEach(async () => {
    generation++;
    const hosts = [...live];
    live.clear();
    // dispose() is idempotent, so a host the test disposed itself is fine here.
    for (const host of hosts) await host.dispose();
  });
  async function track<T extends { dispose(): Promise<void> }>(create: () => Promise<T>): Promise<T> {
    const own = generation;
    const ended = () => own !== generation;
    const host = await create();
    // Not disposed: that would delete the Durable Objects of the test that is running now.
    if (ended()) throw testEnded();
    live.add(host);
    return guard(host, ended, new WeakMap());
  }
  return {
    runtime: (options?: PluginRuntimeTestHostOptions): Promise<PluginRuntimeTestHost> =>
      track(() => createPluginRuntimeTestHost(options)),
    plugin: (): Promise<PluginTestHost> => track(() => createPluginTestHost()),
  };
}

function testEnded() {
  return new Error(
    "This test already ended (it timed out); its test host no longer touches the database the next test uses",
  );
}

/** Wraps the host and its nested objects so that every method call throws once the test has ended. */
function guard<T extends object>(target: T, ended: () => boolean, seen: WeakMap<object, object>): T {
  const known = seen.get(target);
  if (known) return known as T;
  const wrapped = new Proxy(target, {
    get(object, key) {
      const value = Reflect.get(object, key);
      const descriptor = Reflect.getOwnPropertyDescriptor(object, key);
      // A proxy must return such properties unchanged.
      if (descriptor && !descriptor.configurable && !descriptor.writable) return value;
      if (typeof value === "function")
        return (...args: unknown[]) => {
          if (ended()) throw testEnded();
          return Reflect.apply(value, object, args);
        };
      if (value !== null && typeof value === "object") return guard(value, ended, seen);
      return value;
    },
  });
  seen.set(target, wrapped);
  return wrapped;
}
