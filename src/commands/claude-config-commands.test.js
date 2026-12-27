import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { parse } from 'yaml';

let file;
let config = {};
vi.mock('../config.js', () => ({ getConfig: () => config, resolveConfigPath: () => file }));

const {
  readClaudeConfig, writeClaudeConfig, patchProjectIcons, setProjectType, parseProjectTypeRequest,
} = await import('./claude-config-commands.js');
const { normalizeProjects } = await import('../claude-wt/project-helpers.js');
const { buildWindowsFile } = await import('../claude-wt/windows-file-helpers.js');

const YAML = `claudeWt:
  enabled: true
  # как ставить детей head
  childPlacement: stack
`;

describe('writeClaudeConfig — claudeWt.childPlacement', () => {
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-config-'));
    file = path.join(dir, 'windows11-manager.config.yaml');
    fs.writeFileSync(file, YAML);
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('free меняет одно значение, комментарий и прочее на месте', () => {
    expect(writeClaudeConfig({ 'claudeWt.childPlacement': 'free' })).toEqual(['claudeWt.childPlacement']);
    expect(fs.readFileSync(file, 'utf8')).toBe(YAML.replace('childPlacement: stack', 'childPlacement: free'));
  });

  it('чужое значение — отказ, файл не тронут', () => {
    expect(() => writeClaudeConfig({ 'claudeWt.childPlacement': 'mosaic' })).toThrow(/ожидается одно из stack \| free \| deck/);
    expect(fs.readFileSync(file, 'utf8')).toBe(YAML);
  });
});

describe('writeClaudeConfig — поле пишется снова после очистки', () => {
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-config-'));
    file = path.join(dir, 'windows11-manager.config.yaml');
    fs.writeFileSync(file, YAML);
    config = parse(YAML);
  });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); config = {}; });

  it.each([
    ['claudeWt.say.ruVoices', 'say', 'ruVoices'],
    ['claudeWt.windowIcons.head', 'windowIcons', 'head'],
  ])('%s: был единственным ключом блока', (name, block, key) => {
    for (const value of ['first', '', 'second']) {
      writeClaudeConfig({ [name]: value });
      config = parse(fs.readFileSync(file, 'utf8'));
    }
    expect(config.claudeWt[block]).toEqual({ [key]: 'second' });
    expect(readClaudeConfig()[name]).toBe('second');
  });
});

describe('streamdock.slotOpens — get и set', () => {
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-config-'));
    file = path.join(dir, 'windows11-manager.config.yaml');
  });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); config = {}; });

  it('пишется в блок доски и читается обратно', () => {
    fs.writeFileSync(file, `${YAML}streamdock:\n  slots: 5\n`);
    writeClaudeConfig({ 'streamdock.slotOpens': 'answer' });
    config = parse(fs.readFileSync(file, 'utf8'));
    expect(config.streamdock).toEqual({ slots: 5, slotOpens: 'answer' });
    expect(readClaudeConfig()['streamdock.slotOpens']).toBe('answer');
  });

  // Сам блок `streamdock` включает доску (dockConfig), форма его не заводит.
  it('блока нет — отказ, файл не тронут; очистка поля проходит молча', () => {
    fs.writeFileSync(file, YAML);
    expect(() => writeClaudeConfig({ 'streamdock.slotOpens': 'answer' })).toThrow(/streamdock в конфиге нет/);
    writeClaudeConfig({ 'streamdock.slotOpens': null });
    expect(fs.readFileSync(file, 'utf8')).toBe(YAML);
  });

  // `streamdock:` без ключей — это null, то есть выключенная доска.
  it('очистка единственного ключа блока пишет умолчание, а не пустой блок', () => {
    fs.writeFileSync(file, `${YAML}streamdock:\n  slotOpens: answer\n`);
    writeClaudeConfig({ 'streamdock.slotOpens': null });
    expect(parse(fs.readFileSync(file, 'utf8')).streamdock).toEqual({ slotOpens: 'window' });
  });
});

// Входящие (telegram, почта) — элементы `claudeWt.inboxes`, правятся в YAML
// (Open config): на вкладке Claude полей `telegramInbox` нет.
describe('вкладка Claude не знает telegramInbox', () => {
  let dir;
  const INBOX_YAML = `claudeWt:
  inboxes:
    - name: telegram
      enabled: true
      gapMs: 2000
`;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-config-'));
    file = path.join(dir, 'windows11-manager.config.yaml');
    fs.writeFileSync(file, INBOX_YAML);
  });
  afterEach(() => {
    config = {};
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('readClaudeConfig не отдаёт ключей telegramInbox, даже если блок остался в конфиге', () => {
    config = { claudeWt: { telegramInbox: { gapMs: 1500, background: false } } };
    expect(Object.keys(readClaudeConfig()).filter((k) => k.includes('telegramInbox'))).toEqual([]);
  });

  it('writeClaudeConfig отвергает claudeWt.telegramInbox.*, файл не тронут', () => {
    expect(() => writeClaudeConfig({ 'claudeWt.telegramInbox.gapMs': '1000' })).toThrow(/claudeWt\.telegramInbox\.gapMs/);
    expect(fs.readFileSync(file, 'utf8')).toBe(INBOX_YAML);
  });
});

