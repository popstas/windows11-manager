// src/claude-wt/dock/press-queue.js
/**
 * Очередь нажатий клавиш ответов: принимает нажатие сразу, печатает по одному и
 * хранит результаты, чтобы их можно было запросить отдельно от самого нажатия.
 *
 * О терминалах очередь ничего не знает: печатает переданный `run`, а она
 * только выстраивает порядок и помнит итог каждого нажатия.
 *
 * - первое нажатие запускается через `defer`, а не сразу из `add`: ответ на
 *   запрос должен уйти раньше, чем начнётся долгая синхронная проверка;
 * - нажатие уходит из очереди до выдачи своего результата, поэтому `add` из
 *   обработчика результата видит пустую очередь и запускает печать заново;
 * - первый же отказ очищает очередь целиком: следующие нажатия были приняты
 *   в расчёте на то, что прежние дойдут, и печатать их нельзя.
 */

const UNCLEAR = Object.freeze({
  result: 'unclear',
  reason: 'печать сорвалась: посмотрите на поле ввода',
});

/**
 * @param {object} deps
 * @param {(target: object) => Promise<{ result: string, reason?: string }>} deps.run
 *   печать одного нажатия; бросившая функция считается неясной отправкой
 * @param {() => void} deps.onFail вызывается синхронно после очистки очереди и до выдачи результатов
 * @param {(fn: () => void) => void} [deps.defer] чем отложить запуск (тестам подменяется)
 * @param {number} [deps.keep] сколько законченных результатов помнить
 */
export function createPressQueue({ run, onFail, defer = setImmediate, keep = 20 }) {
  // Голова — нажатие, которое печатается сейчас; пока печать идёт, оно здесь же.
  const queue = [];
  // Незаконченные в `results` лежат всегда, забываются только законченные.
  const results = new Map();
  const finished = [];
  let busy = false;

  function finish(entry, outcome) {
    entry.resolve(outcome);
    finished.push(entry.version);
    while (finished.length > keep) results.delete(finished.shift());
  }

  async function pump() {
    // Между проверкой пустоты и `busy = false` нет `await`: нажатие, пришедшее
    // из обработчика результата, не может попасть в щель и остаться без запуска.
    while (queue.length > 0) {
      const entry = queue[0];
      let outcome;
      try {
        outcome = await run(entry.target);
      } catch {
        // Текст исключения наружу не идёт: в результат попадают только готовые фразы.
        outcome = UNCLEAR;
      }
      outcome ??= UNCLEAR;

      if (outcome.result === 'sent') {
        queue.shift();
        finish(entry, outcome);
      } else {
        const dropped = queue.splice(0).slice(1);
        try {
          onFail();
        } catch {
          // Намеренно гасим: ошибку откатывающего кода некому поймать, а
          // необработанный отказ промиса уронил бы службу. Результаты нажатий
          // выдать нужно в любом случае. Ошибки чтения пишет в лог сам
          // `frame()`, любое другое исключение гасится и в лог не попадает.
        }
        finish(entry, outcome);
        for (const next of dropped) finish(next, { result: 'dropped' });
      }
    }
    busy = false;
  }

  return {
    /** Принимает нажатие. `version` у каждого нажатия своя. */
    add(version, target) {
      const entry = { version, target };
      const promise = new Promise((resolve) => { entry.resolve = resolve; });
      results.set(version, promise);
      queue.push(entry);
      if (!busy) {
        busy = true;
        defer(() => { pump(); });
      }
    },

    /** Последнее нажатие в очереди, считая то, что печатается сейчас. */
    last() {
      return queue.length > 0 ? queue[queue.length - 1].target : null;
    },

    /** Результат нажатия или `null`, если очередь такого не помнит. */
    result(version) {
      return results.get(version) ?? null;
    },
  };
}
