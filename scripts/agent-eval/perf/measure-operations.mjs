import fs from "node:fs/promises";
import streams from "node:fs";
import childProcess from "node:child_process";
import { AsyncLocalStorage } from "node:async_hooks";
import { syncBuiltinESMExports } from "node:module";
import { promisify } from "node:util";

const calls = new AsyncLocalStorage();
const note = (state, name, started) => {
  if (!state) return;
  const metric = (state[name] ??= { count: 0, ms: 0 });
  metric.count++;
  metric.ms += performance.now() - started;
};

/** Benchmark-process-only probes. Aggregate durations can overlap; never add them as wall time. */
export function installOperationMeasurements() {
  const originalReadStream = streams.createReadStream;
  streams.createReadStream = function (...args) {
    const state = calls.getStore();
    const started = performance.now();
    const stream = originalReadStream.apply(this, args);
    if (state) {
      let completed = false;
      const finish = () => {
        if (completed) return;
        completed = true;
        note(state, "fs.createReadStream", started);
        state["fs.createReadStream"].bytes =
          (state["fs.createReadStream"].bytes ?? 0) + stream.bytesRead;
      };
      stream.once("end", finish);
      stream.once("close", finish);
    }
    return stream;
  };
  const originalSpawn = childProcess.spawn;
  childProcess.spawn = function (...args) {
    const state = calls.getStore();
    const started = performance.now();
    const child = originalSpawn.apply(this, args);
    if (state) {
      child.once("spawn", () => note(state, "process.spawnEventProxy", started));
      child.stdout?.once("data", () => note(state, "process.firstOutputProxy", started));
      child.once("close", () => note(state, "process.lifetime", started));
    }
    return child;
  };
  for (const name of [
    "lstat",
    "stat",
    "realpath",
    "readFile",
    "writeFile",
    "rename",
    "readdir",
    "open",
  ]) {
    const original = fs[name];
    fs[name] = async function (...args) {
      const state = calls.getStore();
      if (!state) return original.apply(this, args);
      const started = performance.now();
      try {
        const value = await original.apply(this, args);
        if (name === "open") {
          for (const method of ["read", "close"]) {
            const operation = value[method];
            value[method] = async function (...args) {
              const started = performance.now();
              try {
                const result = await operation.apply(this, args);
                if (method === "read") {
                  const metric = (state["fs.handle.read"] ??= { count: 0, ms: 0 });
                  metric.bytes = (metric.bytes ?? 0) + result.bytesRead;
                }
                return result;
              } finally {
                note(state, `fs.handle.${method}`, started);
              }
            };
          }
        }
        return value;
      } finally {
        note(state, `fs.${name}`, started);
      }
    };
  }
  const original = childProcess.execFile;
  const originalAsync = promisify(original);
  const measured = function (...args) {
    const state = calls.getStore();
    const started = performance.now();
    const callback = args.at(-1);
    if (state && typeof callback === "function")
      args[args.length - 1] = (...values) => {
        note(state, "process.execFile", started);
        callback(...values);
      };
    return original.apply(this, args);
  };
  measured[promisify.custom] = async (...args) => {
    const state = calls.getStore();
    const started = performance.now();
    try {
      const pending = originalAsync(...args);
      if (state)
        pending.child?.stdout?.once("data", () =>
          note(state, "process.execFileFirstOutputProxy", started),
        );
      return await pending;
    } finally {
      note(state, "process.execFile", started);
    }
  };
  childProcess.execFile = measured;
  syncBuiltinESMExports();
}

export async function measureOperations(operation) {
  const operations = {};
  const started = performance.now();
  try {
    const value = await calls.run(operations, operation);
    return { value, ms: performance.now() - started, operations };
  } catch (error) {
    return { error, ms: performance.now() - started, operations };
  }
}
