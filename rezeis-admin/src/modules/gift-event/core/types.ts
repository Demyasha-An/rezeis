export type { Target } from './targets';

/** Цель прогресса и число дней продления подписки. */
export interface TapperRules {
  goal: number;
  days: number;
}

/** Игра «Подари подарок»: попытки, подарки и правила броска. */
export interface GameRules {
  attemptsPerDay: number;
  /** Длительность попытки в секундах. */
  duration: number;
  /** Сколько подарков даётся на попытку. */
  gifts: number;
  /** Минимальное время между бросками. */
  cooldownMs: number;
  /** Сколько летит подарок до приземления. */
  flightMs: number;
  /** Зона попадания вокруг трубы в долях ширины и высоты поля. */
  catchRadius: { x: number; y: number };
}

/** Реферальная программа: очки рейтинга за приглашение и условия зачёта. */
export interface ReferralRules {
  inviter: number;
  invited: number;
  /** Сколько нажатий должен сделать друг, чтобы приглашение засчиталось. */
  minTaps: number;
  maxFriends: number;
}

export type Benefit =
  | { type: 'subscription'; months: number }
  | { type: 'days'; value: number }
  | { type: 'discount'; percent: number };

/** Приз за места в рейтинге; выдаётся после розыгрыша. */
export interface Prize {
  id: string;
  /** Диапазон мест включительно. */
  places: [number, number];
  /** Сколько кодов нужно в пуле: равно числу мест. */
  count: number;
  title: string;
  description: string;
  icon: string;
  benefit: Benefit;
}

export interface Content {
  version: number;
  title: string;
  tapper: TapperRules;
  game: GameRules;
  referral: ReferralRules;
  prizes: Prize[];
}

export interface TapperState {
  /** Дата МСК последнего нажатия. */
  date: string | null;
  /** Прогресс с учётом ускорения; незавершённый цикл переносится. */
  count: number;
  realTaps: number;
  todayTaps: number;
  lastTap: number;
  /** Дата, за которую дневная цель уже выполнена. */
  doneDate: string | null;
}

export interface Best {
  catches: number;
  /** Время сервера, когда попытка закончилась: при равном счёте выше тот, кто раньше. */
  at: number;
}

export interface Round {
  seed: number;
  started: number;
  date: string;
  gifts: number;
  lastThrow: number;
  /** Сколько подарков уже попало в дымоходы. */
  catches: number;
}

export interface GameProgress {
  date: string | null;
  /** Сколько попыток начато за эту дату. */
  attempts: number;
  best: Best | null;
  total: Best | null;
  bonusDate: string | null;
  round: Round | null;
}

export interface GameState {
  contentVersion: number;
  streak: { date: string | null; days: number };
  tapper: TapperState;
  game: GameProgress;
  /** Баллы, начисленные по реестру игры. */
  points: number;
  referrals: number;
}

export type GameEvent =
  | { type: 'tap'; date: string; now: number }
  | { type: 'roundStart'; date: string; now: number; seed: number }
  /** Бросок подарка в точку (x, y) на секунде time от начала попытки. */
  | { type: 'throw'; date: string; now: number; seed: number; time: number; x: number; y: number }
  | { type: 'roundFinish'; date: string; now: number; seed: number }
  /** Только сервер: подтверждение приглашения и очки рейтинга для каждой стороны. */
  | { type: 'referral'; now: number }
  | { type: 'invited'; now: number };

export interface GameResult {
  /** Бросок: попал ли подарок в дымоход. */
  hit: boolean;
  chimneyId: number | null;
  catches: number;
  giftsLeft: number;
  /** Попытка закончена этим событием. */
  finished: boolean;
  newBest: boolean;
  bonus: number;
}

export interface EventResult {
  pointsGained: number;
  ratingGained: number;
  daysGained: number;
  /** Дневная цель тапалки достигнута этим нажатием. */
  tapperDone: boolean;
  game: GameResult | null;
}

export type ApplyResult =
  | { ok: true; state: GameState; result: EventResult }
  | { ok: false; error: string };
