import { describe, it, expect } from 'vitest';
import { groupByDesktop, parseArrangePayload, pickFocusTarget, splitCounts, stackInCell, tileByZones, columns, tileGrid, cascade, arrange, toWindowSpace } from './claude-layout-helpers.js';

describe('parseArrangePayload', () => {
  it('zone — id и зона из объекта и из json-строки', () => {
    const want = { mode: 'zone', ids: [], id: 's1', zone: { monitor: 3, position: 1 } };
    expect(parseArrangePayload({ mode: 'zone', id: ' s1 ', zone: { monitor: 3, position: 1 } })).toEqual(want);
    expect(parseArrangePayload('{"mode":"zone","id":"s1","zone":{"monitor":3,"position":1}}')).toEqual(want);
  });

  it('zone без id или с кривой зоной — разобрано, но с null: причину назовёт перенос', () => {
    expect(parseArrangePayload('zone')).toEqual({ mode: 'zone', ids: [], id: null, zone: null });
    for (const zone of [{ monitor: '3', position: 1 }, { monitor: 0, position: 1 }, { monitor: 1.5, position: 2 }, [3, 1], null]) {
      expect(parseArrangePayload({ mode: 'zone', id: 's1', zone }).zone).toBeNull();
    }
  });

  it('разбирает объект с режимом и списком', () => {
    expect(parseArrangePayload({ mode: 'tile', ids: ['a', 'b'] }))
      .toEqual({ mode: 'tile', ids: ['a', 'b'] });
  });

  it('разбирает строку JSON с объектом', () => {
    expect(parseArrangePayload('{"mode":"cascade","ids":["a"]}'))
      .toEqual({ mode: 'cascade', ids: ['a'] });
  });

  it('разбирает json-строку с одним именем раскладки', () => {
    expect(parseArrangePayload('"tile"')).toEqual({ mode: 'tile', ids: [] });
  });

  // Так шлёт панель openHASP: у неё в теле топика голое слово.
  it('разбирает сырую строку', () => {
    expect(parseArrangePayload('cascade')).toEqual({ mode: 'cascade', ids: [] });
  });

  it('не придирается к регистру и пробелам', () => {
    expect(parseArrangePayload('  TILE  ')).toEqual({ mode: 'tile', ids: [] });
  });

  it('отсутствующий ids — это пустой список, а не отказ', () => {
    expect(parseArrangePayload({ mode: 'tile' })).toEqual({ mode: 'tile', ids: [] });
  });

  it('выбрасывает из ids не-строки и пустые строки', () => {
    expect(parseArrangePayload({ mode: 'tile', ids: ['a', '', '  b  ', 7, null] }))
      .toEqual({ mode: 'tile', ids: ['a', 'b'] });
  });

  it('ids не массив — пустой список', () => {
    expect(parseArrangePayload({ mode: 'tile', ids: 'a' })).toEqual({ mode: 'tile', ids: [] });
  });

  it('незнакомая раскладка — null', () => {
    expect(parseArrangePayload({ mode: 'mosaic' })).toBeNull();
  });

  it('пустое тело — null', () => {
    expect(parseArrangePayload('')).toBeNull();
    expect(parseArrangePayload(null)).toBeNull();
    expect(parseArrangePayload({})).toBeNull();
  });

  it('число в теле — null, а не раскладка', () => {
    expect(parseArrangePayload('5')).toBeNull();
  });
});

describe('splitCounts', () => {
  it('окон меньше, чем ячеек — по одному в первые', () => {
    expect(splitCounts(1, 4)).toEqual([1, 0, 0, 0]);
    expect(splitCounts(3, 4)).toEqual([1, 1, 1, 0]);
  });

  it('поровну', () => {
    expect(splitCounts(4, 4)).toEqual([1, 1, 1, 1]);
  });

  // Добор с конца: первое окно списка — самое верхнее в пикере, и ячейка ему
  // достаётся целиком.
  it('лишние окна достаются последним ячейкам', () => {
    expect(splitCounts(6, 4)).toEqual([1, 1, 2, 2]);
    expect(splitCounts(9, 4)).toEqual([2, 2, 2, 3]);
  });
});