describe('patchProjectIcons', () => {
  const raw = [
    'claudeWt:',
    '  projects:',
    "    - name: 'home'",
    "      cwd: '/p/home'",
    "      profile: 'home'  # профиль wt",
    "    - name: 'w11m'",
    "      cwd: '/p/w11m'",
    '',
  ].join('\n');

  it('ставит, меняет и убирает icon у проекта с этим cwd, остальное не трогает', () => {
    const set = patchProjectIcons(raw, { '/p/w11m': 'D:\\pics\\w.png' });
    expect(set).toBe(`${raw}      icon: D:\\pics\\w.png\n`);
    const changed = patchProjectIcons(set, { '/p/w11m': 'icons/x.ico' });
    expect(changed).toBe(`${raw}      icon: icons/x.ico\n`);
    expect(patchProjectIcons(changed, { '/p/w11m': null })).toBe(raw);
  });

  it('незнакомый cwd — отказ', () => {
    expect(() => patchProjectIcons(raw, { '/p/none': 'x.ico' })).toThrow(/проекта с cwd/);
  });
});

describe('readClaudeConfig — _projects несёт тип', () => {
  afterEach(() => { config = {}; });

  it('тип записи — нормализованный, без типа — пустая строка', () => {
    config = { claudeWt: { projects: [
      { name: 'site', cwd: '/p/site', type: ' Work ' },
      { name: 'home', cwd: '/p/home' },
    ] } };
    const got = readClaudeConfig()._projects;
    expect(got.map((p) => [p.cwd, p.type])).toEqual([['/p/site', 'work'], ['/p/home', '']]);
  });
});

