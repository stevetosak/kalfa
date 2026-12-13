/** Waits in place: a command that polls has nothing else to do meanwhile. */
export const sleepSync = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
