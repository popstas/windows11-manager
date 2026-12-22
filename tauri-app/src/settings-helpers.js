/**
 * Чистая логика окна настроек трея: поиск по полям и автосохранение.
 *
 * Без `window` и `document` на верхнем уровне намеренно: модуль гоняет vitest
 * в node (`src/commands/settings-helpers.test.js`), а DOM ему подсовывают
 * поддельный.
 */

/** Запрос — подстрока хотя бы одной части, без учёта регистра; пустой совпадает со всем. */
export function matchesQuery(parts, query) {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return true;
  return parts.some((part) => String(part ?? '').toLowerCase().includes(q));
}

/** Строки без пробелов по краям, без пустых: лишний перевод строки правкой не считается. */
export function normalizeLines(text) {
  return String(text ?? '').split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
}

export function sameJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Что искать у поля: подпись, подсказки, ключ конфига и id его элементов. */
function fieldParts(field) {
  const parts = [];
  for (const node of field.querySelectorAll('label, small')) parts.push(node.textContent);
  for (const control of field.querySelectorAll('input, select, textarea')) {
    parts.push(control.dataset?.cfg ?? '', control.id ?? '');
  }
  return parts;
}

/**
 * Поиск по полям всех вкладок разом. Прячет только своим классом
 * `search-miss` и атрибут `hidden` не трогает: его ставит `placement-help.js`,
 * и после очистки поиска подсказки должны остаться такими, какими были.
 *
 * Непустой запрос: у `root` класс `searching` (CSS показывает все секции
 * сразу), поле без совпадения прячется, группа (`.group`) и заметки
 * (`.tab-note`) — если до следующей группы нет совпавшего поля, секция — если
 * в ней нет ни одного, кнопка её вкладки получает `no-hits`. Пустой запрос
 * снимает всё это, и видимость снова решает класс `active`. Вкладка Log в
 * поиске не участвует.
 */
export function applySearch(root, query) {
  const searching = Boolean(String(query ?? '').trim());
  root.classList.toggle('searching', searching);
  const hits = {};
  for (const section of root.querySelectorAll('section[data-tab]')) {
    const tab = section.dataset.tab;
    if (tab === 'log') continue;
    let count = 0;
    let segment = { hit: false, heads: [] };
    const segments = [segment];
    for (const child of section.children) {
      if (child.classList.contains('group')) {
        segment = { hit: false, heads: [child] };
        segments.push(segment);
      } else if (child.classList.contains('tab-note')) {
        segment.heads.push(child);
      } else if (child.classList.contains('field')) {
        const hit = !searching || matchesQuery(fieldParts(child), query);
        child.classList.toggle('search-miss', !hit);
        if (hit) {
          count += 1;
          segment.hit = true;
        }
      }
    }
    for (const s of segments) {
      for (const head of s.heads) head.classList.toggle('search-miss', searching && !s.hit);
    }
    section.classList.toggle('search-miss', searching && count === 0);
    hits[tab] = count;
  }
  for (const button of root.querySelectorAll('.tab[data-tab]')) {
    button.classList.toggle('no-hits', searching && hits[button.dataset.tab] === 0);
  }
  return { hits };
}

/**
 * Автосохранялка: `schedule()` перезапускает таймер на `delayMs`, по таймеру
 * зовётся `save`. Сохранения идут строго по одному: правка во время идущего
 * `save` даёт ровно один следующий вызов после него, и тот берёт свежие
 * значения (их собирает сам `save`). `flush()` отменяет таймер, пишет
 * отложенное сразу и резолвится, когда записано всё.
 *
 * Отказ `save` уходит в `onError` и автосохранение не выключает: иначе одна
 * отвергнутая node-ом строка молча остановила бы запись до закрытия окна.
 */
export function createAutosaver({
  delayMs,
  save,
  onError = () => {},
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
}) {
  let timer = null;
  let queued = false;
  let running = null;

  async function drain() {
    try {
      while (queued) {
        queued = false;
        try {
          await save();
        } catch (e) {
          onError(e);
        }
      }
    } finally {
      running = null;
    }
  }

  function kick() {
    queued = true;
    // Через микрозадачу, а не прямым вызовом: drain обнуляет running в своём
    // finally, и синхронно закончившийся проход не должен успеть сделать это
    // раньше, чем running присвоен.
    if (!running) running = Promise.resolve().then(drain);
  }

  function cancelTimer() {
    if (timer === null) return false;
    clearTimer(timer);
    timer = null;
    return true;
  }

  return {
    schedule() {
      cancelTimer();
      timer = setTimer(() => {
        timer = null;
        kick();
      }, delayMs);
    },
    async flush() {
      if (cancelTimer()) kick();
      while (running) await running;
    },
    pending() {
      return timer !== null || queued || running !== null;
    },
  };
}

/**
 * Какие хранилища писать: изменившиеся, по порядку `settings` (tray store),
 * `tileZones`, `defaultZones`, `headZones`, `claudeConfig` (YAML). Изменившееся, но не
 * загрузившееся при открытии окна хранилище не пишется никогда — пустое поле
 * стёрло бы в нём то, что там есть, — и возвращается в `blocked`, чтобы окно
 * сказало об этом. Зоны сравниваются по `normalizeLines`: лишний перевод
 * строки правкой не считается.
 */
export function buildSaveJobs(state) {
  const stores = [
    ['settings', !sameJson(state.settings, state.settingsSaved), state.settingsLoadFailed],
    ['tileZones', normalizeLines(state.tileZones) !== normalizeLines(state.tileZonesSaved), state.tileZonesLoadFailed],
    ['defaultZones', normalizeLines(state.defaultZones) !== normalizeLines(state.defaultZonesSaved), state.defaultZonesLoadFailed],
    ['headZones', normalizeLines(state.headZones) !== normalizeLines(state.headZonesSaved), state.headZonesLoadFailed],
    ['claudeConfig', Object.keys(state.claudePatch ?? {}).length > 0, state.claudeConfigLoadFailed],
  ];
  const jobs = [];
  const blocked = [];
  for (const [name, changed, loadFailed] of stores) {
    if (!changed) continue;
    (loadFailed ? blocked : jobs).push(name);
  }
  return { jobs, blocked };
}