describe('setProjectType — claude-project-type', () => {
  // Живой конфиг ведут руками: комментарии, кириллица, кавычки — всё это
  // обязано пережить запись типа побайтно.
  const LIVE = [
    '# Конфиг менеджера — правится руками',
    'claudeWt:',
    '  enabled: true',
    '  projects:',
    '    # Проекты с хоткеями',
    "    - name: 'дом'  # домашний",
    "      cwd: '/p/home'",
    '      hotkey: Ctrl+F11',
    '    - name: site',
    '      cwd: /p/site',
    '      type: work # рабочий',
    '    # конец списка',
    '  interval: 1000 # мс',
    '',
  ].join('\n');

  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'project-type-'));
    file = path.join(dir, 'windows11-manager.config.yaml');
    fs.writeFileSync(file, LIVE);
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const read = () => fs.readFileSync(file, 'utf8');

  it('у записи без типа — одна новая строка, остальное побайтно', () => {
    expect(setProjectType({ cwd: '/p/home', type: 'home' })).toEqual({ ok: true, cwd: '/p/home', type: 'home', added: false, changed: true });
    expect(read()).toBe(LIVE.replace('      hotkey: Ctrl+F11\n', '      hotkey: Ctrl+F11\n      type: home\n'));
  });

  it('смена типа меняет только значение, хвостовой комментарий на месте', () => {
    expect(setProjectType({ cwd: '/p/site', type: ' Home ' })).toMatchObject({ ok: true, added: false, changed: true });
    expect(read()).toBe(LIVE.replace('type: work # рабочий', 'type: home # рабочий'));
  });

  it('снятие типа убирает его строку', () => {
    expect(setProjectType({ cwd: '/p/site', type: null })).toMatchObject({ ok: true, changed: true });
    expect(read()).toBe(LIVE.replace('      type: work # рабочий\n', ''));
    expect(setProjectType({ cwd: '/p/site', type: '' })).toMatchObject({ ok: true, changed: false });
  });

  it('тот же тип — файл не переписывается', () => {
    const before = fs.statSync(file).mtimeMs;
    fs.utimesSync(file, new Date(1000), new Date(1000));
    expect(setProjectType({ cwd: '/p/site/', type: 'work' })).toMatchObject({ ok: true, added: false, changed: false });
    expect(fs.statSync(file).mtimeMs).toBe(1000);
    expect(before).not.toBe(1000);
  });

  it('неизвестный cwd дописывается элементом, остальное не тронуто; повтор — уже не добавление', () => {
    expect(setProjectType('{"cwd":"/p/новый/","type":"home"}')).toEqual({ ok: true, cwd: '/p/новый', type: 'home', added: true, changed: true });
    expect(read()).toBe(LIVE.replace(
      '      type: work # рабочий\n',
      '      type: work # рабочий\n    - name: новый\n      cwd: /p/новый\n      type: home\n',
    ));
    expect(setProjectType({ cwd: '/p/новый', type: 'work' })).toMatchObject({ ok: true, added: false, changed: true });
  });

  it('дописанная запись доезжает до файла трекера с типом', () => {
    setProjectType({ cwd: '/p/новый', type: 'home' });
    const projects = normalizeProjects(parse(read()).claudeWt.projects);
    const out = buildWindowsFile({ windows: [], slots: {}, host: 'h', pid: 1, nowMs: 0, projects });
    expect(out.projects).toContainEqual({ cwd: '/p/новый', name: 'новый', type: 'home' });
  });

  it('снятие типа у неизвестного cwd — тишина, записи не дописывается', () => {
    expect(setProjectType({ cwd: '/p/none', type: null })).toMatchObject({ ok: true, added: false, changed: false });
    expect(read()).toBe(LIVE);
  });

  it.each([
    [{ cwd: '/p/a;rm', type: 'work' }, /absolute POSIX path without/],
    [{ cwd: 'C:\\p\\win', type: 'work' }, /absolute POSIX path without/],
    [{ cwd: 'p/rel', type: 'work' }, /absolute POSIX path/],
    [{ cwd: '/p/a\u0007', type: 'work' }, /control characters/],
    [{ cwd: '/p/../etc', type: 'work' }, /segments/],
    [{ cwd: '/', type: 'work' }, /absolute|directory name/],
    [{ cwd: '/p/x', type: 'untyped' }, /reserved/],
    [{ cwd: '/p/x', type: ' None ' }, /reserved/],
    [{ cwd: '/p/x', type: 5 }, /string or null/],
    [{ cwd: '/p/x', type: 'a$b' }, /unsafe/],
    [{ type: 'work' }, /cwd is required/],
    ['not json', /bad payload/],
  ])('отказ %j, файл побайтно прежний', (payload, reason) => {
    const res = setProjectType(payload);
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(reason);
    expect(read()).toBe(LIVE);
  });

  it('секции claudeWt.projects нет — отказ, файл не тронут', () => {
    const raw = 'claudeWt:\n  enabled: true # да\n';
    fs.writeFileSync(file, raw);
    expect(setProjectType({ cwd: '/p/x', type: 'work' })).toMatchObject({ ok: false, reason: expect.stringMatching(/claudeWt\.projects/) });
    expect(read()).toBe(raw);
  });

  it('flow-запись проекта — отказ, а не исключение', () => {
    const raw = 'claudeWt:\n  projects:\n    - { name: a, cwd: /p/a }\n';
    fs.writeFileSync(file, raw);
    expect(setProjectType({ cwd: '/p/a', type: 'work' })).toMatchObject({ ok: false });
    expect(read()).toBe(raw);
  });

  it('тип первым ключом элемента: снять его патчер не может без дефиса — отказ сверкой', () => {
    const raw = 'claudeWt:\n  projects:\n    - type: work\n      name: a\n      cwd: /p/a\n';
    fs.writeFileSync(file, raw);
    expect(setProjectType({ cwd: '/p/a', type: null })).toMatchObject({ ok: false, reason: expect.stringMatching(/internal check/) });
    expect(read()).toBe(raw);
  });

  it('конфиг не разбирается — отказ', () => {
    const raw = 'claudeWt:\n  projects:\n    - [\n';
    fs.writeFileSync(file, raw);
    expect(setProjectType({ cwd: '/p/a', type: 'work' }).ok).toBe(false);
    expect(read()).toBe(raw);
  });
});

describe('parseProjectTypeRequest', () => {
  it('cwd без хвостового слэша, тип нормализован, пустой — null', () => {
    expect(parseProjectTypeRequest({ cwd: ' /p/a/ ', type: ' Work ' })).toEqual({ cwd: '/p/a', type: 'work' });
    expect(parseProjectTypeRequest({ cwd: '/p/a', type: '  ' })).toEqual({ cwd: '/p/a', type: null });
    expect(parseProjectTypeRequest({ cwd: '/p/a' })).toEqual({ cwd: '/p/a', type: null });
  });
});

