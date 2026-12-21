/**
 * HTTP-дашборд агентов: живые сессии claude-wt -> дерево -> HTML.
 *
 * Сессии читаются на каждый запрос, без своего кэша: браузер приходит раз в
 * 10 с, а сборка списка — та же, что у доски (там 132–240 мс на nb). Ошибку
 * чтения страница показывает текстом и продолжает перечитываться: дамп на
 * сетевом диске чаще не читается разово, чем ломается насовсем.
 */
import os from 'node:os';
import { buildTree, pruneTree } from './tree.js';
import { dashboardHtml } from './render.js';
import { contextThresholds } from '../dock/slots.js';

function createDashboard({ winMan, log = () => {}, host = os.hostname(), now = () => new Date(), config,
  snoozedIds = () => new Set(),
}) {
  // Пороги цвета колец — те же ключи `streamdock`, что у доски (читаются при
  // старте службы, как весь блок); секции нет — умолчания.
  const thresholds = contextThresholds(config);
  return {
    html() {
      let roots = [];
      let error = '';
      let dashboard = {};
      let cacheRedMin;
      try {
        // На каждый запрос: конфиг перечитывается по mtime. Умолчание и
        // проверка — в mergeClaudeWtConfig (daemon-helpers.js).
        const claudeWt = winMan.getClaudeWtConfig?.();
        dashboard = claudeWt?.dashboard ?? {};
        cacheRedMin = claudeWt?.cacheRedMin;
      } catch (e) {
        log(`dashboard: конфиг claudeWt не прочитан — ${e.message}`, 'error');
      }
      try {
        const res = winMan.claudeWtSessions({ openOnly: true });
        if (!res?.ok) throw new Error(res?.reason || 'сессии недоступны');
        roots = pruneTree(buildTree(res.sessions), snoozedIds(), res.heads);
      } catch (e) {
        error = e.message;
        log(`dashboard: сессии не прочитаны — ${error}`, 'error');
      }
      const { staleHours, compactStaleMinutes } = dashboard;
      return dashboardHtml(roots, {
        now: now(), host, error, staleHours, compactStaleMinutes, cacheRedMin, ...thresholds,
      });
    },
  };
}

export { createDashboard };