describe('stackInCell', () => {
  const CELL = { x: 100, y: 0, width: 500, height: 1000 };

  it('одно окно занимает ячейку целиком', () => {
    expect(stackInCell(CELL, 1)).toEqual([{ x: 100, y: 0, width: 500, height: 1000 }]);
  });

  it('двое делят высоту пополам', () => {
    expect(stackInCell(CELL, 2)).toEqual([
      { x: 100, y: 0, width: 500, height: 500 },
      { x: 100, y: 500, width: 500, height: 500 },
    ]);
  });

  // Без остатка между нижним окном и краем ячейки оставалась бы щель.
  it('нижнему достаётся остаток от деления', () => {
    const out = stackInCell(CELL, 3);
    expect(out.map((b) => b.height)).toEqual([333, 333, 334]);
    expect(out[2].y + out[2].height).toBe(1000);
  });

  // Невидимая нижняя рамка окна (8 px на nb): встык по рамкам между окнами
  // стопки оставались полосы обоев по 8 px. Окно, кроме нижнего, заходит
  // рамкой на соседа снизу, видимые части встают вплотную.
  it('overlap: видимые части встык, низ последнего — низ ячейки', () => {
    const out = stackInCell(CELL, 3, 8);
    for (let i = 1; i < out.length; i += 1) {
      expect(out[i - 1].y + out[i - 1].height - 8).toBe(out[i].y);
    }
    expect(out[2].y + out[2].height).toBe(1000);
    expect(out.map((b) => b.height)).toEqual([338, 338, 340]);
  });

  it('overlap не трогает одно окно на всю ячейку', () => {
    expect(stackInCell(CELL, 1, 8)).toEqual([CELL]);
  });
});

describe('tileByZones', () => {
  const ZONES = [
    { x: 0, y: 0, width: 500, height: 1000 },
    { x: 500, y: 0, width: 500, height: 1000 },
    { x: 1000, y: 0, width: 500, height: 1000 },
    { x: 1500, y: 0, width: 500, height: 1000 },
  ];

  it('одно окно встаёт в первую зону целиком', () => {
    expect(tileByZones(ZONES, 1)).toEqual([{ x: 0, y: 0, width: 500, height: 1000 }]);
  });

  it('по окну на зону', () => {
    expect(tileByZones(ZONES, 4).map((b) => b.x)).toEqual([0, 500, 1000, 1500]);
  });

  it('шесть окон на четыре зоны: две последние делятся пополам', () => {
    expect(tileByZones(ZONES, 6)).toEqual([
      { x: 0, y: 0, width: 500, height: 1000 },
      { x: 500, y: 0, width: 500, height: 1000 },
      { x: 1000, y: 0, width: 500, height: 500 },
      { x: 1000, y: 500, width: 500, height: 500 },
      { x: 1500, y: 0, width: 500, height: 500 },
      { x: 1500, y: 500, width: 500, height: 500 },
    ]);
  });

  // Невидимая нижняя рамка окна: без overlap между половинами зоны оставалась
  // полоса обоев шириной в рамку (тот же дефект, что у стопки детей head).
  it('overlap зоны: половины встают видимыми частями встык', () => {
    const out = tileByZones(ZONES, 6, [8, 8, 8, 0]);
    expect(out.slice(2, 4)).toEqual([
      { x: 1000, y: 0, width: 500, height: 504 },
      { x: 1000, y: 496, width: 500, height: 504 },
    ]);
    expect(out.slice(4)).toEqual([
      { x: 1500, y: 0, width: 500, height: 500 },
      { x: 1500, y: 500, width: 500, height: 500 },
    ]);
  });

  it('ноль окон и ноль зон — пусто', () => {
    expect(tileByZones(ZONES, 0)).toEqual([]);
    expect(tileByZones([], 3)).toEqual([]);
  });
});

describe('columns', () => {
  // 80 колонок × 10 px + 32 = 832 наименьшая, 120 × 10 + 32 = 1232 наибольшая.
  it('три — идеал на широком экране', () => {
    expect(columns(3440)).toBe(3);
  });

  it('узкий экран режет до двух: терминал не должен стать уже 80 знаков', () => {
    expect(columns(1920)).toBe(2);
  });

  it('на 4K колонок четыре: три дали бы шире 120 знаков', () => {
    expect(columns(3840)).toBe(4);
  });

  it('совсем узкий экран — одна колонка, не ноль', () => {
    expect(columns(800)).toBe(1);
  });
});

describe('tileGrid', () => {
  const WORK = { x: 0, y: 0, width: 1920, height: 1040 };

  // Растянутое на весь экран окно было бы вдвое шире тех 120 знаков, ради
  // которых колонки и считаются.
  it('единственное окно занимает колонку, а не экран', () => {
    expect(tileGrid(WORK, 1)).toEqual([{ x: 0, y: 0, width: 960, height: 1040 }]);
  });

  // Ровно тот случай из README мака: «три окна на узком экране встают как одно
  // во всю высоту слева и два по половине справа».
  it('три окна на двухколоночном экране: слева одно, справа два', () => {
    expect(tileGrid(WORK, 3)).toEqual([
      { x: 0, y: 0, width: 960, height: 1040 },
      { x: 960, y: 0, width: 960, height: 520 },
      { x: 960, y: 520, width: 960, height: 520 },
    ]);
  });

  it('на широком экране три колонки', () => {
    const out = tileGrid({ x: 0, y: 0, width: 3440, height: 1400 }, 3);
    expect(out.map((b) => b.x)).toEqual([0, 1146, 2292]);
    expect(out.every((b) => b.width === 1146)).toBe(true);
  });

  it('нулевая рабочая область — пусто', () => {
    expect(tileGrid({ x: 0, y: 0, width: 0, height: 0 }, 3)).toEqual([]);
  });
});

