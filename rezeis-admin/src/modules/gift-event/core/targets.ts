export interface Target {
  id: number;
  x: number;
  y: number;
  /** Печь потухла, дыма нет — можно бросать. */
  open: boolean;
}

/** Сколько домов на улице. */
export const HOUSES = 10;

/** Дымоходы домов: фиксированные точки, слегка смещённые по seed. */
export function chimneys(seed: number): Omit<Target, 'open'>[] {
  let n = seed >>> 0;
  const random = () => ((n = (Math.imul(n, 1664525) + 1013904223) >>> 0) / 4294967296);
  return Array.from({ length: HOUSES }, (_, id) => ({
    id,
    x: (id + 0.5) / HOUSES + (random() - 0.5) * 0.04,
    y: 0.3 + random() * 0.14,
  }));
}

/** Открыт ли дымоход в момент time: дым идёт периодически, фаза и период зависят от seed. */
export function chimneyOpen(seed: number, id: number, time: number, duration: number): boolean {
  let n = (seed ^ Math.imul(id + 1, 0x9e3779b1)) >>> 0;
  const random = () => ((n = (Math.imul(n, 1664525) + 1013904223) >>> 0) / 4294967296);
  const period = 4 + random() * 2.5;
  const burning = 2 + random() * 1.2;
  const phase = random() * period;
  if (!Number.isFinite(time) || time < 0 || time >= duration) return false;
  return (time + phase) % period >= burning;
}

/** Дымоходы в момент времени: что видит игрок и что проверяет сервер. */
export function targetsFor(seed: number, time: number, duration: number): Target[] {
  return chimneys(seed).map(target => ({ ...target, open: chimneyOpen(seed, target.id, time, duration) }));
}

// При пересечении зон нельзя перенаправить подарок из горящей трубы в соседнюю.
export function nearestChimney(seed: number, x: number, y: number,
  radius: { x: number; y: number }): number | null {
  let best: number | null = null;
  let bestDistance = Infinity;
  for (const target of chimneys(seed)) {
    const dx = (target.x - x) / radius.x;
    const dy = (target.y - y) / radius.y;
    if (Math.abs(dx) > 1 || Math.abs(dy) > 1) continue;
    const distance = dx * dx + dy * dy;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = target.id;
    }
  }
  return best;
}

export function smokingAt(seed: number, time: number, duration: number, x: number, y: number,
  radius: { x: number; y: number }): boolean {
  const id = nearestChimney(seed, x, y, radius);
  return id !== null && !chimneyOpen(seed, id, time, duration);
}

export function caughtBy(seed: number, time: number, duration: number, x: number, y: number,
  radius: { x: number; y: number }): number | null {
  const id = nearestChimney(seed, x, y, radius);
  return id !== null && chimneyOpen(seed, id, time, duration) ? id : null;
}
