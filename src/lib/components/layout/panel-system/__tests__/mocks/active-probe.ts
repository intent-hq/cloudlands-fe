const probes: Array<() => boolean> = [];

export function registerActiveProbe(read: () => boolean): void {
  probes.push(read);
}

export function readActiveProbes(): boolean[] {
  return probes.map((read) => read());
}

export function resetActiveProbes(): void {
  probes.length = 0;
}