describe('cascade', () => {
  const WORK = { x: 0, y: 0, width: 1920, height: 1040 };

  // Двум окнам ступенька нужна одна, и отдавать им столько же места, сколько
  // десяти, значит впустую резать высоту.
  it('двум окнам — одна ступенька', () => {
    expect(cascade(WORK, 2)).toEqual([
      { x: 0, y: 0, width: 960, height: 990 },
      { x: 50, y: 50, width: 960, height: 990 },
    ]);
  });

  it('переполненная стопка начинается заново от левого верхнего угла', () => {
    const out = cascade(WORK, 12);
    expect(out[0]).toEqual({ x: 0, y: 0, width: 960, height: 540 });
    expect(out[10]).toEqual({ x: 500, y: 500, width: 960, height: 540 });
    expect(out[11]).toEqual({ x: 0, y: 0, width: 960, height: 540 });
  });

  it('окно не уезжает за края рабочей области', () => {
    for (const b of cascade(WORK, 12)) {
      expect(b.x + b.width).toBeLessThanOrEqual(WORK.width);
      expect(b.y + b.height).toBeLessThanOrEqual(WORK.height);
    }
  });
});

describe('toWindowSpace', () => {
  // Числа с живой машины popstas-pc: монитор MSI, getScaleFactor() === 1.25,
  // Monitor.getWorkArea() отдаёт 2893x1728, а окна на нём живут в 2314x1382.
  it('делит рабочую область на масштаб монитора', () => {
    expect(toWindowSpace({ x: 0, y: 0, width: 2893, height: 1728 }, 1.25))
      .toEqual({ x: 0, y: 0, width: 2314, height: 1382 });
  });

  it('масштаб 1 — прямоугольник без изменений', () => {
    const rect = { x: 10, y: 20, width: 1920, height: 1080 };
    expect(toWindowSpace(rect, 1)).toBe(rect);
  });

  it('ненулевой origin делится вместе с размером', () => {
    expect(toWindowSpace({ x: 3840, y: 0, width: 1920, height: 1080 }, 1.25))
      .toEqual({ x: 3072, y: 0, width: 1536, height: 864 });
  });

  it('пустой прямоугольник или масштаб — вернуть как есть', () => {
    expect(toWindowSpace(null, 1.25)).toBeNull();
    expect(toWindowSpace({ x: 0, y: 0, width: 100, height: 100 }, 0)).toEqual({ x: 0, y: 0, width: 100, height: 100 });
  });
});

describe('arrange', () => {
  const WORK = { x: 0, y: 0, width: 1920, height: 1040 };
  // Зона нарочно не совпадает ни с колонкой сетки, ни с каскадом: одно окно в
  // обоих дало бы { 0, 0, 960, 1040 }, и перепутанную ветку было бы не видно.
  const ZONES = [{ x: 100, y: 0, width: 700, height: 1040 }];

  it('плитка идёт по зонам, когда они есть', () => {
    expect(arrange({ mode: 'tile', zones: ZONES, work: WORK, n: 1 }))
      .toEqual([{ x: 100, y: 0, width: 700, height: 1040 }]);
  });

  it('плитка по зонам передаёт overlap зоны', () => {
    const out = arrange({ mode: 'tile', zones: ZONES, overlaps: [8], work: WORK, n: 2 });
    expect(out[0].y + out[0].height - 8).toBe(out[1].y);
    expect(out[1].y + out[1].height).toBe(1040);
  });

  it('без зон плитка считается своей сеткой', () => {
    expect(arrange({ mode: 'tile', zones: [], work: WORK, n: 1 }))
      .toEqual([{ x: 0, y: 0, width: 960, height: 1040 }]);
  });

  // Каскад считает от рабочей области, а не от зон, — даже когда зоны заданы.
  it('каскад зон не касается', () => {
    expect(arrange({ mode: 'cascade', zones: ZONES, work: WORK, n: 1 }))
      .toEqual([{ x: 0, y: 0, width: 960, height: 1040 }]);
  });

  it('ноль окон или нет рабочей области — пусто', () => {
    expect(arrange({ mode: 'tile', zones: [], work: WORK, n: 0 })).toEqual([]);
    expect(arrange({ mode: 'cascade', zones: [], work: null, n: 3 })).toEqual([]);
  });
});

