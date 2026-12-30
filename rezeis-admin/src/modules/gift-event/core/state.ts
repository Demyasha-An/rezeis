import type { Content, GameState } from './types';

export function createInitialState(content: Content): GameState {
  return {
    contentVersion: content.version,
    streak: { date: null, days: 0 },
    tapper: { date: null, count: 0, realTaps: 0, todayTaps: 0, lastTap: 0, doneDate: null },
    game: { date: null, attempts: 0, best: null, total: null, bonusDate: null, round: null },
    points: 0,
    referrals: 0,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function num(value: unknown, max = 1_000_000): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max ? value : 0;
}

function stamp(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function date(value: unknown): string | null {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

/**
 * Приводит сохранённое состояние к текущей версии. Состояния прошлых версий
 * (квесты, искры, битвы) теряют эти поля, но сохраняют начисленные баллы и рефералов.
 */
export function migrateState(content: Content, raw: unknown): GameState {
  const initial = createInitialState(content);
  if (!isRecord(raw)) return initial;
  const tapper = isRecord(raw.tapper) ? raw.tapper : {};
  const game = isRecord(raw.game) ? raw.game : {};
  const streak = isRecord(raw.streak) ? raw.streak : {};
  // Старый личный рекорд не является суммой попыток турнира.
  const total = isRecord(game.total) && stamp(game.total.at) > 0 && typeof game.total.catches === 'number'
    && Number.isSafeInteger(game.total.catches) && game.total.catches >= 0
    ? { catches: game.total.catches, at: stamp(game.total.at) } : null;
  // Завершённая попытка с нулевым счётом тоже результат: игрок занимает место ниже всех, кто поймал.
  const best = isRecord(game.best) && Number.isInteger(game.best.catches) && (game.best.catches as number) >= 0
    && (game.best.catches as number) <= 1000 && stamp(game.best.at) > 0
    ? { catches: game.best.catches as number, at: stamp(game.best.at) }
    : null;
  const rawRound = isRecord(game.round) ? game.round : null;
  const roundDate = rawRound ? date(rawRound.date) : null;
  const round = rawRound && stamp(rawRound.seed) > 0 && stamp(rawRound.started) > 0 && roundDate
    ? {
      seed: stamp(rawRound.seed), started: stamp(rawRound.started), date: roundDate,
      gifts: Math.min(num(rawRound.gifts), content.game.gifts), lastThrow: stamp(rawRound.lastThrow),
      catches: Math.min(num(rawRound.catches), content.game.gifts),
    }
    : null;
  return {
    contentVersion: content.version,
    streak: { date: date(streak.date), days: num(streak.days) },
    tapper: {
      realTaps: num(tapper.realTaps ?? tapper.count),
      todayTaps: num(tapper.todayTaps),
      date: date(tapper.date),
      count: Math.min(num(tapper.count), content.tapper.goal),
      lastTap: stamp(tapper.lastTap),
      doneDate: date(tapper.doneDate),
    },
    game: {
      date: date(game.date),
      attempts: Math.min(num(game.attempts), content.game.attemptsPerDay),
      best,
      total,
      bonusDate: date(game.bonusDate),
      round,
    },
    points: num(raw.points),
    referrals: num(raw.referrals),
  };
}
