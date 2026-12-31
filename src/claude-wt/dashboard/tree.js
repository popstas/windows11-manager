/**
 * Дерево живых сессий для HTTP-дашборда: head -> coord -> дети, глубина любая.
 * Чистая функция, без I/O.
 *
 * Родитель — `headId` сессии (карта `heads` из дампа ccfzf). В дерево идут
 * только сессии с окном: закрытых на дашборде нет вовсе, а ребёнок закрытого
 * родителя становится корнем — иначе живая сессия пропала бы со страницы.
 */
import { ancestorsOf } from '../view-helpers.js';

/** Сессии, чья цепочка предков возвращается к ним самим. */
function cycleMembers(parentOf) {
  const inCycle = new Set();
  for (const id of parentOf.keys()) {
    const seen = new Set();
    let cur = parentOf.get(id);
    while (cur && !seen.has(cur)) {
      if (cur === id) {
        inCycle.add(id);
        break;
      }
      seen.add(cur);
      cur = parentOf.get(cur);
    }
  }
  return inCycle;
}

/**
 * `Node = { session, children: Node[] }`. Корни — живые сессии без живого
 * родителя. Порядок корней и детей — порядок входного списка.
 *
 * Петля в `headId` (a -> b -> a, сам себе родитель) дерево не вешает: каждая
 * сессия петли становится корнем, и каждая попадает на страницу ровно раз.
 */
function buildTree(sessions) {
  const live = (Array.isArray(sessions) ? sessions : []).filter((s) => s?.open === true);
  const byId = new Map(live.map((s) => [s.id, s]));
  const parentOf = new Map(live.map((s) => [s.id, byId.has(s.headId) ? s.headId : null]));
  for (const id of cycleMembers(parentOf)) parentOf.set(id, null);

  const nodes = new Map(live.map((s) => [s.id, { session: s, children: [] }]));
  const roots = [];
  for (const s of live) {
    const node = nodes.get(s.id);
    const parent = parentOf.get(s.id);
    if (parent) nodes.get(parent).children.push(node);
    else roots.push(node);
  }
  return roots;
}

/**
 * Дерево без узлов из `hidden` вместе со всеми их потомками. Предки берутся из
 * `heads` (id → id родителя), а не из дерева: сессии без окна в нём нет, и цепочка
 * `внук → закрытый coord → head` видна только по карте. Предок из `closed`
 * потомков не прячет (как `expandSnoozed`).
 */
function pruneTree(nodes, hidden, heads = {}, closed = new Set()) {
  const covers = (a) => hidden.has(a) && !closed.has(a);
  const under = ({ id, headId }) => hidden.has(id) || covers(headId)
    || [...ancestorsOf([headId], heads)].some(covers);
  return nodes
    .filter((n) => !under(n.session))
    .map((n) => ({ session: n.session, children: pruneTree(n.children, hidden, heads, closed) }));
}

/** Погашено всё поддерево: сам узел и все потомки на любой глубине. */
function wholeDimmed(node, dim) {
  return dim(node.session) && node.children.every((k) => wholeDimmed(k, dim));
}

/**
 * Погашенное — в конец (решение Стаса 06.12): на каждом уровне (корни, дети
 * одного родителя) узлы, у которых погашено всё поддерево, идут после
 * остальных; внутри обеих групп порядок прежний. Погашенный head с ярким
 * потомком на любой глубине остаётся на месте: иначе живая работа уехала бы
 * вниз вместе с ним (решение head). `dim(session)` — правило dimmed.js.
 * Новое дерево, входное не меняется.
 */
function dimmedLast(nodes, dim) {
  const sorted = (nodes ?? []).map((n) => ({ session: n.session, children: dimmedLast(n.children, dim) }));
  const bright = sorted.filter((n) => !wholeDimmed(n, dim));
  const dimmed = sorted.filter((n) => wholeDimmed(n, dim));
  return [...bright, ...dimmed];
}

export { buildTree, pruneTree, dimmedLast };