describe('правки конфига не трогают badges', () => {
  // badges правятся руками и идут блоком; точечные правки типа и иконки
  // обязаны пройти мимо него. Блок нарочно последний в записи: туда же
  // дописывается новая строка поля.
  const BADGES = [
    '      badges:',
    "        - match: '^planfix_bot-tg-'",
    "          icon: 'C:\\images\\ico\\planfix.ico'",
    "        - match: '-tg-'",
    "          icon: 'C:\\images\\ico\\telegram.ico'",
    '',
  ].join('\n');
  const withType = [
    'claudeWt:',
    '  projects:',
    '    - name: exp',
    '      cwd: /p/exp',
    '      type: work',
    BADGES + '    - name: home',
    '      cwd: /p/home',
    '',
  ].join('\n');
  const noType = withType.replace('      type: work\n', '');
  const wantBadges = [
    { match: '^planfix_bot-tg-', icon: 'C:\\images\\ico\\planfix.ico' },
    { match: '-tg-', icon: 'C:\\images\\ico\\telegram.ico' },
  ];
  const parsedBadges = () => parse(fs.readFileSync(file, 'utf8')).claudeWt.projects[0].badges;

  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'badges-'));
    file = path.join(dir, 'windows11-manager.config.yaml');
  });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); config = {}; });

  it('тип проекта ставится, badges той же записи остаются байт в байт', () => {
    fs.writeFileSync(file, withType);
    expect(setProjectType({ cwd: '/p/exp', type: 'home' })).toMatchObject({ ok: true, changed: true });
    expect(fs.readFileSync(file, 'utf8')).toBe(withType.replace('type: work', 'type: home'));
  });

  it('снятие типа не уносит badges', () => {
    fs.writeFileSync(file, withType);
    expect(setProjectType({ cwd: '/p/exp', type: null })).toMatchObject({ ok: true, changed: true });
    expect(fs.readFileSync(file, 'utf8')).toContain(BADGES);
    expect(parsedBadges()).toEqual(wantBadges);
  });

  it('новый тип у записи, где badges последним ключом, не попадает внутрь списка', () => {
    fs.writeFileSync(file, noType);
    expect(setProjectType({ cwd: '/p/exp', type: 'work' })).toMatchObject({ ok: true, changed: true });
    const got = parse(fs.readFileSync(file, 'utf8')).claudeWt.projects[0];
    expect(got.type).toBe('work');
    expect(got.badges).toEqual(wantBadges);
  });

  it('иконка из окна настроек не трогает badges', () => {
    fs.writeFileSync(file, noType);
    config = parse(noType);
    writeClaudeConfig({ projectIcons: { '/p/exp': 'C:\\x.ico' } });
    const got = parse(fs.readFileSync(file, 'utf8')).claudeWt.projects[0];
    expect(got.icon).toBe('C:\\x.ico');
    expect(got.badges).toEqual(wantBadges);
    expect(fs.readFileSync(file, 'utf8')).toContain(BADGES);
  });
});

describe('claudeWt.cacheRedMin — get и set', () => {
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-config-'));
    file = path.join(dir, 'windows11-manager.config.yaml');
    fs.writeFileSync(file, YAML);
    config = parse(YAML);
  });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); config = {}; });

  it('set дописывает ключ, get отдаёт его, пустое значение убирает', () => {
    expect(readClaudeConfig()['claudeWt.cacheRedMin']).toBeNull();
    writeClaudeConfig({ 'claudeWt.cacheRedMin': '25' });
    config = parse(fs.readFileSync(file, 'utf8'));
    expect(config.claudeWt.cacheRedMin).toBe(25);
    expect(readClaudeConfig()['claudeWt.cacheRedMin']).toBe(25);
    writeClaudeConfig({ 'claudeWt.cacheRedMin': '' });
    expect(fs.readFileSync(file, 'utf8')).toBe(YAML);
  });
});

describe('claudeWt.dashboard.compactStaleMinutes — get и set', () => {
  const NAME = 'claudeWt.dashboard.compactStaleMinutes';
  let dir;
  const save = (value) => {
    writeClaudeConfig({ [NAME]: value });
    config = parse(fs.readFileSync(file, 'utf8'));
  };
  const start = (yaml) => {
    fs.writeFileSync(file, yaml);
    config = parse(yaml);
  };
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-config-'));
    file = path.join(dir, 'windows11-manager.config.yaml');
  });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); config = {}; });

  it('без блока dashboard: set создаёт его, get отдаёт значение', () => {
    start(YAML);
    expect(readClaudeConfig()[NAME]).toBeNull();
    save('25');
    expect(config.claudeWt.dashboard).toEqual({ compactStaleMinutes: 25 });
    expect(readClaudeConfig()[NAME]).toBe(25);
  });

  it('в готовом блоке соседний staleHours не трогается', () => {
    const yaml = `${YAML}  dashboard:\n    staleHours: 3\n`;
    start(yaml);
    save('25');
    expect(config.claudeWt.dashboard).toEqual({ staleHours: 3, compactStaleMinutes: 25 });
    save('');
    expect(fs.readFileSync(file, 'utf8')).toBe(yaml);
  });
});
