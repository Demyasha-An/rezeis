import { caughtBy, smokingAt } from './targets';
import type { ApplyResult, Content, EventResult, GameEvent, GameState } from './types';

/** Минимальный интервал между засчитанными нажатиями тапалки. */
export const TAP_INTERVAL_MS = 60;
/** Попытка должна закончиться не позднее этого времени с учётом пауз. */
export const ROUND_MAX_MS = 15 * 60 * 1000;
/** Насколько время броска от клиента может отличаться от времени сервера. */
export const THROW_DRIFT_MS = 1500;

function validDate(date: string): boolean {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(date);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

export function visit(state: GameState, today: string): GameState {
  const { date, days } = state.streak;
  if (!validDate(today) || (date && today <= date)) return state;
  const consecutive = date && Date.parse(today) - Date.parse(date) === 86_400_000;
  return { ...state, streak: { date: today, days: consecutive ? days + 1 : 1 } };
}

function validSeed(seed: number): boolean {
  return Number.isSafeInteger(seed) && seed >= 1 && seed <= 0xffffffff;
}

/**
 * Единственная точка правил игры. Состояние иммутабельно: каждое событие
 * возвращает новый объект. Дату и время события задаёт сервер.
 */
export function applyEvent(content: Content, state: GameState, event: GameEvent): ApplyResult {
  const next: GameState = { ...state, tapper: { ...state.tapper }, game: { ...state.game } };
  if ('date' in event) {
    if (state.streak.date && event.date < state.streak.date) return { ok: false, error: 'bad_date' };
    next.streak = visit(state, event.date).streak;
  }
  const boost = Math.max(0, Math.min(2, next.streak.days - 1));
  const result: EventResult = { pointsGained: 0, ratingGained: 0, daysGained: 0, tapperDone: false, game: null };
  const { game } = content;

  switch (event.type) {
    case 'tap': {
      const { date, now } = event;
      const prev = state.tapper;
      if (!validDate(date) || !Number.isSafeInteger(now) || (prev.date && prev.date > date))
        return { ok: false, error: 'bad_date' };
      if (prev.lastTap && now - prev.lastTap < TAP_INTERVAL_MS) return { ok: false, error: 'rate_limited' };
      // Незавершённый цикл переносится на следующий день, завершённый начинается заново.
      if (prev.doneDate === date) return { ok: false, error: 'already_claimed' };
      const todayTaps = prev.date === date ? prev.todayTaps + 1 : 1;
      const extra = boost && todayTaps % (10 / boost) === 0 ? 1 : 0;
      const start = prev.count < content.tapper.goal ? prev.count : 0;
      const count = Math.min(content.tapper.goal, start + 1 + extra);
      const done = count === content.tapper.goal;
      next.tapper = { date, count, todayTaps, realTaps: prev.realTaps + 1, lastTap: now, doneDate: done ? date : prev.doneDate };
      if (done) {
        result.daysGained = content.tapper.days;
        result.tapperDone = true;
      }
      break;
    }
    case 'roundStart': {
      const { date, now, seed } = event;
      const prev = state.game;
      if (!validDate(date) || !Number.isSafeInteger(now) || (prev.date && prev.date > date))
        return { ok: false, error: 'bad_date' };
      if (!validSeed(seed)) return { ok: false, error: 'bad_round' };
      const attempts = prev.date === date ? prev.attempts : 0;
      if (attempts >= game.attemptsPerDay) return { ok: false, error: 'daily_limit' };
      // Незаконченная попытка не возвращается: попытка считается с момента старта.
      next.game = {
        ...prev, date, attempts: attempts + 1,
        round: { seed, started: now, date, gifts: game.gifts, lastThrow: 0, catches: 0 },
      };
      break;
    }
    case 'throw': {
      const { date, now, seed, time, x, y } = event;
      const round = state.game.round;
      if (!validDate(date) || !Number.isSafeInteger(now)) return { ok: false, error: 'bad_date' };
      if (!round || round.seed !== seed || round.date !== date) return { ok: false, error: 'no_round' };
      if (!Number.isFinite(time) || !Number.isFinite(x) || !Number.isFinite(y)
        || time < 0 || x < 0 || x > 1 || y < 0 || y > 1) return { ok: false, error: 'bad_throw' };
      const elapsed = now - round.started;
      const landing = time + game.flightMs / 1000;
      if (elapsed > ROUND_MAX_MS || Math.abs(elapsed - time * 1000) > THROW_DRIFT_MS
        || landing > game.duration) return { ok: false, error: 'bad_throw' };
      if (round.gifts <= 0) return { ok: false, error: 'no_gifts' };
      if (round.lastThrow && now - round.lastThrow < game.cooldownMs) return { ok: false, error: 'rate_limited' };
      if (smokingAt(seed, time, game.duration, x, y, game.catchRadius)) return { ok: false, error: 'CHIMNEY_HOT' };
      const chimneyId = caughtBy(seed, landing, game.duration, x, y, game.catchRadius);
      const catches = round.catches + (chimneyId === null ? 0 : 1);
      next.game = { ...state.game, round: { ...round, gifts: round.gifts - 1, lastThrow: now, catches } };
      result.game = { hit: chimneyId !== null, chimneyId, catches, giftsLeft: round.gifts - 1, finished: false, newBest: false, bonus: 0 };
      break;
    }
    case 'roundFinish': {
      const { date, now, seed } = event;
      const round = state.game.round;
      if (!validDate(date) || !Number.isSafeInteger(now)) return { ok: false, error: 'bad_date' };
      if (!round || round.seed !== seed || round.date !== date) return { ok: false, error: 'no_round' };
      const elapsed = now - round.started;
      // Досрочно закончить можно, только когда подарков больше нет: счёт уже не изменится.
      if (elapsed > ROUND_MAX_MS || (elapsed < game.duration * 1000 && round.gifts > 0))
        return { ok: false, error: 'bad_round' };
      // При равном счёте лучший результат остаётся за тем, кто набрал его раньше.
      const catches = round.catches;
      const newBest = !state.game.best || catches > state.game.best.catches;
      const bonus = catches > 0 && state.game.bonusDate !== date ? boost : 0;
      result.ratingGained = catches + bonus;
      next.game = { ...state.game, best: newBest ? { catches, at: now } : state.game.best,
        bonusDate: bonus ? date : state.game.bonusDate, round: null };
      result.game = { hit: false, chimneyId: null, catches, giftsLeft: round.gifts, finished: true, newBest, bonus };
      break;
    }
    case 'referral':
    case 'invited': {
      if (!Number.isSafeInteger(event.now) || event.now <= 0) return { ok:false, error:'bad_date' };
      if (event.type === 'referral') {
        if (state.referrals >= content.referral.maxFriends) return { ok:false, error:'referral_limit' };
        next.referrals++;
        result.ratingGained = content.referral.inviter;
      } else {
        result.ratingGained = content.referral.invited;
      }
      break;
    }
    default:
      return { ok: false, error: 'unknown_event' };
  }

  // Нулевая попытка ставит игрока в таблицу, но не меняет время уже достигнутой суммы.
  const prior = state.game.total;
  if (result.ratingGained > 0 || (result.game?.finished && !prior)) {
    next.game.total = { catches: (prior?.catches ?? 0) + result.ratingGained, at: event.now };
  }
  return { ok: true, state: next, result };
}
