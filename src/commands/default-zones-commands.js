/**
 * Чтение и запись `claudeWt.defaultZones` в живом YAML-конфиге — поле «Default
 * zones» вкладки Placement в окне настроек.
 *
 * Тот же путь, что у `head-zones-commands.js`: правка точечная
 * (`patchConfigScalar`), меняется только значение ключа. Текст поля — тот же,
 * что у tileZones (`monitor,position` на строку); пустое поле убирает ключ.
 */
import fs from 'node:fs';
import { getConfig, resolveConfigPath } from '../config.js';
import { normalizeDefaultZones } from '../claude-wt/head-zones-helpers.js';
import { formatTileZonesText, parseTileZonesText } from './tile-zones-helpers.js';
import { patchConfigScalar } from './config-scalar-patch.js';
import { writeFileAtomic } from './write-file-atomic.js';

const renderFlow = zones => `[${zones.map(z => `{ monitor: ${z.monitor}, position: ${z.position} }`).join(', ')}]`;

/** Текущие defaultZones в текстовой форме поля настроек. */
function readDefaultZonesText() {
  return formatTileZonesText(normalizeDefaultZones(getConfig().claudeWt?.defaultZones).zones);
}

/** Записать defaultZones из текста поля настроек; вернуть записанный список. */
function writeDefaultZonesText(text) {
  const parsed = parseTileZonesText(text);
  if (parsed.error) throw new Error(parsed.error);
  // Ноль и вторую зону того же монитора демон выбросил бы молча для окна.
  const { zones, problems } = normalizeDefaultZones(parsed.zones);
  if (problems.length) throw new Error(problems.join('; '));

  const filePath = resolveConfigPath();
  if (!filePath) throw new Error('конфиг не найден ни в одном из мест поиска');

  const raw = fs.readFileSync(filePath, 'utf8');
  const out = patchConfigScalar(raw, 'claudeWt', 'defaultZones', zones.length ? zones : undefined, { render: renderFlow });
  if (out !== raw) writeFileAtomic(filePath, out);
  return zones;
}

export { readDefaultZonesText, writeDefaultZonesText };