describe('pickFocusTarget', () => {
  it('бывшее переднее окно, если оно раскладывается', () => {
    expect(pickFocusTarget([11, 22, 33], 22)).toBe(22);
  });

  it('переднее окно со стороны в счёт не идёт — фокус первому', () => {
    expect(pickFocusTarget([11, 22, 33], 99)).toBe(11);
  });

  it('переднего окна нет — фокус первому', () => {
    expect(pickFocusTarget([11, 22], 0)).toBe(11);
  });

  it('окон нет — фокусировать нечего', () => {
    expect(pickFocusTarget([], 22)).toBeNull();
    expect(pickFocusTarget()).toBeNull();
  });
});

describe('groupByDesktop', () => {
  const items = (...list) => list.map(([id, desktop]) => ({ id, desktop }));

  it('один стол — одна группа, и она текущая', () => {
    expect(groupByDesktop(items(['a', 2], ['b', 2]), 2)).toEqual([
      { desktop: 2, isCurrent: true, items: items(['a', 2], ['b', 2]) },
    ]);
  });

  it('текущий стол идёт первым, остальные по возрастанию', () => {
    const list = items(['a', 1], ['b', 3], ['c', 2], ['d', 3]);
    expect(groupByDesktop(list, 3).map(g => g.desktop)).toEqual([3, 1, 2]);
  });

  it('порядок окон внутри группы сохраняется', () => {
    const list = items(['a', 1], ['b', 2], ['c', 1]);
    expect(groupByDesktop(list, 1)[0].items.map(i => i.id)).toEqual(['a', 'c']);
  });

  // Стол сессии берётся из слота claude-wt, а он бывает пуст: claudeWt.desktop
  // выключён либо слот записан до того, как демон научился спрашивать номер.
  // Считать такое окно «на чужом столе» значило бы не поднимать его вовсе.
  it('окно без стола попадает в текущую группу', () => {
    const list = items(['a', null], ['b', 2]);
    const groups = groupByDesktop(list, 2);
    expect(groups).toHaveLength(1);
    expect(groups[0].items.map(i => i.id)).toEqual(['a', 'b']);
  });

  it('все окна без стола — одна текущая группа', () => {
    const groups = groupByDesktop(items(['a', null], ['b', null]), null);
    expect(groups).toHaveLength(1);
    expect(groups[0].isCurrent).toBe(true);
  });

  // Текущий стол неизвестен: активное окно не сессия и VirtualDesktop11.exe
  // промолчал. Первое окно в порядке раскладки — лучшая догадка: пикер ставит
  // первой ту сессию, ради которой раскладку и просят.
  it('без текущего стола текущим считается стол первого окна', () => {
    const groups = groupByDesktop(items(['a', 2], ['b', 1]), null);
    expect(groups.map(g => g.desktop)).toEqual([2, 1]);
    expect(groups[0].isCurrent).toBe(true);
    expect(groups[1].isCurrent).toBe(false);
  });

  it('пустой список — пустой результат', () => {
    expect(groupByDesktop([], 1)).toEqual([]);
  });
});

// Раскладка группы «head + дети» (окна head и детей по зонам FancyZones).
// Контракт с пикером: группы — массивы id, первый — head.
describe('parseArrangePayload — group', () => {
  it('объект с группами и выбранной сессией', () => {
    expect(parseArrangePayload({ mode: 'group', groups: [['h', 'c1', 'c2']], selected: 'c1' }))
      .toEqual({ mode: 'group', ids: [], groups: [['h', 'c1', 'c2']], selected: 'c1' });
  });

  it('json-строка', () => {
    expect(parseArrangePayload('{"mode":"group","groups":[["h","c"]],"selected":null}'))
      .toEqual({ mode: 'group', ids: [], groups: [['h', 'c']], selected: null });
  });

  it('голое слово group — пустые группы, отказ решает раскладка', () => {
    expect(parseArrangePayload('group')).toEqual({ mode: 'group', ids: [], groups: [], selected: null });
  });

  it('группа из одного id и мусор выбрасываются', () => {
    expect(parseArrangePayload({ mode: 'group', groups: [['h'], 'x', [' h2 ', 'c', 7, '']], selected: 5 }))
      .toEqual({ mode: 'group', ids: [], groups: [['h2', 'c']], selected: null });
  });

  it('tile и cascade разбираются по-прежнему, незнакомое слово — null', () => {
    expect(parseArrangePayload({ mode: 'tile', ids: ['a'] })).toEqual({ mode: 'tile', ids: ['a'] });
    expect(parseArrangePayload('yolo')).toBeNull();
  });
});
