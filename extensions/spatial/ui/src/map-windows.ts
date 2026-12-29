const openIds = new Set<string>();
const listeners = new Set<() => void>();

export const mapWindows = {
  isOpen: (mapId: string): boolean => openIds.has(mapId),
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  register(mapId: string): () => void {
    openIds.add(mapId);
    for (const listener of [...listeners]) listener();
    return () => { openIds.delete(mapId); };
  },
};

export function waitForWindow(mapId: string): { opened: Promise<void>; stop(): void } {
  let stop = () => {};
  const opened = new Promise<void>(resolve => {
    if (mapWindows.isOpen(mapId)) { resolve(); return; }
    const check = () => { if (mapWindows.isOpen(mapId)) { stop(); resolve(); } };
    stop = mapWindows.subscribe(check);
  });
  return { opened, stop: () => stop() };
}
