/**
 * Дерево живых сессий для HTTP-дашборда: head -> coord -> дети, глубина любая.
 * Чистая функция, без I/O.
 *
 * Родитель — `headId` сессии (карта `heads` из дампа ccfzf). В дерево идут
 * только сессии с окном: закрытых на дашборде нет вовсе, а ребёнок закрытого
 * родителя становится корнем — иначе живая сессия пропала бы со страницы.
 */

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

export { buildTree };
