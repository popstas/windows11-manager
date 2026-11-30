/**
 * Самая долгая задержка цикла событий за отрезок времени.
 *
 * Не `monitorEventLoopDelay`: её гистограмма начинает счёт с первого
 * срабатывания своего таймера и поэтому не видит блокировку в самом начале
 * отрезка и после последнего срабатывания. Нажатие кнопки начинается именно с
 * синхронной проверки сессии.
 */
const LOOP_STEP_MS = 10;

function startLoopWatch({
  clock = () => performance.now(), setIntervalFn = setInterval, clearIntervalFn = clearInterval,
} = {}) {
  let last = clock();
  let max = 0;
  const late = () => Math.max(max, clock() - last - LOOP_STEP_MS);
  const timer = setIntervalFn(() => {
    max = late();
    last = clock();
  }, LOOP_STEP_MS);
  timer?.unref?.();
  return {
    maxMs: () => Math.round(late()),
    stop: () => clearIntervalFn(timer),
  };
}

export { startLoopWatch, LOOP_STEP_MS };
