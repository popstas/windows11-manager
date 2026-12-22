/**
 * Id дочерних сессий head. Один экземпляр на службу (src/mqtt/service.js):
 * доска StreamDock детей не показывает, а в тихих режимах звонка конец хода
 * ребёнка не горит ни на кнопках панели задач, ни на доске, ни в Home
 * Assistant (`quietChildSession`).
 *
 * Правило то же, что у звонка детей (`childSessionIds`): каталог `children` на
 * стороне ssh (session-spawn и head adopt) и свежие записи местного реестра —
 * новый ребёнок виден до того, как его запись доедет по SMB.
 *
 * Ребёнок, чей родитель не жив (`claudeWtOrphanChildIds`), здесь не ребёнок:
 * он горит и виден как обычная сессия. Запись в `children` остаётся.
 *
 * Каталог сетевой, в нём сотни файлов, а снимок слотов строится раз в 3 с,
 * поэтому список берётся не чаще раза в CHILD_IDS_REFRESH_MS. В службе это
 * запрос к памяти, а сам каталог фон читает раз в 5 с (`net-reads.js`), так что
 * запись может дойти до доски и панели ещё на столько позже. Реестр местный и маленький,
 * он читается каждый раз.
 *
 * Сбой чтения не мешает строить слоты и вид кнопок: вместо каталога остаётся последний
 * прочитанный список, вместо реестра — пусто. Каждая ошибка — в лог один раз.
 *
 * Каталог читается здесь, а не через `claudeWtHeadIds`: тот на любой сбой молча
 * отдаёт пустой список, и дети вышли бы на доску, а их кнопки мигали бы. ENOENT — тоже сбой: так может
 * выглядеть отвалившийся сетевой диск.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { childSessionIds, childrenDirFor, bellMutesChildren } from './bell-children-helpers.js';
import { readChildren } from './child-registry.js';
import { listDir } from './net-reads.js';

const CHILD_IDS_REFRESH_MS = 15_000;

function createChildIds({
  winMan, log, readDir = listDir, readRegistry = readChildren, now = Date.now,
}) {
  let dirIds = new Set();
  let codexIds = new Set();
  let orphanIds = new Set();
  let readAt = -Infinity;
  const reported = new Set();

  function attempt(read, fallback) {
    try {
      return read();
    } catch (e) {
      if (!reported.has(e.message)) log(`children: список детей не прочитан — ${e.message}`, 'warn');
      reported.add(e.message);
      return fallback;
    }
  }

  // Codex-дети — из дампа (строки `vendor: "codex"` с `headId`): их файлы в
  // каталоге названы spawn-id, а окно codex привязано к agentId. Читаются
  // вместе с каталогом и с тем же правилом сбоя: остаётся прежний список.
  function readCodexIds() {
    return typeof winMan.claudeWtCodexChildIds === 'function' ? winMan.claudeWtCodexChildIds() : new Set();
  }

  function readOrphanIds() {
    return typeof winMan.claudeWtOrphanChildIds === 'function' ? winMan.claudeWtOrphanChildIds() : new Set();
  }

  function readDirIds() {
    const dir = childrenDirFor(winMan.getClaudeWtConfig());
    if (!dir) return new Set();
    return new Set(readDir(dir)
      .filter(name => name.endsWith('.json') && !name.startsWith('.'))
      .map(name => name.slice(0, -'.json'.length)));
  }

  return function childIds() {
    const t = now();
    if (t - readAt >= CHILD_IDS_REFRESH_MS) {
      // Отметка ставится и за неудачу, как у снимка слотов.
      readAt = t;
      dirIds = attempt(readDirIds, dirIds);
      codexIds = attempt(readCodexIds, codexIds);
      orphanIds = attempt(readOrphanIds, orphanIds);
    }
    return childSessionIds([...dirIds, ...codexIds], attempt(readRegistry, []), t, orphanIds);
  };
}

/**
 * Тихий ли сейчас режим звонка для детей (`off` или `no children`): два
 * локальных `existsSync` флагов в профиле, ставит их кнопка ccfzf-picker.
 * Общий источник для доски и экспорта в Home Assistant; у кнопок панели задач
 * то же самое по умолчанию в src/mqtt/taskbar.js.
 */
function childrenMutedNow(home = os.homedir()) {
  return bellMutesChildren(name => fs.existsSync(path.join(home, name)));
}

export { createChildIds, childrenMutedNow, CHILD_IDS_REFRESH_MS };
